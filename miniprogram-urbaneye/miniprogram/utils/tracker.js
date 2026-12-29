const { MODEL_CONFIG, THRESHOLDS, getClassLabel } = require('./constants');
const geometry = require('./geometry');

const AIRBORNE_SET = new Set(MODEL_CONFIG.airborneClasses);

function normalizeAlgorithmMode(rawMode) {
  if (rawMode === 'baseline' || rawMode === 'standard' || rawMode === 'full_fusion') return rawMode;
  if (rawMode === 'champion') return 'full_fusion';
  return 'full_fusion';
}

function boundingBoxIoU(firstBox, secondBox) {
  const [fx, fy, fw, fh] = firstBox;
  const [sx, sy, sw, sh] = secondBox;
  const iw = Math.max(0, Math.min(fx + fw, sx + sw) - Math.max(fx, sx));
  const ih = Math.max(0, Math.min(fy + fh, sy + sh) - Math.max(fy, sy));
  const inter = iw * ih;
  const union = fw * fh + sw * sh - inter;
  return union > 0 ? inter / union : 0;
}

function getDirection(prediction, frameWidth) {
  const center = prediction.bbox[0] + prediction.bbox[2] / 2;
  if (center < frameWidth * 0.38) return 'left';
  if (center > frameWidth * 0.62) return 'right';
  return 'center';
}

function getDirectionText(direction, language = 'yue-HK') {
  if (language === 'en-US') {
    return direction === 'left' ? 'left' : direction === 'right' ? 'right' : 'ahead';
  }
  if (language === 'zh-CN') {
    return direction === 'left' ? '左前方' : direction === 'right' ? '右前方' : '正前方';
  }
  return direction === 'left' ? '左前方' : direction === 'right' ? '右前方' : '正前方';
}

function getReliableThreatDistance(track) {
  const dist = (track.rawDistanceConfidence >= THRESHOLDS.NEAR_DISTANCE_CONFIDENCE
    && Number.isFinite(track.rawDistance)
    && track.rawDistance < (track.dynamicEmergencyMeters || THRESHOLDS.DISTANCE_EMERGENCY_METERS))
    ? track.rawDistance
    : (Number.isFinite(track.distance) ? track.distance : track.rawDistance);
  const conf = (track.rawDistanceConfidence >= THRESHOLDS.NEAR_DISTANCE_CONFIDENCE
    && Number.isFinite(track.rawDistance)
    && track.rawDistance < (track.dynamicEmergencyMeters || THRESHOLDS.DISTANCE_EMERGENCY_METERS))
    ? track.rawDistanceConfidence
    : track.distanceConfidence;
  return Number.isFinite(dist) && dist > 0 && conf >= THRESHOLDS.MIN_REPORTED_DISTANCE_CONFIDENCE ? dist : null;
}

function isThreatDistanceUncertain(track) {
  return !Number.isFinite(getReliableThreatDistance(track));
}

function getThreatDetailText(track) {
  if (track.threatReason === 'ttc' && track.ttc && Number.isFinite(track.ttc.seconds)) {
    return `估計碰撞時間 ${track.ttc.seconds.toFixed(1)} 秒`;
  }
  if (track.threatReason === 'distance') {
    const distance = getReliableThreatDistance(track);
    return Number.isFinite(distance) ? `障礙物距離過近（${distance.toFixed(1)} 米）` : '疑似頭部高度障礙，距離不確定';
  }
  if (track.threatReason === 'approach' && track.approachSource === 'velocity') {
    return `接近速度 ${Math.abs(track.distanceVelocity).toFixed(1)} 米/秒`;
  }
  return `面積膨脹率 ${(track.areaExpansionRate * 100).toFixed(0)}%/秒`;
}

function getAlertLabel(track, language = 'yue-HK') {
  if (!track.classUncertain) return getClassLabel(track.className, language);
  return language === 'en-US' ? 'Obstacle' : language === 'zh-CN' ? '障碍物' : '障礙物';
}

