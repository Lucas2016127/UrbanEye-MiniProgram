const { MODEL_CONFIG, THRESHOLDS } = require('./constants');


const AIRBORNE_SET = new Set(MODEL_CONFIG.airborneClasses);
const COCO_CLASSES = new Set(require('./coco-parts').classes);
const COCO_GROUND = new Set(MODEL_CONFIG.cocoGroundClasses);

function getFocalLengthPixels(frameWidth, settings) {
  if (settings && settings.cameraFocalLengthPixels > 0) {
    return settings.cameraFocalLengthPixels * frameWidth / (settings.calibrationFrameWidth || frameWidth);
  }
  const fov = (settings && settings.cameraHorizontalFovDeg) || 60;
  return frameWidth / (2 * Math.tan((fov * Math.PI / 180) / 2));
}

function getVerticalFocalLengthPixels(frameWidth, frameHeight, settings) {
  if (!frameWidth || !frameHeight) {
    return (frameHeight || 480) / (2 * Math.tan((45 * Math.PI / 180) / 2));
  }
  return getFocalLengthPixels(frameWidth, settings);
}

function getScenePartition(frameWidth, frameHeight, pose, settings) {
  const verticalFocalLength = getVerticalFocalLengthPixels(frameWidth, frameHeight, settings);
  const pitchDeg = pose && Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : 0;
  const pitchRadians = pitchDeg * Math.PI / 180;
  const horizonY = frameHeight / 2 + Math.tan(pitchRadians) * verticalFocalLength;
  const groundBoundaryY = frameHeight / 2
    + Math.tan((5 * Math.PI / 180) + pitchRadians) * verticalFocalLength;
  const headChestBoundaryY = frameHeight / 2
    + Math.tan((-5 * Math.PI / 180) + pitchRadians) * verticalFocalLength;
  const verticalFovDeg = 2 * Math.atan(frameHeight / (2 * verticalFocalLength)) * 180 / Math.PI;
  return { horizonY, groundBoundaryY, headChestBoundaryY, verticalFovDeg };
}

function getSceneZone(prediction, frameWidth, frameHeight, pose, settings) {
  const y = prediction.bbox[1];
  const height = prediction.bbox[3];
  const partition = getScenePartition(frameWidth, frameHeight, pose, settings);
  const bottom = y + height;
  const center = y + height / 2;
  if (bottom >= partition.groundBoundaryY) {
    return { name: 'ground', label: '地面區', partition };
  }
  if (center <= partition.headChestBoundaryY) {
    return { name: 'headChest', label: '頭胸半空區', partition };
  }
  return { name: 'transition', label: '過渡區', partition };
}

function groundPlaneDistanceMeters(bottomY, frameWidth, frameHeight, pose, settings) {
  const cameraHeightMeters = (settings && settings.cameraHeightMeters) || 1.3;
  if (cameraHeightMeters <= 0 || !frameWidth || !frameHeight) return null;
  if (bottomY >= frameHeight - 6) return null;

  const verticalFocal = getVerticalFocalLengthPixels(frameWidth, frameHeight, settings);
  const pitchDeg = pose && Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : 0;
  const hasOrientation = Boolean(pose && pose.orientationAvailable);
  const pitchRadians = pitchDeg * Math.PI / 180;
  const angleBelowAxis = Math.atan((bottomY - frameHeight / 2) / verticalFocal);
  const depressionAngle = angleBelowAxis - pitchRadians;

  if (depressionAngle < (4 * Math.PI / 180)) return null;

  const distance = cameraHeightMeters / Math.tan(depressionAngle);
  if (!Number.isFinite(distance) || distance <= 0.2 || distance > 25) return null;
  if (!hasOrientation && distance > 8) return null;
  return distance;
}

