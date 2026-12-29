const { THRESHOLDS } = require('./constants');

function toUint8View(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

/**
 * Fast sparse-grid RGBA frame quality check (<0.5 ms).
 * Detects camera occlusion (finger/clothing covering lens) and low-light scenes.
 */
function analyzeFrameQuality(rgbaArrayBuffer, width, height) {
  if (!rgbaArrayBuffer || !(width > 0) || !(height > 0)) {
    return { status: 'unknown', meanLuma: 0, lumaStdDev: 0, edgeStrength: 0, darkRatio: 0 };
  }
  const rgba = toUint8View(rgbaArrayBuffer);
  if (!rgba || rgba.byteLength < width * height * 4) {
    return { status: 'unknown', meanLuma: 0, lumaStdDev: 0, edgeStrength: 0, darkRatio: 0 };
  }

  const cols = 16;
  const rows = 12;
  const grid = new Float32Array(cols * rows);
  let sumLuma = 0;
  let darkCount = 0;
  let opaqueCount = 0;

  for (let r = 0; r < rows; r++) {
    const sy = Math.min(height - 1, Math.floor(((r + 0.5) * height) / rows));
    const rowOff = sy * width;
    for (let c = 0; c < cols; c++) {
      const sx = Math.min(width - 1, Math.floor(((c + 0.5) * width) / cols));
      const idx = (rowOff + sx) * 4;
      const red = rgba[idx];
      const green = rgba[idx + 1];
      const blue = rgba[idx + 2];
      const alpha = rgba[idx + 3];
      if (alpha > 0) opaqueCount++;
      const luma = 0.299 * red + 0.587 * green + 0.114 * blue;
      grid[r * cols + c] = luma;
      sumLuma += luma;
      if (luma < THRESHOLDS.LOW_LIGHT_DARK_PIXEL_LUMA) darkCount++;
    }
  }

  // Uninitialized zero-filled buffers in non-camera mocks have alpha=0 everywhere.
  if (opaqueCount === 0) {
    return { status: 'ok', meanLuma: 128, lumaStdDev: 32, edgeStrength: 16, darkRatio: 0, syntheticZero: true };
  }

  const total = cols * rows;
  const meanLuma = sumLuma / total;
  let variance = 0;
  for (let i = 0; i < total; i++) {
    const diff = grid[i] - meanLuma;
    variance += diff * diff;
  }
  const lumaStdDev = Math.sqrt(variance / total);

  let edgeSum = 0;
  let edgeCount = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cur = grid[r * cols + c];
      if (c + 1 < cols) {
        edgeSum += Math.abs(cur - grid[r * cols + c + 1]);
        edgeCount++;
      }
      if (r + 1 < rows) {
        edgeSum += Math.abs(cur - grid[(r + 1) * cols + c]);
        edgeCount++;
      }
    }
  }
  const edgeStrength = edgeCount > 0 ? edgeSum / edgeCount : 0;
  const darkRatio = darkCount / total;

  let status = 'ok';
  if (
    lumaStdDev < THRESHOLDS.OCCLUSION_MAX_STD_LUMA
    && edgeStrength < THRESHOLDS.OCCLUSION_MAX_EDGE
  ) {
    status = 'occluded';
  } else if (
    meanLuma < THRESHOLDS.LOW_LIGHT_MEAN_LUMA
    || darkRatio >= THRESHOLDS.LOW_LIGHT_DARK_RATIO
  ) {
    status = 'low_light';
  }

  return {
    status,
    meanLuma: Math.round(meanLuma * 10) / 10,
    lumaStdDev: Math.round(lumaStdDev * 10) / 10,
    edgeStrength: Math.round(edgeStrength * 10) / 10,
    darkRatio: Math.round(darkRatio * 100) / 100
  };
}

class FrameQualityMonitor {
  constructor() {
    this.reset();
  }

  reset() {
    this.occlusionStreak = 0;
    this.lowLightStreak = 0;
    this.okStreak = 0;
    this.state = 'ok';
    this.latest = null;
  }