function getWarningMessage(track, language = 'yue-HK') {
  const dist = getReliableThreatDistance(track);
  const head = track.headHazard;
  const isHead = head ? Boolean(head.isHeadHazard) : ((track.sceneZone && track.sceneZone.name === 'headChest') || AIRBORNE_SET.has(track.className));
  const isOverheadClear = Boolean(head && head.status === 'overhead_clear');
  const objName = getAlertLabel(track, language);
  const dirText = getDirectionText(track.direction, language);
  const ttc = track.ttc;

  if (track.threatLevel === 'emergency' && track.threatReason === 'ttc' && ttc && Number.isFinite(ttc.seconds)) {
    if (language === 'en-US') return `Stop! ${objName} ${dirText}, estimated TTC ~${ttc.seconds.toFixed(1)}s.`;
    if (language === 'zh-CN') return `请立刻停步！${dirText}${objName}预计约${ttc.seconds.toFixed(1)}秒后可能碰撞。`;
    return `請立即停步！${dirText}${objName}約 ${ttc.seconds.toFixed(1)} 秒後可能碰撞。`;
  }
  if (track.threatLevel === 'emergency' && track.threatReason === 'approach') {
    if (language === 'en-US') return 'Stop! ' + objName + ' may be approaching ' + dirText + '.';
    if (language === 'zh-CN') return '请停步！' + dirText + objName + '可能正在接近。';
    return '請停步！' + dirText + objName + '可能正在接近。';
  }
  if (track.threatLevel === 'emergency') {
    const headTag = isHead ? (language === 'en-US' ? 'head-height ' : language === 'zh-CN' ? '头部高度' : '頭部高度') : '';
    if (language === 'en-US') return `Stop! ${headTag}${objName} very close ${dirText}.`;
    if (language === 'zh-CN') return `请立刻停步！${dirText}${headTag}${objName}距离过近。`;
    return `請立即停步！${dirText}${headTag}${objName}距離過近。`;
  }

  if (isOverheadClear) {
    const hText = Number.isFinite(head.bottomHeightMeters) ? head.bottomHeightMeters.toFixed(1) : '';
    if (language === 'en-US') {
      return `${objName} overhead ${dirText} (est. ${hText}m high, above head).`;
    }
    if (language === 'zh-CN') {
      return `${dirText}上方有${objName}（底约${hText}米，高于身高），请留意。`;
    }
    return `${dirText}上方有${objName}（底約${hText}米，高過頭頂），請留意。`;
  }

  if (isHead) {
    if (track.threatLevel === 'ambient') {
      if (language === 'en-US') return `${objName} ${dirText}, possibly at head height. Take care.`;
      if (language === 'zh-CN') return `${dirText}有${objName}，可能在头部高度，请留意。`;
      return `${dirText}有${objName}，可能在頭部高度，請留意。`;
    }
    if (head && head.status === 'fallback_head') {
      if (language === 'en-US') return `${objName} ${dirText}, possibly at head height. Slow down.`;
      if (language === 'zh-CN') return `${dirText}有${objName}，可能在头部高度，请放慢。`;
      return `${dirText}有${objName}，可能在頭部高度，請放慢。`;
    }
    let hHint = '';
    if (head && Number.isFinite(head.bottomHeightMeters)) {
      if (head.bottomHeightMeters >= 0.95) {
        hHint = language === 'en-US' ? ` (clearance ~${head.bottomHeightMeters.toFixed(1)}m)`
          : language === 'zh-CN' ? `（底约${head.bottomHeightMeters.toFixed(1)}米）`
          : `（底約${head.bottomHeightMeters.toFixed(1)}米）`;
      } else if (Number.isFinite(head.topHeightMeters)) {
        hHint = language === 'en-US' ? ` (height ~${head.bottomHeightMeters.toFixed(1)}-${head.topHeightMeters.toFixed(1)}m)`
          : language === 'zh-CN' ? `（高约${head.bottomHeightMeters.toFixed(1)}至${head.topHeightMeters.toFixed(1)}米）`
          : `（高約${head.bottomHeightMeters.toFixed(1)}至${head.topHeightMeters.toFixed(1)}米）`;
      }
    }
    if (language === 'en-US') {
      return Number.isFinite(dist)
        ? `Head-height ${objName} about ${dist.toFixed(1)}m ${dirText}${hHint}. Slow down.`
        : `Head-height ${objName} ${dirText}. Please slow down.`;
    }
    if (language === 'zh-CN') {
      return Number.isFinite(dist)
        ? `${dirText}约${dist.toFixed(1)}米有头部高度${objName}${hHint}，请放慢。`
        : `${dirText}有头部高度${objName}，请放慢。`;
    }
    return Number.isFinite(dist)
      ? `${dirText}約${dist.toFixed(1)}米有頭部高度${objName}${hHint}，請放慢。`
      : `${dirText}有頭部高度${objName}，請放慢。`;
  }

  if (track.threatLevel === 'warning') {
    if (language === 'en-US') {
      return Number.isFinite(dist)
        ? `${objName} about ${dist.toFixed(1)}m ${dirText}. Please slow down.`
        : `${objName} ${dirText}, distance uncertain. Slow down.`;
    }
    if (language === 'zh-CN') {
      return Number.isFinite(dist)
        ? `${dirText}约${dist.toFixed(1)}米有${objName}，请放慢。`
        : `${dirText}有${objName}，距离不确定，请放慢。`;
    }
    return Number.isFinite(dist)
      ? `${dirText}約${dist.toFixed(1)}米有${objName}，請放慢。`
      : `${dirText}有${objName}，距離不確定，請放慢。`;
  }

  if (track.walkingPath && track.walkingPath.status === 'side') {
    if (language === 'en-US') return `${objName} off path ${dirText}.`;
    if (language === 'zh-CN') return `${dirText}偏离路径处有${objName}。`;
    return `${dirText}（偏離行進路徑）有${objName}，請留意。`;
  }

  if (language === 'en-US') return `${objName} detected ${dirText}.`;
  if (language === 'zh-CN') return `${dirText}有${objName}，请注意。`;
  return `${dirText}有${objName}，請小心。`;
}

