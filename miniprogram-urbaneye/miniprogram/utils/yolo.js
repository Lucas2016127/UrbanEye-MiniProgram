const {makePlan,resizeRGB}=require('./resize-rgb');
const { MODEL_CONFIG } = require('./constants');
const { boundingBoxIoU } = require('./tracker');
const yoloStore = require('./model');

function classWiseNms(predictions, iouThreshold) {
  const sorted = predictions.slice().sort((a, b) => b.score - a.score);
  const kept = [];
  for (let i = 0; i < sorted.length; i++) {
    const candidate = sorted[i];
    let suppressed = false;
    for (let j = 0; j < kept.length; j++) {
      if (kept[j].class === candidate.class && boundingBoxIoU(kept[j].bbox, candidate.bbox) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(candidate);
  }
  return kept;
}

function toUint8View(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(data);
}

function toFloat32View(data) {
  if (!data) return null;
  if (data instanceof Float32Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4));
  }
  return new Float32Array(data);
}

class YoloInferenceEngine {
  constructor(store = yoloStore, inputSize = MODEL_CONFIG.inputSize) {
    this.store = store;
    this.session = null;
    this.auxSession = null;
    this.auxReady = false;
    this.auxInitPromise = null;
    this.auxCancelLoad = null;
    this.auxEpoch = 0;
    this.destroyedSessions = new WeakSet();
    this.ready = false;
    this.inputSize = inputSize;
    this.inputBuffer = new Float32Array(3 * this.inputSize * this.inputSize);
    this.bufferPool = [this.inputBuffer];
    this.resizePlans = [];
    this.xTables = new Map();
    this.activePrecisionLevel = null;
    this.lastTiming = null;
    this.mainInFlight = 0;
    this.onFailureCb = null;
    this.recoverPromise = null;
  }

  isNativeSupported() {
    return typeof wx.createInferenceSession === 'function';
  }

  destroySessionOnce(session) {
    if (!session || this.destroyedSessions.has(session)) return;
    this.destroyedSessions.add(session);
    if (typeof session.destroy === 'function') {
      try { session.destroy(); } catch (_) {}
    }
  }

  acquireInputBuffer() {
    if (this.bufferPool.length > 0) return this.bufferPool.pop();
    return new Float32Array(3 * this.inputSize * this.inputSize);
  }

  releaseInputBuffer(buf) {
    if (!buf) return;
    if (this.bufferPool.length < 3 && !this.bufferPool.includes(buf)) {
      this.bufferPool.push(buf);
    }
  }