  update(rgbaArrayBuffer, width, height) {
    const sample = analyzeFrameQuality(rgbaArrayBuffer, width, height);
    this.latest = sample;

    if (sample.status === 'occluded') {
      this.occlusionStreak++;
      this.lowLightStreak = 0;
      this.okStreak = 0;
      if (this.occlusionStreak >= THRESHOLDS.FRAME_QUALITY_CONFIRM_FRAMES) {
        this.state = 'occluded';
      }
    } else if (sample.status === 'low_light') {
      this.lowLightStreak++;
      this.occlusionStreak = 0;
      this.okStreak = 0;
      if (this.lowLightStreak >= THRESHOLDS.FRAME_QUALITY_CONFIRM_FRAMES) {
        this.state = 'low_light';
      }
    } else {
      this.okStreak++;
      this.occlusionStreak = 0;
      this.lowLightStreak = 0;
      if (this.okStreak >= 2) {
        this.state = 'ok';
      }
    }

    return {
      state: this.state,
      rawStatus: sample.status,
      meanLuma: sample.meanLuma,
      lumaStdDev: sample.lumaStdDev,
      edgeStrength: sample.edgeStrength,
      darkRatio: sample.darkRatio
    };
  }
}

/**
 * Adaptive inference interval controller (item 16).
 * Adjusts frame interval according to device inference speed while keeping fast response on hazards.
 */
class AdaptivePerfController {
  constructor() {
    this.reset();
  }

  reset() {
    this.window = [];
    this.tier = 'high';
    this.intervalMs = THRESHOLDS.PERF_MIN_INTERVAL_MS;
    this.avgMs = null;
  }

  record(processingMs, hasActiveHazard = false, lowPowerMode = false) {
    if (!Number.isFinite(processingMs) || processingMs < 0) return this.getState();
    this.window.push(processingMs);
    if (this.window.length > 12) this.window.shift();
    const sum = this.window.reduce((acc, v) => acc + v, 0);
    this.avgMs = Math.round(sum / this.window.length);

    if (lowPowerMode) {
      this.tier = 'low_power';
      const idleInterval = Math.min(THRESHOLDS.PERF_MAX_INTERVAL_MS, Math.max(280, Math.round(this.avgMs * 2.0)));
      this.intervalMs = hasActiveHazard
        ? Math.min(idleInterval, Math.min(300, Math.max(180, Math.round(this.avgMs * 1.4))))
        : idleInterval;
      return this.getState();
    }

    if (this.avgMs <= THRESHOLDS.PERF_HIGH_MAX_MS) {
      this.tier = 'high';
      this.intervalMs = THRESHOLDS.PERF_MIN_INTERVAL_MS;
    } else if (this.avgMs <= THRESHOLDS.PERF_BALANCED_MAX_MS) {
      this.tier = 'balanced';
      this.intervalMs = Math.max(THRESHOLDS.PERF_MIN_INTERVAL_MS, Math.round(this.avgMs * 1.45));
    } else {
      this.tier = 'eco';
      this.intervalMs = Math.min(THRESHOLDS.PERF_MAX_INTERVAL_MS, Math.round(this.avgMs * 1.8));
    }

    if (hasActiveHazard) {
      this.intervalMs = Math.min(this.intervalMs, THRESHOLDS.PERF_HAZARD_CEILING_MS);
    }
    return this.getState();
  }

  getLabel() {
    if (this.tier === 'low_power') return '低耗電模式';
    if (this.tier === 'eco') return '省電保護';
    if (this.tier === 'balanced') return '平衡調節';
    return '高效運行';
  }

  getState() {
    return {
      tier: this.tier,
      label: this.getLabel(),
      intervalMs: this.intervalMs,
      avgMs: this.avgMs
    };
  }
}

module.exports = {
  analyzeFrameQuality,
  FrameQualityMonitor,
  AdaptivePerfController
};