function getClassRealHeight(className, learnedHeights, settings) {
  if (settings && settings.calibratedClassName === className && settings.calibratedTargetHeight > 0) {
    return settings.calibratedTargetHeight;
  }
  const learned = learnedHeights && Number(learnedHeights[className]);
  if (learned > 0) return learned;
  return MODEL_CONFIG.heights[className] || null;
}

function learnClassHeight(prediction, frameWidth, frameHeight, groundDistance, pose, settings, learnedHeights) {
  const hasOrientation = Boolean(pose && pose.orientationAvailable);
  const pitchDeg = pose && Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : 0;
  if (!hasOrientation || prediction.score < 0.65 || groundDistance < 1.0 || groundDistance > 8.0) {
    return null;
  }
  const [x, y, width, height] = prediction.bbox;
  if (x <= 6 || y <= 6 || x + width >= frameWidth - 6 || y + height >= frameHeight - 6) {
    return null;
  }
  const defaultHeight = MODEL_CONFIG.heights[prediction.class];
  if (!defaultHeight) return null;

  const focalLengthPixels = getFocalLengthPixels(frameWidth, settings);
  const pitchCompensation = Math.max(0.15, Math.cos(pitchDeg * Math.PI / 180));
  const measuredHeight = (height * groundDistance) / (focalLengthPixels * pitchCompensation);
  if (measuredHeight < defaultHeight * 0.5 || measuredHeight > defaultHeight * 1.6) {
    return null;
  }

  const previous = Number(learnedHeights[prediction.class]) || 0;
  const nextHeight = previous > 0 ? previous * 0.8 + measuredHeight * 0.2 : measuredHeight;
  const rounded = Math.round(nextHeight * 100) / 100;
  learnedHeights[prediction.class] = rounded;

  return { isFirst: previous === 0, height: rounded };
}

function getPitchStdDevDeg(pitchSamples, now) {
  const recent = (pitchSamples || []).filter(s => now - s.time <= THRESHOLDS.GROUND_ERROR_WINDOW_MS);
  if (recent.length < THRESHOLDS.MIN_PITCH_ERROR_SAMPLES) return null;
  const mean = recent.reduce((acc, s) => acc + s.pitchDeg, 0) / recent.length;
  const variance = recent.reduce((acc, s) => acc + Math.pow(s.pitchDeg - mean, 2), 0) / recent.length;
  return Math.sqrt(variance);
}

function analyzeMotionStability(motionSamples, now) {
  const recent = (motionSamples || []).filter(s => now - s.time <= THRESHOLDS.SHAKE_WINDOW_MS);
  if (recent.length < 2) {
    return { level: 'stable', angularSpeedDegPerSec: 0, shakeStdDevDeg: 0, oscillating: false, available: false };
  }
  let maxSpeed = 0;
  let prevPitchDir = 0;
  let prevRollDir = 0;
  let directionReversals = 0;
  for (let i = 1; i < recent.length; i++) {
    const dt = (recent[i].time - recent[i - 1].time) / 1000;
    if (dt <= 0.01 || dt > 0.6) continue;
    const dp = recent[i].pitchDeg - recent[i - 1].pitchDeg;
    const dr = (Number.isFinite(recent[i].rollDeg) ? recent[i].rollDeg : 0)
      - (Number.isFinite(recent[i - 1].rollDeg) ? recent[i - 1].rollDeg : 0);
    const speed = Math.hypot(dp, dr) / dt;
    if (speed > maxSpeed) maxSpeed = speed;
    if (Math.abs(dp) >= 2.0) {
      const dir = dp > 0 ? 1 : -1;
      if (prevPitchDir !== 0 && dir !== prevPitchDir) directionReversals++;
      prevPitchDir = dir;
    }
    if (Math.abs(dr) >= 2.0) {
      const dir = dr > 0 ? 1 : -1;
      if (prevRollDir !== 0 && dir !== prevRollDir) directionReversals++;
      prevRollDir = dir;
    }
  }
  const meanPitch = recent.reduce((acc, s) => acc + s.pitchDeg, 0) / recent.length;
  const meanRoll = recent.reduce((acc, s) => acc + (Number.isFinite(s.rollDeg) ? s.rollDeg : 0), 0) / recent.length;
  const varPitch = recent.reduce((acc, s) => acc + Math.pow(s.pitchDeg - meanPitch, 2), 0) / recent.length;
  const varRoll = recent.reduce((acc, s) => acc + Math.pow((Number.isFinite(s.rollDeg) ? s.rollDeg : 0) - meanRoll, 2), 0) / recent.length;
  const shakeStdDevDeg = Math.hypot(Math.sqrt(varPitch), Math.sqrt(varRoll));
  const oscillating = directionReversals >= 2;

  let level = 'stable';
  if (maxSpeed >= THRESHOLDS.SHAKE_SEVERE_SPEED_DEG || shakeStdDevDeg >= THRESHOLDS.SHAKE_SEVERE_STD_DEG) {
    level = 'severe_shake';
  } else if (
    maxSpeed >= THRESHOLDS.SHAKE_MODERATE_SPEED_DEG
    || shakeStdDevDeg >= THRESHOLDS.SHAKE_MODERATE_STD_DEG
    || (oscillating && maxSpeed >= 22)
  ) {
    level = 'moderate_shake';
  }
  return { level, angularSpeedDegPerSec: maxSpeed, shakeStdDevDeg, oscillating, available: true };
}