function fuseClassVotes(previousVotes, className, score) {
  const votes = Array.isArray(previousVotes) ? previousVotes.slice(-4) : [];
  votes.push({ className, weight: Math.max(0.1, score || 0.5) });
  const totals = {};
  votes.forEach(v => {
    totals[v.className] = (totals[v.className] || 0) + v.weight;
  });
  let bestClass = className;
  let bestWeight = -1;
  Object.keys(totals).forEach(k => {
    if (totals[k] > bestWeight) {
      bestWeight = totals[k];
      bestClass = k;
    }
  });
  return { votes, fusedClass: bestClass };
}

function smoothBbox(prevBox, nextBox, alpha) {
  if (!prevBox) return nextBox.slice();
  const inv = 1 - alpha;
  return [
    prevBox[0] * inv + nextBox[0] * alpha,
    prevBox[1] * inv + nextBox[1] * alpha,
    prevBox[2] * inv + nextBox[2] * alpha,
    prevBox[3] * inv + nextBox[3] * alpha
  ];
}

class ObstacleTracker {
  constructor() {
    this.tracks = new Map();
    this.trackSeq = 0;
  }

  reset() {
    this.tracks.clear();
    this.trackSeq = 0;
  }

  findMatch(prediction, frameWidth, frameHeight, now, pose, settings) {
    const mode = normalizeAlgorithmMode(settings && settings.algorithmMode);
    if (mode === 'baseline') return null; // Strict baseline: zero cross-frame tracking
    const allowCrossClass = mode === 'full_fusion';
    const [x, y, width, height] = prediction.bbox;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const hasPose = Boolean(pose && pose.orientationAvailable && Number.isFinite(pose.pitchDeg));
    const vFocal = hasPose ? geometry.getVerticalFocalLengthPixels(frameWidth, frameHeight, settings) : 0;
    let bestSame = null;
    let bestSameScore = -Infinity;
    let bestCross = null;
    let bestCrossIou = -Infinity;

    this.tracks.forEach(track => {
      if (track.matchedAt === now) return;
      if (now - track.time > THRESHOLDS.TRACK_TIMEOUT_MS) return;

      let shiftY = 0;
      if (hasPose && track.orientationAvailable && Number.isFinite(track.pitchDeg)) {
        const deltaPitchRad = (pose.pitchDeg - track.pitchDeg) * Math.PI / 180;
        shiftY = Math.tan(deltaPitchRad) * vFocal;
      }
      const shiftedBox = [track.bbox[0], track.bbox[1] + shiftY, track.bbox[2], track.bbox[3]];
      const iouRaw = boundingBoxIoU(prediction.bbox, track.bbox);
      const iouShifted = shiftY !== 0 ? boundingBoxIoU(prediction.bbox, shiftedBox) : iouRaw;
      const iou = Math.max(iouRaw, iouShifted);
      const distRaw = Math.hypot(cx - track.centerX, cy - track.centerY) / Math.max(frameWidth, frameHeight);
      const distShifted = shiftY !== 0
        ? Math.hypot(cx - track.centerX, cy - (track.centerY + shiftY)) / Math.max(frameWidth, frameHeight)
        : distRaw;
      const centerDist = Math.min(distRaw, distShifted);

      if (track.className === prediction.class || track.rawClassName === prediction.class) {
        if (iou < 0.08 && centerDist > 0.14) return;
        // Screen-relative distance alone can link two different small pedestrians.
        // Keep the pitch-compensated match when the camera tilts.
        if (allowCrossClass && iou === 0) {
          const dy = Math.min(Math.abs(cy - track.centerY), Math.abs(cy - track.centerY - shiftY));
          if (Math.abs(cx - track.centerX) > Math.max(width, track.bbox[2])
              || dy > Math.max(height, track.bbox[3])) return;
        }
        const score = iou - centerDist * 0.35;
        if (score > bestSameScore) {
          bestSameScore = score;
          bestSame = track;
        }
      } else if (allowCrossClass && iou >= THRESHOLDS.FUSION_CROSS_CLASS_IOU && iou > bestCrossIou) {
        bestCrossIou = iou;
        bestCross = track;
      }
    });
    return bestSame || bestCross;
  }

