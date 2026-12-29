const { YoloInferenceEngine } = require('./yolo')
const { MODEL_CONFIG } = require('./constants')
const yoloStore = require('./model')
const spec = require('./coco-parts')
const { boundingBoxIoU } = require('./tracker')
const cocoStore = yoloStore.createStore('coco-ssd-' + spec.digest.slice(0, 8) + '.onnx',
  'COCO-SSD', spec.size, spec.digest, spec.parts)

function toUint8View(data) {
  if (!data) return null
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return new Uint8Array(data)
}

function toFloat32View(data) {
  if (!data) return null
  if (data instanceof Float32Array) return data
  if (ArrayBuffer.isView(data)) return new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
  return new Float32Array(data)
}

// The TFJS graph uses ResizeBilinear with align_corners=false and [-1,1] RGB.
class CocoSsdEngine extends YoloInferenceEngine {
  constructor() {
    super(cocoStore, 300)
    this.bilinearXTables = new Map()
  }

  getBilinearXTable(width) {
    let tbl = this.bilinearXTables.get(width)
    if (!tbl) {
      const size = this.inputSize
      const ix0 = new Int32Array(size)
      const ix1 = new Int32Array(size)
      const dx = new Float32Array(size)
      const scale = width / size
      for (let x = 0; x < size; x++) {
        const sx = x * scale
        const i0 = sx | 0
        ix0[x] = i0 * 4
        ix1[x] = Math.min(i0 + 1, width - 1) * 4
        dx[x] = sx - i0
      }
      tbl = { ix0, ix1, dx }
      this.bilinearXTables.set(width, tbl)
    }
    return tbl
  }

  preprocessFrame(buffer, width, height, target = this.inputBuffer) {
    const src = toUint8View(buffer)
    const size = this.inputSize
    const plane = size * size
    const plane2 = plane * 2
    const inv1275 = 1 / 127.5
    const { ix0, ix1, dx } = this.getBilinearXTable(width)
    const scaleY = height / size
    const rowStride = width * 4

    for (let y = 0; y < size; y++) {
      const sy = y * scaleY
      const iy = sy | 0
      const dy = sy - iy
      const omy = 1 - dy
      const r0 = iy * rowStride
      const r1 = Math.min(iy + 1, height - 1) * rowStride
      const dstRow = y * size
      for (let x = 0; x < size; x++) {
        const d = dx[x]
        const omd = 1 - d
        const p00 = r0 + ix0[x]
        const p01 = r0 + ix1[x]
        const p10 = r1 + ix0[x]
        const p11 = r1 + ix1[x]
        const dst = dstRow + x
        const r = (src[p00] * omd + src[p01] * d) * omy + (src[p10] * omd + src[p11] * d) * dy
        const g = (src[p00 + 1] * omd + src[p01 + 1] * d) * omy + (src[p10 + 1] * omd + src[p11 + 1] * d) * dy
        const b = (src[p00 + 2] * omd + src[p01 + 2] * d) * omy + (src[p10 + 2] * omd + src[p11 + 2] * d) * dy
        target[dst] = r * inv1275 - 1
        target[plane + dst] = g * inv1275 - 1
        target[plane2 + dst] = b * inv1275 - 1
      }
    }
    return target
  }

  decodeYoloOutput(output, width, height) {
    if (!output || !output.data) throw Error('缺少 COCO-SSD 輸出')
    const data = toFloat32View(output.data)
    const stride = 8 + spec.classes.length
    if (data.length !== 1917 * stride || (output.shape && output.shape.join(',') !== '1,1917,' + stride)) {
      throw Error('COCO-SSD 輸出維度不符')
    }
    const confThreshold = 0.30
    const boxes = []
    for (let i = 0; i < data.length; i += stride) {
      let best = i + 8
      for (let k = i + 8; k < i + stride; k++) {
        // Approximate sigmoid kernels can overshoot by a few float32 ULPs.
        if (!(data[k] >= -1e-6 && data[k] <= 1 + 1e-6)) throw Error('COCO-SSD 分數無效')
        if (data[k] > data[best]) best = k
      }
      if (data[best] < confThreshold) continue
      const [y1, x1, y2, x2] = decodeBox(data, i)
      if (![x1, x2, y1, y2].every(Number.isFinite)) throw Error('COCO-SSD 座標無效')
      const left = Math.max(0, x1), top = Math.max(0, y1)
      const w = Math.min(1, x2) - left, h = Math.min(1, y2) - top
      if (w > 0 && h > 0) {
        boxes.push({
          class: spec.classes[best - i - 8],
          score: Math.min(1, data[best]),
          bbox: [left * width, top * height, w * width, h * height]
        })
      }
    }
    // COCO-SSD uses one class-agnostic suppression pass.
    boxes.sort((a, b) => b.score - a.score)
    const kept = []
    for (const box of boxes) {
      if (!kept.some(other => boundingBoxIoU(other.bbox, box.bbox) > 0.5)) kept.push(box)
      if (kept.length === 20) break
    }
    return kept
  }
}

// Each row contains [ty,tx,th,tw, anchor ymin,xmin,ymax,xmax, ...scores].
function decodeBox(d, i) {
  const h = d[i + 6] - d[i + 4], w = d[i + 7] - d[i + 5]
  const cy = d[i + 4] + h * (0.5 + d[i] / 10), cx = d[i + 5] + w * (0.5 + d[i + 1] / 10)
  const ry = h * Math.exp(d[i + 2] / 5) / 2, rx = w * Math.exp(d[i + 3] / 5) / 2
  return [cy - ry, cx - rx, cy + ry, cx + rx]
}

const detectors = [
  {
    key: 'yolo', name: '澳門街道 YOLO 11類', version: MODEL_CONFIG.releaseVersion, classes: MODEL_CONFIG.classNames,
    store: yoloStore, create: () => new YoloInferenceEngine()
  },
  {
    key: 'coco', name: 'COCO-SSD 全80類', version: 'coco-ssd-80-' + spec.digest.slice(0, 8), classes: spec.classes,
    store: cocoStore, create: () => new CocoSsdEngine()
  }
]
function getDetector(mode) { return detectors[mode === 'coco' ? 1 : 0] }
module.exports = { detectors, getDetector, CocoSsdEngine, decodeBox }