function computeDynamicThresholds(walkingSpeedMps, closingSpeedMps = 0) {
  const walk = Number.isFinite(walkingSpeedMps) && walkingSpeedMps > 0
    ? Math.max(0.4, Math.min(2.2, walkingSpeedMps))
    : THRESHOLDS.DEFAULT_WALKING_SPEED_MPS;
  const closing = Number.isFinite(closingSpeedMps) && closingSpeedMps > 0
    ? Math.min(2.5, closingSpeedMps)
    : 0;
  const effectiveSpeedMps = Math.min(2.5, Math.max(walk, closing));
  const emergencyMeters = Math.round(
    Math.max(THRESHOLDS.DISTANCE_EMERGENCY_METERS, Math.min(2.8, effectiveSpeedMps * 1.1 + 0.2)) * 100
  ) / 100;
  const warningMeters = Math.round(
    Math.max(THRESHOLDS.DISTANCE_WARNING_METERS, Math.min(5.0, effectiveSpeedMps * 2.4 + 0.3)) * 100
  ) / 100;
  return { emergencyMeters, warningMeters, effectiveSpeedMps };
}

function assessWalkingPath(bbox, frameWidth, frameHeight, distanceMeters, settings) {
  if (!bbox || !(frameWidth > 0)) {
    return { status: 'edge', inPath: true, lateralCenterMeters: null, minLateralMeters: null, label: '路徑未明' };
  }
  const [x, , w] = bbox;
  const halfW = frameWidth / 2;
  const leftPx = x;
  const rightPx = x + w;
  const centerPx = x + w / 2;

  if (Number.isFinite(distanceMeters) && distanceMeters > 0) {
    const fx = getFocalLengthPixels(frameWidth, settings);
    const latLeft = ((leftPx - halfW) / fx) * distanceMeters;
    const latRight = ((rightPx - halfW) / fx) * distanceMeters;
    const lateralCenterMeters = ((centerPx - halfW) / fx) * distanceMeters;
    const minLateralMeters = (latLeft <= 0 && latRight >= 0)
      ? 0
      : Math.min(Math.abs(latLeft), Math.abs(latRight));

    if (minLateralMeters <= THRESHOLDS.PATH_CORRIDOR_HALF_WIDTH_METERS) {
      return {
        status: 'blocking',
        inPath: true,
        lateralCenterMeters: Math.round(lateralCenterMeters * 100) / 100,
        minLateralMeters: Math.round(minLateralMeters * 100) / 100,
        label: '行進路徑內'
      };
    }
    if (minLateralMeters <= THRESHOLDS.PATH_EDGE_HALF_WIDTH_METERS) {
      return {
        status: 'edge',
        inPath: true,
        lateralCenterMeters: Math.round(lateralCenterMeters * 100) / 100,
        minLateralMeters: Math.round(minLateralMeters * 100) / 100,
        label: '路徑邊緣'
      };
    }
    return {
      status: 'side',
      inPath: false,
      lateralCenterMeters: Math.round(lateralCenterMeters * 100) / 100,
      minLateralMeters: Math.round(minLateralMeters * 100) / 100,
      label: '偏離行進路徑'
    };
  }

  const leftNorm = leftPx / frameWidth;
  const rightNorm = rightPx / frameWidth;
  if (rightNorm >= 0.35 && leftNorm <= 0.65) {
    return { status: 'blocking', inPath: true, lateralCenterMeters: null, minLateralMeters: null, label: '行進路徑內' };
  }
  if (rightNorm >= 0.22 && leftNorm <= 0.78) {
    return { status: 'edge', inPath: true, lateralCenterMeters: null, minLateralMeters: null, label: '路徑邊緣' };
  }
  return { status: 'side', inPath: false, lateralCenterMeters: null, minLateralMeters: null, label: '偏離行進路徑' };
}