  updateTrack(prediction, frame, settings, learnedHeights, pitchSamples) {
    const mode = normalizeAlgorithmMode(settings && settings.algorithmMode);
    const isBaseline = mode === 'baseline';
    const isFullFusion = mode === 'full_fusion';
    const now = frame.capturedAt;
    const frameWidth = frame.width;
    const frameHeight = frame.height;
    const motion = isBaseline
      ? { level: 'stable', angularSpeedDegPerSec: 0, shakeStdDevDeg: 0, oscillating: false, available: false }
      : (frame.motion || geometry.analyzeMotionStability(pitchSamples, now));
    // Strict baseline: no cross-frame matching, no Kalman filter, no EMA smoothing.
    const previous = isBaseline ? null : this.findMatch(prediction, frameWidth, frameHeight, now, frame.pose, settings);
    const key = previous ? previous.key : `track-${++this.trackSeq}`;

    const { votes, fusedClass } = isFullFusion
      ? fuseClassVotes(previous && previous.classVotes, prediction.class, prediction.score)
      : { votes: [{ className: prediction.class, weight: prediction.score }], fusedClass: prediction.class };
    const smoothAlpha = motion.level === 'stable' ? 0.68 : 0.48;
    const fusedBox = (isFullFusion && previous)
      ? smoothBbox(previous.bbox, prediction.bbox, smoothAlpha)
      : prediction.bbox.slice();
    const fusedPrediction = { class: fusedClass, score: prediction.score, bbox: fusedBox };

    const [x, y, width, height] = fusedBox;
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const sceneZone = geometry.getSceneZone(fusedPrediction, frameWidth, frameHeight, frame.pose, settings);
    // Strict baseline: does NOT read or mutate learnedHeights.
    const distanceInfo = geometry.estimateDistanceInfo(
      { class: fusedClass, score: prediction.score, bbox: prediction.bbox },
      frameWidth,
      frameHeight,
      isBaseline ? Object.assign({}, frame, { testing: true }) : frame,
      settings,
      isBaseline ? {} : learnedHeights,
      isBaseline ? [] : pitchSamples
    );
    const distanceFilter = (isBaseline || distanceInfo.source === 'uncertain')
      ? null
      : geometry.smoothDistance(previous && previous.className === fusedClass
          && previous.distanceSource === distanceInfo.source ? previous.distanceFilter : null, distanceInfo, now, frame.frameId);

    const area = Math.max(1, width * height);
    const elapsedSeconds = previous ? Math.max(0.05, (now - previous.time) / 1000) : null;
    const areaExpansionRate = (!isBaseline && previous && previous.area > 0)
      ? (area - previous.area) / previous.area / elapsedSeconds
      : 0;

    const aspectRatio = width / Math.max(1, height);
    const prevAspectRatio = previous && previous.aspectRatio ? previous.aspectRatio : aspectRatio;
    const aspectRatioDelta = Math.abs(aspectRatio - prevAspectRatio) / Math.max(0.1, prevAspectRatio);

    const seenCount = isBaseline ? 1 : (previous ? previous.seenCount + 1 : 1);
    const scoreEma = isBaseline
      ? prediction.score
      : (previous ? previous.scoreEma * 0.55 + prediction.score * 0.45 : prediction.score);

    const effectiveDistance = distanceFilter ? distanceFilter.distance : distanceInfo.distance;
    const effectiveDistanceConf = distanceFilter ? distanceFilter.confidence : (distanceInfo.confidence || 0);
    const headHazard = isBaseline
      ? {
          status: ((sceneZone && sceneZone.name === 'headChest') || AIRBORNE_SET.has(fusedClass)) ? 'fallback_head' : 'ground_low',
          isHeadHazard: Boolean((sceneZone && sceneZone.name === 'headChest') || AIRBORNE_SET.has(fusedClass)),
          clearsHead: false,
          bottomHeightMeters: null,
          topHeightMeters: null,
          label: ((sceneZone && sceneZone.name === 'headChest') || AIRBORNE_SET.has(fusedClass)) ? '類別/區域頭高（基線）' : '地面/腰部'
        }
      : geometry.estimateHeadHazard(
          fusedPrediction,
          frameWidth,
          frameHeight,
          frame.pose,
          settings,
          { distance: effectiveDistance, confidence: effectiveDistanceConf },
          sceneZone,
          frame.mode === 'demo'
        );

    const reliableForPath = Number.isFinite(effectiveDistance) && effectiveDistanceConf >= THRESHOLDS.MIN_REPORTED_DISTANCE_CONFIDENCE
      ? effectiveDistance
      : null;
    const walkingPath = isFullFusion
      ? geometry.assessWalkingPath(fusedBox, frameWidth, frameHeight, reliableForPath, settings)
      : {
          status: (centerX > frameWidth * 0.25 && centerX < frameWidth * 0.75) ? 'blocking' : 'edge',
          inPath: centerX > frameWidth * 0.25 && centerX < frameWidth * 0.75,
          lateralCenterMeters: null,
          minLateralMeters: null,
          label: isBaseline ? '中央區（基線）' : '中央區（標準）'
        };

    const track = {
      key,
      fromHeadScan: !!prediction.fromHeadScan,
      algorithmMode: mode,
      time: now,
      matchedAt: now,
      capturedAt: now,
      bbox: fusedBox,
      rawBbox: prediction.bbox.slice(),
      score: prediction.score,
      scoreEma,
      seenCount,
      missedFrames: 0,
      coasted: false,
      classVotes: votes,
      // Keep the raw class for evaluation, but avoid announcing a disputed name.
      classUncertain: votes.filter(v => v.className === fusedClass).length < votes.length * 0.8,
      rawClassName: prediction.class,
      className: fusedClass,
      centerX,
      centerY,
      aspectRatio,
      pitchDeg: frame.pose && frame.pose.orientationAvailable ? frame.pose.pitchDeg : 0,
      orientationAvailable: Boolean(frame.pose && frame.pose.orientationAvailable),
      motionLevel: motion.level,
      distance: isBaseline
        ? (distanceInfo.source === 'uncertain' ? null : distanceInfo.distance)
        : (distanceFilter ? distanceFilter.distance : null),
      distanceVelocity: distanceFilter ? distanceFilter.velocity : 0,
      distanceConfidence: isBaseline
        ? (distanceInfo.source === 'uncertain' ? 0 : (distanceInfo.confidence || 0))
        : (distanceFilter ? distanceFilter.confidence : 0),
      distanceFilter,
      sceneZone,
      headHazard,
      walkingPath,
      area,
      areaExpansionRate,
      emergencyAlerted: false,
      announcedLevel: null,
      alertToken: null,
      alertDelivered: false,
      audioDelivered: false,
      hapticDelivered: false,
      direction: getDirection(fusedPrediction, frameWidth),
      rawDistance: Number.isFinite(distanceInfo.rawDistance) ? distanceInfo.rawDistance : distanceInfo.distance,
      rawDistanceConfidence: Number.isFinite(distanceInfo.rawDistanceConfidence)
        ? distanceInfo.rawDistanceConfidence
        : (distanceInfo.confidence || 0),
      distanceSource: distanceInfo.source === 'uncertain'
        ? 'uncertain'
        : ((distanceFilter && distanceFilter.source) || distanceInfo.source),
      distanceDecision: distanceInfo.distanceDecision || '',
      learnedEvent: distanceInfo.learnedEvent || null
    };

    const walkingSpeedMps = (settings && settings.walkingSpeedMps > 0)
      ? settings.walkingSpeedMps
      : THRESHOLDS.DEFAULT_WALKING_SPEED_MPS;

    track.approachAnalysis = isFullFusion
      ? this.classifyApproachVsShake(track, previous, motion, aspectRatioDelta)
      : {
          status: (!isBaseline && motion.level === 'stable' && track.areaExpansionRate >= THRESHOLDS.AREA_EXPANSION_EMERGENCY_RATE)
            ? 'real_approach' : 'steady',
          isRealApproach: !isBaseline && motion.level === 'stable' && track.areaExpansionRate >= THRESHOLDS.AREA_EXPANSION_EMERGENCY_RATE,
          shakeFiltered: false,
          approachStreak: 0,
          aspectRatioDelta: Math.round(aspectRatioDelta * 100) / 100
        };
    const trendInfo = this.computeMotionTrend(track, motion);
    track.motionTrend = trendInfo.trend;
    track.motionTrendLabel = trendInfo.label;
    track.ttc = isFullFusion
      ? this.computeTtc(track, previous, walkingSpeedMps, motion)
      : { seconds: null, source: 'none', imminent: false, walkingEtaSeconds: null, approachTrendSeconds: null };
    this.evaluateThreat(track, frameWidth, motion, walkingSpeedMps, mode);
    // Only carry delivery state within the same alert episode.
    if (previous && previous.className === track.className && previous.threatLevel === track.threatLevel
        && previous.classUncertain === track.classUncertain) {
      track.announcedLevel = previous.announcedLevel;
      track.alertToken = previous.alertToken;
      track.emergencyAlerted = Boolean(previous.emergencyAlerted);
    }
    this.evaluateReliability(track, motion, frame, mode);
    track.riskScore = this.computeRiskScore(track);

    if (!isBaseline) {
      this.tracks.set(key, track);
    }
    return { track, previous };
  }