  createSessionWithPrecision(precisionLevel, onFailure) {
    return new Promise((resolve, reject) => {
      try {
        const session = wx.createInferenceSession({
          model: this.store.getLocalModelPath(),
          precisionLevel,
          allowNPU: false,
          allowQuantize: false
        });
        this.session = session;
        this.cancelLoad = () => reject(Error('已取消載入'));
        session.onLoad(() => {
          if (this.session !== session) return;
          this.cancelLoad = null;
          this.ready = true;
          this.activePrecisionLevel = precisionLevel;
          resolve(true);
        });
        session.onError(err => {
          if (this.session !== session) return;
          if (this.ready && onFailure) return onFailure();
          this.ready = false;
          reject(new Error((err && err.errMsg) || 'ONNX 推論引擎初始化失敗'));
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async initNativeSession(onFailure) {
    if (!this.isNativeSupported()) {
      throw new Error('目前環境不支援 wx.createInferenceSession（請在真機調試或啟用模擬模式）');
    }
    if (!this.store.hasLocalModel()) {
      throw new Error('尚未安裝所選模型，請前往「模型與設定」下載');
    }
    this.onFailureCb = onFailure;
    this.destroy();
    this.onFailureCb = onFailure;
    try {
      return await this.createSessionWithPrecision(4, onFailure);
    } catch (err) {
      if (err && err.message === '已取消載入') throw err;
      this.destroy();
      this.onFailureCb = onFailure;
      return await this.createSessionWithPrecision(2, onFailure);
    }
  }

  ensureAuxSession() {
    if (this.auxReady && this.auxSession) return Promise.resolve(this.auxSession);
    if (this.auxInitPromise) return this.auxInitPromise;
    if (!this.isNativeSupported() || !this.store.hasLocalModel() || this.activePrecisionLevel === null) {
      return Promise.resolve(null);
    }
    const precision = this.activePrecisionLevel || 4;
    const myEpoch = this.auxEpoch;
    this.auxInitPromise = new Promise(resolve => {
      try {
        const session = wx.createInferenceSession({
          model: this.store.getLocalModelPath(),
          precisionLevel: precision,
          allowNPU: false,
          allowQuantize: false
        });
        this.auxSession = session;
        this.auxCancelLoad = () => resolve(null);
        session.onLoad(() => {
          if (this.auxSession !== session || this.auxEpoch !== myEpoch) {
            this.destroySessionOnce(session);
            return resolve(null);
          }
          this.auxCancelLoad = null;
          this.auxReady = true;
          this.auxInitPromise = null;
          resolve(session);
        });
        session.onError(() => {
          if (this.auxSession === session) {
            this.auxSession = null;
            this.auxReady = false;
            this.auxCancelLoad = null;
            this.auxInitPromise = null;
          }
          this.destroySessionOnce(session);
          resolve(null);
        });
      } catch (_) {
        this.auxSession = null;
        this.auxReady = false;
        this.auxCancelLoad = null;
        this.auxInitPromise = null;
        resolve(null);
      }
    });
    return this.auxInitPromise;
  }

  discardAuxSession() {
    this.auxEpoch++;
    if (this.auxCancelLoad) this.auxCancelLoad();
    this.auxCancelLoad = null;
    this.auxInitPromise = null;
    this.auxReady = false;
    const aux = this.auxSession;
    this.auxSession = null;
    this.destroySessionOnce(aux);
    // If aux pass fell back to the primary session and is still occupying it, detach and rebuild cleanly.
    if (this.mainInFlight > 0 && this.session) {
      const stale = this.session;
      this.session = null;
      this.ready = false;
      this.mainInFlight = 0;
      this.destroySessionOnce(stale);
      if (this.isNativeSupported() && this.store.hasLocalModel()) {
        const cb = this.onFailureCb;
        this.recoverPromise = this.initNativeSession(cb).catch(() => false).finally(() => {
          this.recoverPromise = null;
        });
      }
    }
  }

  destroy() {
    this.auxEpoch++;
    if (this.cancelLoad) this.cancelLoad();
    this.cancelLoad = null;
    if (this.auxCancelLoad) this.auxCancelLoad();
    this.auxCancelLoad = null;
    this.auxInitPromise = null;
    this.recoverPromise = null;
    const current = this.session;
    this.session = null;
    this.destroySessionOnce(current);
    const aux = this.auxSession;
    this.auxSession = null;
    this.auxReady = false;
    this.destroySessionOnce(aux);
    this.ready = false;
    this.mainInFlight = 0;
    this.activePrecisionLevel = null;
  }

  getXTable(srcWidth) {
    let table = this.xTables.get(srcWidth);
    if (!table) {
      const dstSize = this.inputSize;
      const x0 = new Int32Array(dstSize);
      const x1 = new Int32Array(dstSize);
      const wx = new Float32Array(dstSize);
      const scaleX = srcWidth / dstSize;
      const maxX = srcWidth - 1;
      for (let x = 0; x < dstSize; x++) {
        const fx = Math.max(0, Math.min(maxX, (x + 0.5) * scaleX - 0.5));
        const ix = fx | 0;
        x0[x] = ix * 4;
        x1[x] = Math.min(maxX, ix + 1) * 4;
        wx[x] = fx - ix;
      }
      table = { x0, x1, wx, exact: srcWidth === dstSize };
      if (this.xTables.size >= 2) this.xTables.delete(this.xTables.keys().next().value);
      this.xTables.set(srcWidth, table);
    }
    return table;
  }

  fastBilinear(rgbaArrayBuffer, srcWidth, srcHeight, targetBuffer = null) {
    const dstSize = this.inputSize;
    const planeSize = dstSize * dstSize;
    const rgba = rgbaArrayBuffer;
    const out = targetBuffer || this.inputBuffer;
    const scaleY = srcHeight / dstSize;
    const maxY = srcHeight - 1;
    const rowStride = srcWidth * 4;
    const inv255 = 1 / 255;
    const xTable = this.getXTable(srcWidth);
    const { x0, x1, wx, exact } = xTable;

    if (exact) {
      // Fast 1D vertical bilinear path when srcWidth === dstSize (e.g. 480x853 -> 480x480)
      for (let y = 0; y < dstSize; y++) {
        const fy = Math.max(0, Math.min(maxY, (y + 0.5) * scaleY - 0.5));
        const iy0 = fy | 0;
        const iy1 = iy0 < maxY ? iy0 + 1 : maxY;
        const wy1 = fy - iy0;
        const wy0 = 1 - wy1;
        const row0 = iy0 * rowStride;
        const row1 = iy1 * rowStride;
        const dstRow = y * dstSize;
        for (let x = 0; x < dstSize; x++) {
          const xb = x * 4;
          const i0 = row0 + xb;
          const i1 = row1 + xb;
          const dstIdx = dstRow + x;
          out[dstIdx] = (rgba[i0] * wy0 + rgba[i1] * wy1) * inv255;
          out[planeSize + dstIdx] = (rgba[i0 + 1] * wy0 + rgba[i1 + 1] * wy1) * inv255;
          out[2 * planeSize + dstIdx] = (rgba[i0 + 2] * wy0 + rgba[i1 + 2] * wy1) * inv255;
        }
      }
      return out;
    }

    // Four adjacent samples for near-native inputs.
    for (let y = 0; y < dstSize; y++) {
      const fy = Math.max(0, Math.min(maxY, (y + 0.5) * scaleY - 0.5));
      const iy0 = fy | 0;
      const iy1 = iy0 < maxY ? iy0 + 1 : maxY;
      const wy1 = fy - iy0;
      const wy0 = 1 - wy1;
      const row0 = iy0 * rowStride;
      const row1 = iy1 * rowStride;
      const dstRow = y * dstSize;
      for (let x = 0; x < dstSize; x++) {
        const ax = x0[x];
        const bx = x1[x];
        const w1 = wx[x];
        const w0 = 1 - w1;
        const i00 = row0 + ax;
        const i01 = row0 + bx;
        const i10 = row1 + ax;
        const i11 = row1 + bx;
        const dstIdx = dstRow + x;
        const r0 = rgba[i00] * w0 + rgba[i01] * w1;
        const r1 = rgba[i10] * w0 + rgba[i11] * w1;
        const g0 = rgba[i00 + 1] * w0 + rgba[i01 + 1] * w1;
        const g1 = rgba[i10 + 1] * w0 + rgba[i11 + 1] * w1;
        const b0 = rgba[i00 + 2] * w0 + rgba[i01 + 2] * w1;
        const b1 = rgba[i10 + 2] * w0 + rgba[i11 + 2] * w1;
        out[dstIdx] = (r0 * wy0 + r1 * wy1) * inv255;
        out[planeSize + dstIdx] = (g0 * wy0 + g1 * wy1) * inv255;
        out[2 * planeSize + dstIdx] = (b0 * wy0 + b1 * wy1) * inv255;
      }
    }
    return out;
  }

  preprocessFrame(rgbaArrayBuffer, srcWidth, srcHeight, targetBuffer = null) {
    const rgba = toUint8View(rgbaArrayBuffer);
    if (!Number.isInteger(srcWidth) || !Number.isInteger(srcHeight) ||
        srcWidth < 1 || srcHeight < 1 || srcWidth * srcHeight * 4 > rgba.length) {
      throw Error('影像尺寸無效');
    }
    const size = this.inputSize;
    if (targetBuffer && targetBuffer.length < size*size*3) throw Error('影像緩衝區大小不足');
    // Preserve the native-size path for modest resizes. At 2x decimation a
    // footprint spans more than one adjacent pair and needs a wider filter.
    if (Math.max(srcWidth,srcHeight) < 2*size) {
      return this.fastBilinear(rgba,srcWidth,srcHeight,targetBuffer);
    }
    let plan = this.resizePlans.find(p => p.w === srcWidth && p.h === srcHeight && p.size === size);
    if (!plan) {
      plan = makePlan(srcWidth, srcHeight, size);
      if (this.resizePlans.length >= 2) this.resizePlans.shift();
      this.resizePlans.push(plan);
    }
    return resizeRGB(rgba, targetBuffer || this.inputBuffer, plan);
  }

  runOnSession(session, rgbaArrayBuffer, frameWidth, frameHeight, isMain) {
    const t0 = Date.now();
    const inputBuf = this.acquireInputBuffer();
    this.preprocessFrame(rgbaArrayBuffer, frameWidth, frameHeight, inputBuf);
    const t1 = Date.now();
    if (isMain) this.mainInFlight++;
    return session.run({
      images: {
        shape: [1, 3, this.inputSize, this.inputSize],
        data: inputBuf.buffer,
        type: 'float32'
      }
    }).then(res => {
      const t2 = Date.now();
      const keys = Object.keys(res || {});
      if (!keys.length) throw Error('模型沒有輸出');
      const output = res[keys[0]];
      const predictions = this.decodeYoloOutput(output, frameWidth, frameHeight);
      const t3 = Date.now();
      if (isMain) {
        this.lastTiming = {
          preprocessMs: t1 - t0,
          inferMs: t2 - t1,
          decodeMs: t3 - t2,
          totalMs: t3 - t0
        };
      }
      return predictions;
    }).finally(() => {
      if (isMain && this.session === session) {
        this.mainInFlight = Math.max(0, this.mainInFlight - 1);
      }
      this.releaseInputBuffer(inputBuf);
    });
  }

  runNativeFrame(rgbaArrayBuffer, frameWidth, frameHeight, options = {}) {
    const byteLength = rgbaArrayBuffer ? rgbaArrayBuffer.byteLength : 0;
    if (!(frameWidth > 0 && frameHeight > 0) || !rgbaArrayBuffer || byteLength !== frameWidth * frameHeight * 4) {
      return Promise.reject(Error('鏡頭影像格式不符'));
    }
    const isAux = Boolean(options && options.aux);
    const signal = (options && options.signal) || null;
    const auxEpochAtStart = isAux ? this.auxEpoch : null;
    const isAuxCancelled = () => Boolean(
      isAux && ((signal && signal.cancelled) || auxEpochAtStart !== this.auxEpoch)
    );
    const exec = async () => {
      if (isAuxCancelled()) return [];
      if (this.recoverPromise) await this.recoverPromise;
      if (isAuxCancelled()) return [];
      if (!this.ready || !this.session) {
        throw new Error('推論引擎尚未就緒');
      }
      if (isAux) {
        const auxSession = await this.ensureAuxSession();
        // Never submit a cancelled/timed-out aux pass onto the primary session or auxSession.
        if (isAuxCancelled()) return [];
        if (auxSession) {
          return this.runOnSession(auxSession, rgbaArrayBuffer, frameWidth, frameHeight, false);
        }
      }
      if (isAuxCancelled()) return [];
      return this.runOnSession(this.session, rgbaArrayBuffer, frameWidth, frameHeight, true);
    };
    return exec();
  }

  decodeYoloOutput(output, frameWidth, frameHeight) {
    if (!output || !output.data) throw Error('缺少模型輸出');
    const data = toFloat32View(output.data);
    const shape = output.shape || [1, 4 + MODEL_CONFIG.classNames.length, 4725];
    const channels = shape[1];
    const count = shape[2];
    const expectedChannels = 4 + MODEL_CONFIG.classNames.length;
    if (shape.length !== 3 || shape[0] !== 1 || channels !== expectedChannels || count <= 0 || data.length < channels * count) {
      throw Error('模型輸出維度不符：' + JSON.stringify(shape));
    }
    const classNames = MODEL_CONFIG.classNames;
    const confThreshold = MODEL_CONFIG.preprocess.confidenceThreshold;
    const iouThreshold = MODEL_CONFIG.preprocess.nmsIouThreshold;
    const scaleX = frameWidth / this.inputSize;
    const scaleY = frameHeight / this.inputSize;

    const predictions = [];
    for (let i = 0; i < count; i++) {
      let bestScore = 0;
      let classIndex = -1;
      for (let c = 4; c < channels; c++) {
        const s = data[c * count + i];
        if (!Number.isFinite(s)) throw Error('模型分數無效');
        if (s > bestScore) {
          bestScore = s;
          classIndex = c - 4;
        }
      }
      if (bestScore < confThreshold || classIndex < 0) continue;
      const cx = data[i];
      const cy = data[count + i];
      const bw = data[2 * count + i];
      const bh = data[3 * count + i];
      if (![cx, cy, bw, bh].every(Number.isFinite)) throw Error('目標框座標無效');
      const left = Math.max(0, (cx - bw / 2) * scaleX);
      const top = Math.max(0, (cy - bh / 2) * scaleY);
      const right = Math.min(frameWidth, (cx + bw / 2) * scaleX);
      const bottom = Math.min(frameHeight, (cy + bh / 2) * scaleY);
      const className = classNames[classIndex];
      if (className && right > left && bottom > top) {
        predictions.push({
          class: className,
          score: bestScore,
          bbox: [left, top, right - left, bottom - top]
        });
      }
    }
    return classWiseNms(predictions, iouThreshold);
  }
}

module.exports = { YoloInferenceEngine, classWiseNms };