function estimateHeadHazard(prediction, frameWidth, frameHeight, pose, settings, distanceInfo, sceneZone, demo = false) {
  const userHeight = (settings && settings.userHeightMeters > 0) ? settings.userHeightMeters : 1.7;
  const cameraHeight = (settings && settings.cameraHeightMeters > 0) ? settings.cameraHeightMeters : 1.3;
  const chestHeight = userHeight * THRESHOLDS.CHEST_HEIGHT_RATIO;
  const headTopHeight = userHeight + THRESHOLDS.HEAD_CLEARANCE_MARGIN_METERS;
  const safeOverheadHeight = headTopHeight + THRESHOLDS.HEAD_OVERHEAD_SAFE_BUFFER_METERS;
  const isAirborne = AIRBORNE_SET.has(prediction.class);
  const inHeadZone = Boolean(sceneZone && sceneZone.name === 'headChest');
  const hasOrientation = Boolean(pose && pose.orientationAvailable && Number.isFinite(pose.pitchDeg));
  const dist = distanceInfo && Number.isFinite(distanceInfo.distance) && distanceInfo.distance > 0
    ? distanceInfo.distance
    : null;
  const distConf = distanceInfo && Number.isFinite(distanceInfo.confidence) ? distanceInfo.confidence : 0;

  // The demo has a known level camera. An unknown live pitch cannot give clearance in metres.
  if (!dist || distConf < THRESHOLDS.MIN_REPORTED_DISTANCE_CONFIDENCE || (!hasOrientation && !demo)) {
    const fallbackRisk = isAirborne || inHeadZone;
    return {
      status: fallbackRisk ? 'fallback_head' : 'ground_low',
      isHeadHazard: fallbackRisk,
      clearsHead: false,
      bottomHeightMeters: null,
      topHeightMeters: null,
      userHeightMeters: userHeight,
      label: fallbackRisk ? '疑似頭部高度' : '地面/腰部'
    };
  }

  const verticalFocal = getVerticalFocalLengthPixels(frameWidth, frameHeight, settings);
  const pitchRad = (hasOrientation && Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : 0) * Math.PI / 180;
  const maxElevRad = 80 * Math.PI / 180;
  const [, y, , h] = prediction.bbox;
  const topY = y;
  const bottomY = y + h;
  const rawElevBottom = pitchRad - Math.atan((bottomY - frameHeight / 2) / verticalFocal);
  const rawElevTop = pitchRad - Math.atan((topY - frameHeight / 2) / verticalFocal);
  const elevBottom = Math.max(-maxElevRad, Math.min(maxElevRad, rawElevBottom));
  const elevTop = Math.max(-maxElevRad, Math.min(maxElevRad, rawElevTop));
  const bottomHeightMeters = Math.max(0, cameraHeight + dist * Math.tan(elevBottom));
  const topHeightMeters = Math.max(bottomHeightMeters, cameraHeight + dist * Math.tan(elevTop));

  // A high image position alone cannot establish a walkable gap below a
  // vehicle, person, pole or structure with supports. Keep range/TTC active.
  if (hasOrientation && !isAirborne && bottomHeightMeters > headTopHeight) {
    return {
      status: 'clearance_unknown', isHeadHazard: false, clearsHead: false,
      bottomHeightMeters: null, topHeightMeters: null, userHeightMeters: userHeight,
      label: '無法判斷下方淨空'
    };
  }
  if (hasOrientation && isAirborne && bottomHeightMeters > safeOverheadHeight) {
    return {
      status: 'overhead_clear',
      isHeadHazard: false,
      clearsHead: true,
      bottomHeightMeters,
      topHeightMeters,
      userHeightMeters: userHeight,
      label: `高過頭頂（底約 ${bottomHeightMeters.toFixed(1)}m）`
    };
  }

  const overlapsHeadBand = bottomHeightMeters <= headTopHeight && topHeightMeters >= chestHeight;
  const elevatedHeadBottom = bottomHeightMeters >= Math.max(0.95, chestHeight * 0.85);
  const elevatedStructure = elevatedHeadBottom || isAirborne || inHeadZone;
  if (overlapsHeadBand && elevatedStructure) {
    const label = bottomHeightMeters >= 0.95
      ? `頭部撞擊風險（底約 ${bottomHeightMeters.toFixed(1)}m）`
      : `頭部高度風險（約 ${bottomHeightMeters.toFixed(1)}–${topHeightMeters.toFixed(1)}m）`;
    return {
      status: 'head_collision',
      isHeadHazard: true,
      clearsHead: false,
      bottomHeightMeters,
      topHeightMeters,
      userHeightMeters: userHeight,
      label
    };
  }

  if (overlapsHeadBand && !elevatedStructure && bottomHeightMeters >= 0.45) {
    return {
      status: 'upper_body',
      isHeadHazard: false,
      clearsHead: false,
      bottomHeightMeters,
      topHeightMeters,
      userHeightMeters: userHeight,
      label: `胸肩高度障礙（約 ${bottomHeightMeters.toFixed(1)}–${topHeightMeters.toFixed(1)}m）`
    };
  }

  if (!hasOrientation && (isAirborne || inHeadZone)) {
    return {
      status: 'fallback_head',
      isHeadHazard: true,
      clearsHead: false,
      bottomHeightMeters,
      topHeightMeters,
      userHeightMeters: userHeight,
      label: '疑似頭部高度'
    };
  }

  return {
    status: 'ground_low',
    isHeadHazard: false,
    clearsHead: false,
    bottomHeightMeters,
    topHeightMeters,
    userHeightMeters: userHeight,
    label: '地面/腰部'
  };
}