  /**
   * Multi-frame dropout coasting — ONLY active when full_fusion is explicitly passed.
   */
  coastUnmatchedTracks(frame, matchedKeys, settings) {
    if (!settings || normalizeAlgorithmMode(settings.algorithmMode) !== 'full_fusion') return [];
    const now = frame.capturedAt;
    const coastedPairs = [];
    this.tracks.forEach((track, key) => {
      if (matchedKeys.has(key)) return;
      const age = now - track.time;
      if (
        track.confirmed
        && track.missedFrames < THRESHOLDS.FUSION_COAST_MAX_FRAMES
        && age > 0
        && age <= THRESHOLDS.FUSION_COAST_MAX_MS
      ) {
        const held = Object.assign({}, track, {
          missedFrames: track.missedFrames + 1,
          coasted: true,
          compositeConfidence: Math.max(0, (track.compositeConfidence || 0) * 0.85)
        });
        held.riskScore = this.computeRiskScore(held);
        this.tracks.set(key, held);
        coastedPairs.push({ track: held, previous: track });
      }
    });
    return coastedPairs;
  }

  classifyApproachVsShake(track, previous, motion, aspectRatioDelta) {
    const growingArea = track.areaExpansionRate >= 0.08;
    const closingMetric = track.distanceConfidence >= 0.4 && track.distanceVelocity <= -0.35;
    const consistentShape = aspectRatioDelta <= 0.25;
    const severeShake = motion && motion.level === 'severe_shake';
    const oscillating = Boolean(motion && motion.oscillating);
    const moderateShake = motion && motion.level === 'moderate_shake';

    const prevStreak = previous && previous.approachAnalysis ? previous.approachAnalysis.approachStreak : 0;
    const continuous = previous && !previous.coasted && previous.className === track.className
      && previous.distanceSource === track.distanceSource;
    const approachStreak = continuous && (growingArea || closingMetric) && consistentShape && !severeShake && !oscillating
      ? prevStreak + 1
      : 0;

    const needed = moderateShake ? 3 : 2;
    const isRealApproach = approachStreak >= needed;
    const shakeFiltered = (growingArea || closingMetric) && !isRealApproach && (severeShake || oscillating || !consistentShape);

    return {
      status: isRealApproach ? 'real_approach' : shakeFiltered ? 'shake_filtered' : 'steady',
      isRealApproach,
      shakeFiltered,
      approachStreak,
      aspectRatioDelta: Math.round(aspectRatioDelta * 100) / 100
    };
  }

  computeMotionTrend(track, motion) {
    if (track.seenCount < 2 || track.algorithmMode === 'baseline') {
      return { trend: 'unknown', label: '未知' };
    }
    if (motion && motion.level === 'severe_shake') {
      return { trend: 'unknown', label: '未知' };
    }
    const hasReliableVel = track.distanceConfidence >= 0.35 && Number.isFinite(track.distanceVelocity);
    if (
      (hasReliableVel && track.distanceVelocity <= -0.2)
      || (track.approachAnalysis && track.approachAnalysis.isRealApproach && track.areaExpansionRate >= 0.12)
    ) {
      return { trend: 'approaching', label: '接近中' };
    }
    if (
      (hasReliableVel && track.distanceVelocity >= 0.2)
      || ((!motion || motion.level === 'stable') && track.areaExpansionRate <= -0.15)
    ) {
      return { trend: 'receding', label: '遠離中' };
    }
    if (hasReliableVel || track.seenCount >= 2) {
      return { trend: 'steady', label: '穩定' };
    }
    return { trend: 'unknown', label: '未知' };
  }

  /**
   * Separates real measured in-path TTC (seconds, from velocity/expansion only),
   * off-path approach trend (approachTrendSeconds, never claims collision),
   * and assumed walking-speed ETA (walkingEtaSeconds, only when steady in-path).
   */
  computeTtc(track, previous, walkingSpeedMps, motion) {
    const dist = getReliableThreatDistance(track);
    const severeShake = motion && motion.level === 'severe_shake';
    const oscillating = Boolean(motion && motion.oscillating);
    const inPath = Boolean(track.walkingPath && track.walkingPath.inPath);
    const isSteady = track.motionTrend === 'steady';
    const isReceding = track.motionTrend === 'receding';
    const realApproach = Boolean(track.approachAnalysis && track.approachAnalysis.isRealApproach);
    // Guard against single-frame distance-source switch (e.g. height -> ground-angle) creating fake velocity spikes.
    const consistentSource = Boolean(previous && previous.distanceSource === track.distanceSource);

    let measuredSeconds = null;
    let measuredSource = 'none';
    if (
      !severeShake
      && !oscillating
      && realApproach
      && consistentSource
      && Number.isFinite(dist)
      && track.distanceConfidence >= 0.35
      && track.distanceVelocity <= -0.2
    ) {
      measuredSeconds = Math.round(Math.max(0.1, dist / Math.abs(track.distanceVelocity)) * 10) / 10;
      measuredSource = 'velocity';
    } else if (
      realApproach
      && track.areaExpansionRate >= 0.15
      && track.seenCount >= 2
    ) {
      measuredSeconds = Math.round(Math.max(0.2, 2 / track.areaExpansionRate) * 10) / 10;
      measuredSource = 'expansion';
    }

    // Off-path objects NEVER output collision TTC (seconds = null, imminent = false).
    if (!inPath) {
      return {
        seconds: null,
        source: measuredSeconds !== null ? 'off_path_trend' : 'none',
        imminent: false,
        walkingEtaSeconds: null,
        approachTrendSeconds: measuredSeconds
      };
    }

    if (measuredSeconds !== null) {
      return {
        seconds: measuredSeconds,
        source: measuredSource,
        imminent: measuredSeconds <= THRESHOLDS.TTC_EMERGENCY_SECONDS,
        walkingEtaSeconds: (Number.isFinite(dist) && walkingSpeedMps > 0)
          ? Math.round(Math.max(0.2, dist / walkingSpeedMps) * 10) / 10
          : null,
        approachTrendSeconds: measuredSeconds
      };
    }

    const walkingEtaSeconds = (!isReceding && isSteady && Number.isFinite(dist) && walkingSpeedMps > 0)
      ? Math.round(Math.max(0.2, dist / walkingSpeedMps) * 10) / 10
      : null;

    return {
      seconds: null,
      source: 'none',
      imminent: false,
      walkingEtaSeconds,
      approachTrendSeconds: null
    };
  }