function estimateGroundDistanceUncertainty(distance, pitchStdDevDeg, cameraHeightMeters) {
  if (!Number.isFinite(distance) || distance <= 0 || cameraHeightMeters <= 0) {
    return { accepted: true, pitchStdDevDeg: null, distanceErrorMeters: null, distanceErrorRatio: null };
  }
  if (!Number.isFinite(pitchStdDevDeg)) {
    return { accepted: true, pitchStdDevDeg: null, distanceErrorMeters: null, distanceErrorRatio: null };
  }
  const sigmaRad = (pitchStdDevDeg * THRESHOLDS.GROUND_ERROR_SIGMA_MULTIPLIER) * Math.PI / 180;
  const distanceErrorMeters = (distance * distance / cameraHeightMeters) * sigmaRad;
  const distanceErrorRatio = distanceErrorMeters / distance;
  const accepted = distanceErrorMeters <= THRESHOLDS.GROUND_MAX_DISTANCE_ERROR_METERS
    || distanceErrorRatio <= THRESHOLDS.GROUND_MAX_DISTANCE_ERROR_RATIO;
  return { accepted, pitchStdDevDeg, distanceErrorMeters, distanceErrorRatio };
}

function getDistanceSourceLabel(source) {
  if (source === 'ground-angle' || source === 'ground-plane') return '地面';
  if (source === 'height') return '高度';
  if (source === 'depth') return '深度';
  if (source === 'demo') return '模擬';
  return '不確定';
}