  evaluateThreat(track, frameWidth, motion, walkingSpeedMps, mode = 'full_fusion') {
    const isFullFusion = mode === 'full_fusion';
    const closingSpeed = (isFullFusion && motion && motion.level === 'stable' && track.distanceVelocity < -0.2 && track.distanceConfidence >= 0.4)
      ? Math.abs(track.distanceVelocity)
      : 0;
    const dyn = isFullFusion
      ? geometry.computeDynamicThresholds(walkingSpeedMps, closingSpeed)
      : {
          emergencyMeters: THRESHOLDS.DISTANCE_EMERGENCY_METERS,
          warningMeters: THRESHOLDS.DISTANCE_WARNING_METERS,
          effectiveSpeedMps: THRESHOLDS.DEFAULT_WALKING_SPEED_MPS
        };
    track.dynamicEmergencyMeters = dyn.emergencyMeters;
    track.dynamicWarningMeters = dyn.warningMeters;

    if (track.headHazard && track.headHazard.clearsHead) {
      track.threatLevel = 'ambient';
      track.approachSource = 'none';
      track.threatReason = 'overhead_clear';
      return;
    }

    const inPath = track.walkingPath ? track.walkingPath.inPath : (track.centerX > frameWidth * 0.25 && track.centerX < frameWidth * 0.75);
    const offPath = track.walkingPath && track.walkingPath.status === 'side';
    const immediateClose = inPath
      && track.rawDistanceConfidence >= THRESHOLDS.NEAR_DISTANCE_CONFIDENCE
      && Number.isFinite(track.rawDistance)
      && track.rawDistance < dyn.emergencyMeters;

    const realApproach = Boolean(track.approachAnalysis && track.approachAnalysis.isRealApproach);
    const fastDistanceApproach = inPath
      && realApproach
      && track.distanceConfidence >= 0.5
      && track.distanceVelocity <= -1.2;
    const approachingFast = inPath && realApproach && (
      track.areaExpansionRate >= THRESHOLDS.AREA_EXPANSION_EMERGENCY_RATE
      || fastDistanceApproach
    );
    // A brief apparent size jump can disagree with the filtered range trend.
    // Keep the warning when both range and velocity TTC exceed their warning bands.
    const distantApproach = approachingFast && track.ttc && track.ttc.source === 'velocity'
      && track.ttc.seconds > THRESHOLDS.TTC_WARNING_SECONDS
      && track.distance > dyn.warningMeters && track.rawDistance > dyn.warningMeters;
    const ttcEmergency = Boolean(track.ttc && track.ttc.imminent && track.seenCount >= 2);
    const ttcWarning = Boolean(
      inPath
      && track.ttc
      && (track.ttc.source === 'velocity' || track.ttc.source === 'expansion')
      && Number.isFinite(track.ttc.seconds)
      && track.ttc.seconds <= THRESHOLDS.TTC_WARNING_SECONDS
    );

    const reliableDistance = Number.isFinite(track.distance)
      && track.distanceConfidence >= THRESHOLDS.MIN_REPORTED_DISTANCE_CONFIDENCE;
    let distanceTier = reliableDistance
      ? (track.distance < dyn.emergencyMeters && inPath
          ? 'emergency'
          : track.distance < dyn.warningMeters ? 'warning' : 'ambient')
      : (track.headHazard && track.headHazard.isHeadHazard && inPath ? 'warning' : 'ambient');

    if (offPath && distanceTier === 'emergency') {
      distanceTier = 'warning';
    }
    if (offPath && distanceTier === 'warning' && Number.isFinite(track.distance) && track.distance > 1.8) {
      distanceTier = 'ambient';
    }

    if (immediateClose) {
      track.threatLevel = 'emergency';
      track.threatReason = 'distance';
    } else if (ttcEmergency) {
      track.threatLevel = 'emergency';
      track.threatReason = 'ttc';
    } else if (approachingFast) {
      track.threatLevel = distantApproach ? 'warning' : 'emergency';
      track.threatReason = 'approach';
    } else if (ttcWarning && distanceTier === 'ambient') {
      track.threatLevel = 'warning';
      track.threatReason = 'ttc';
    } else {
      track.threatLevel = distanceTier;
      track.threatReason = distanceTier === 'ambient' ? 'ambient' : 'distance';
    }
    track.approachSource = fastDistanceApproach ? 'velocity' : 'area';
  }

  evaluateReliability(track, motion, frame, mode = 'full_fusion') {
    const isDemo = frame.mode === 'demo';
    const level = motion ? motion.level : 'stable';
    const lowLight = Boolean(frame.frameQuality && frame.frameQuality.state === 'low_light');
    const stabilityScore = level === 'stable' ? 1 : level === 'moderate_shake' ? 0.65 : 0.25;
    const persistenceScore = Math.min(1, track.seenCount / 3);
    const distScore = Math.max(0, Math.min(1, track.distanceConfidence || 0));
    let composite = Math.max(0, Math.min(1,
      track.scoreEma * 0.45
      + persistenceScore * 0.25
      + distScore * 0.15
      + stabilityScore * 0.15
    ));
    if (lowLight) composite *= 0.85;

    if (mode === 'baseline') {
      track.compositeConfidence = Math.round(composite * 1000) / 1000;
      track.requiredFrames = 1;
      track.confirmed = true;
      return;
    }

    let requiredFrames = THRESHOLDS.CONFIRM_FRAMES_STABLE;
    if (level === 'severe_shake' || track.scoreEma < 0.5 || lowLight) {
      requiredFrames = THRESHOLDS.CONFIRM_FRAMES_SHAKY;
    }
    const fastTrack = !track.fromHeadScan && level === 'stable'
      && !lowLight
      && track.score >= THRESHOLDS.FAST_TRACK_EMERGENCY_SCORE
      && track.threatLevel === 'emergency';

    const confirmed = isDemo
      ? (track.seenCount >= 2 || fastTrack)
      : (fastTrack || (
          track.seenCount >= requiredFrames
          && composite >= THRESHOLDS.MIN_COMPOSITE_CONFIDENCE
          && (level !== 'severe_shake' || track.scoreEma >= 0.55)
        ));

    track.compositeConfidence = Math.round(composite * 1000) / 1000;
    track.requiredFrames = requiredFrames;
    track.confirmed = confirmed;
  }

  computeRiskScore(track) {
    const dist = getReliableThreatDistance(track);
    const emer = track.dynamicEmergencyMeters || THRESHOLDS.DISTANCE_EMERGENCY_METERS;
    const warn = track.dynamicWarningMeters || THRESHOLDS.DISTANCE_WARNING_METERS;

    let distPts = 10;
    if (Number.isFinite(dist)) {
      if (dist <= emer) distPts = 32;
      else if (dist <= warn) distPts = 18 + Math.round(((warn - dist) / Math.max(0.2, warn - emer)) * 14);
      else distPts = Math.max(2, Math.round(14 * Math.exp(-(dist - warn) / 2.5)));
    }

    // Only award TTC points for measured approaching velocity/expansion, never for stationary objects.
    let ttcPts = 0;
    if (
      track.ttc
      && (track.ttc.source === 'velocity' || track.ttc.source === 'expansion')
      && Number.isFinite(track.ttc.seconds)
    ) {
      if (track.ttc.seconds <= 2.0) ttcPts = 24;
      else if (track.ttc.seconds <= 4.0) ttcPts = 15;
      else if (track.ttc.seconds <= 6.0) ttcPts = 6;
    }

    let pathPts = 10;
    if (track.walkingPath) {
      pathPts = track.walkingPath.status === 'blocking' ? 18
        : track.walkingPath.status === 'edge' ? 10 : 2;
    }

    let headPts = 5;
    if (track.headHazard) {
      headPts = track.headHazard.status === 'head_collision' ? 14
        : track.headHazard.status === 'fallback_head' ? 10
        : track.headHazard.status === 'upper_body' ? 8
        : track.headHazard.status === 'overhead_clear' ? 0 : 5;
    }

    const prio = MODEL_CONFIG.priorities[track.className] || 1;
    const confPts = Math.min(12, Math.round((track.compositeConfidence || 0) * 10 + (prio - 1) * 10));

    let total = distPts + ttcPts + pathPts + headPts + confPts;
    if (track.headHazard && track.headHazard.clearsHead) total = Math.min(total, 22);
    return Math.max(0, Math.min(100, Math.round(total)));
  }

  clean(now) {
    this.tracks.forEach((track, key) => {
      if (now - track.time > THRESHOLDS.TRACK_TIMEOUT_MS) {
        this.tracks.delete(key);
      }
    });
  }

  selectPrimaryTrack(trackPairs) {
    if (!trackPairs || !trackPairs.length) return null;
    const rankMap = { emergency: 3, warning: 2, ambient: 1 };
    // A held detection can fill a dropout, but cannot dispatch a new alert.
    const hasLiveRisk = trackPairs.some(({track}) => track.confirmed && !track.coasted
      && (track.threatLevel === 'emergency' || track.threatLevel === 'warning'));
    const candidates = hasLiveRisk ? trackPairs.filter(({track}) => !track.coasted) : trackPairs.slice();
    const sorted = candidates.sort((a, b) => {
      const confDiff = (b.track.confirmed ? 1 : 0) - (a.track.confirmed ? 1 : 0);
      if (confDiff !== 0) return confDiff;
      const rankDiff = (rankMap[b.track.threatLevel] || 0) - (rankMap[a.track.threatLevel] || 0);
      if (rankDiff !== 0) return rankDiff;
      const scoreDiff = (b.track.riskScore || 0) - (a.track.riskScore || 0);
      if (scoreDiff !== 0) return scoreDiff;
      const distA = getReliableThreatDistance(a.track);
      const distB = getReliableThreatDistance(b.track);
      if (Number.isFinite(distA) && Number.isFinite(distB)) {
        return distA - distB;
      }
      const prioA = MODEL_CONFIG.priorities[a.track.className] || 1;
      const prioB = MODEL_CONFIG.priorities[b.track.className] || 1;
      return (b.track.score * prioB) - (a.track.score * prioA);
    });
    return sorted[0];
  }
}

module.exports = {
  ObstacleTracker,
  normalizeAlgorithmMode,
  boundingBoxIoU,
  getDirection,
  getDirectionText,
  getReliableThreatDistance,
  isThreatDistanceUncertain,
  getThreatDetailText,
  getAlertLabel,
  getWarningMessage
};