function estimateDistanceInfo(prediction, frameWidth, frameHeight, frame, settings, learnedHeights, pitchSamples) {
  const pose = (frame && frame.pose) || null;
  const [, y, , height] = prediction.bbox;
  const bottomY = y + height;
  const sceneZone = getSceneZone(prediction, frameWidth, frameHeight, pose, settings);
  const realHeight = getClassRealHeight(prediction.class, learnedHeights, settings);
  const focalLengthPixels = getFocalLengthPixels(frameWidth, settings);
  const pitchDeg = pose && Number.isFinite(pose.pitchDeg) ? pose.pitchDeg : 0;
  const pitchCompensation = Math.max(0.15, Math.cos(pitchDeg * Math.PI / 180));
  const heightDistance = (realHeight && height && frameWidth)
    ? (realHeight * focalLengthPixels * pitchCompensation) / height
    : Infinity;

  const candidates = [];
  const hasOrientation = Boolean(pose && pose.orientationAvailable);
  const bottomCropped = bottomY >= frameHeight - 6;
  const topCropped = y <= 6;
  const cameraHeightMeters = (settings && settings.cameraHeightMeters) || 1.3;
  const pitchStdDevDeg = getPitchStdDevDeg(pitchSamples, (frame && frame.capturedAt) || Date.now());
  let groundAngleRawDistance = null;
  let groundUncertainty = null;
  let groundGeometryRejected = false;

  const groundEligible = !COCO_CLASSES.has(prediction.class) || COCO_GROUND.has(prediction.class);
  if (hasOrientation && groundEligible && !AIRBORNE_SET.has(prediction.class) && sceneZone.name === 'ground') {
    if (!bottomCropped) {
      const groundDistance = groundPlaneDistanceMeters(bottomY, frameWidth, frameHeight, pose, settings);
      if (groundDistance !== null) {
        groundAngleRawDistance = groundDistance;
        groundUncertainty = estimateGroundDistanceUncertainty(groundDistance, pitchStdDevDeg, cameraHeightMeters);
        if (groundUncertainty.accepted) {
          let confidence = hasOrientation ? 0.6 : 0.4;
          if (groundDistance > 8) confidence *= 0.75;
          candidates.push({ distance: groundDistance, source: 'ground-angle', confidence });
        } else {
          groundGeometryRejected = true;
        }
      }
    }
  }

  if (Number.isFinite(heightDistance) && heightDistance > 0.15 && heightDistance < 40) {
    const heightKnown = Boolean(
      (settings && settings.calibratedClassName === prediction.class && settings.calibratedTargetHeight > 0)
      || (learnedHeights && Number(learnedHeights[prediction.class]) > 0)
    );
    let confidence = heightKnown ? 0.48 : 0.38;
    if (topCropped || bottomCropped) confidence = 0.2;
    candidates.push({ distance: heightDistance, source: 'height', confidence });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  const selected = candidates[0];
  if (!selected) {
    return {
      distance: null,
      source: 'uncertain',
      confidence: 0,
      rawDistance: groundAngleRawDistance,
      rawDistanceConfidence: 0,
      rawDistanceSource: groundAngleRawDistance ? 'ground-angle' : '',
      groundAngleRejected: groundGeometryRejected,
      distanceDecision: groundGeometryRejected ? '只報方位：姿態抖動超限' : '只報方位：沒有可信距離'
    };
  }

  let learnedEvent = null;
  if (frame.mode === 'live' && !frame.testing && selected.source === 'ground-angle' && learnedHeights) {
    learnedEvent = learnClassHeight(
      prediction,
      frameWidth,
      frameHeight,
      selected.distance,
      pose,
      settings,
      learnedHeights
    );
  }

  return {
    distance: selected.distance,
    source: selected.source,
    confidence: selected.confidence,
    rawDistance: selected.distance,
    rawDistanceConfidence: selected.confidence,
    rawDistanceSource: selected.source,
    groundAngleRejected: groundGeometryRejected,
    learnedEvent,
    distanceDecision: `採用${getDistanceSourceLabel(selected.source)}`
  };
}

function smoothDistance(previous, measurement, capturedAt, frameId) {
  const confidence = measurement && Number.isFinite(measurement.confidence) ? measurement.confidence : 0;
  const hasMeasurement = measurement && Number.isFinite(measurement.distance) && measurement.distance > 0;
  let base = previous ? Object.assign({}, previous) : null;
  if (base && base.lastFrameId === frameId) {
    if (confidence <= base.lastMeasurementConfidence) return previous;
    base = base.priorState ? Object.assign({}, base.priorState, { priorState: undefined }) : null;
  }
  if (!base && !hasMeasurement) return null;

  const priorState = base ? Object.assign({}, base, { priorState: undefined }) : null;
  if (base) {
    const elapsed = Math.max(0, Math.min(1.5, (capturedAt - base.time) / 1000));
    if (elapsed > 0) {
      const q = 1.2;
      const p00 = base.p00 + elapsed * (2 * base.p01 + elapsed * base.p11)
        + q * elapsed * elapsed * elapsed / 3;
      const p01 = base.p01 + elapsed * base.p11 + q * elapsed * elapsed / 2;
      base = Object.assign({}, base, {
        distance: Math.max(0.15, base.distance + base.velocity * elapsed),
        p00,
        p01,
        p11: base.p11 + q * elapsed
      });
    }
    if (hasMeasurement) {
      const variance = Math.pow(0.04 + (1 - confidence) * 1.25, 2);
      const innovationVariance = base.p00 + variance;
      const gainDistance = base.p00 / innovationVariance;
      const gainVelocity = base.p01 / innovationVariance;
      const residual = measurement.distance - base.distance;
      const p01 = base.p01;
      base.distance = Math.max(0.15, base.distance + gainDistance * residual);
      base.velocity += gainVelocity * residual;
      base.p00 = Math.max(1e-5, (1 - gainDistance) * base.p00);
      base.p01 = (1 - gainDistance) * p01;
      base.p11 = Math.max(1e-5, base.p11 - gainVelocity * p01);
    }
  } else {
    // First observation: initialize state directly without running a duplicate Kalman update.
    const variance = Math.pow(0.04 + (1 - confidence) * 1.25, 2);
    base = {
      distance: Math.max(0.15, measurement.distance),
      velocity: 0,
      p00: variance,
      p01: 0,
      p11: 2.5
    };
  }

  return Object.assign({}, base, {
    time: capturedAt,
    lastFrameId: frameId,
    lastMeasurementConfidence: hasMeasurement ? confidence : (base.lastMeasurementConfidence || 0),
    confidence: hasMeasurement ? confidence : Math.max(0, (base.confidence || 0) * 0.92),
    source: hasMeasurement ? measurement.source : ((measurement && measurement.source) || base.source),
    priorState
  });
}

module.exports = {
  getFocalLengthPixels,
  getVerticalFocalLengthPixels,
  getScenePartition,
  getSceneZone,
  groundPlaneDistanceMeters,
  getClassRealHeight,
  getDistanceSourceLabel,
  estimateDistanceInfo,
  estimateHeadHazard,
  analyzeMotionStability,
  computeDynamicThresholds,
  assessWalkingPath,
  smoothDistance
};
