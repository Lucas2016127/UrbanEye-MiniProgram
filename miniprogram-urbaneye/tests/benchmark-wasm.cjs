// Run from the project with node tests/benchmark-wasm.cjs [new-file.csv]
// Desktop component timing only. No camera, WeChat runtime, tracking, alerts or phone FPS.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { performance } = require('node:perf_hooks')
const { pathToFileURL } = require('node:url')
const { YoloInferenceEngine } = require('../miniprogram/utils/yolo')
const { HeadScan } = require('../miniprogram/utils/head-scan')
const { DEFAULT_SETTINGS } = require('../miniprogram/utils/storage')
const { MODEL_CONFIG, APP_VERSION } = require('../miniprogram/utils/constants')
const { percentile } = require('../miniprogram/utils/diagnostics')
const base = path.resolve(__dirname, '../../程式4.0/vendor/onnxruntime')
const ort = require(path.join(base, 'ort.wasm.min.js'))
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = pathToFileURL(base + path.sep).href

const warmup = 5
const count = 60
const model = Buffer.concat([1, 2, 3, 4, 6].flatMap(i => ['a','b'].map(k =>
  Buffer.from(require('../miniprogram/pack' + i + '/' + k), 'base64'))))
const frame = { width: 480, height: 360, data: new Uint8Array(480 * 360 * 4).fill(128) }
for (let i = 3; i < frame.data.length; i += 4) frame.data[i] = 255

async function main() {
  const session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] })
  const engine = new YoloInferenceEngine()
  const scan = new HeadScan()
  const rows = []
  async function predict(pixels, width, height) {
    const data = engine.preprocessFrame(pixels.buffer, width, height)
    const tensor = new ort.Tensor('float32', data, [1,3,320,320])
    const out = (await session.run({images: tensor}))[session.outputNames[0]]
    const boxes = engine.decodeYoloOutput({shape:out.dims, data:out.data}, width, height)
    return { out, boxes }
  }
  try {
    for (let i = -warmup; i < count; i++) {
      const start = performance.now()
      const full = await predict(frame.data, frame.width, frame.height)
      const split = performance.now()
      // Force one crop per pair to measure its incremental cost independent of live scheduling.
      const plan = scan.prepare(frame, null, {...DEFAULT_SETTINGS,headScanEnabled:true}, Date.now(), {sampling:true})
      assert.equal(plan.state, 'ready')
      const crop = await predict(scan.pixels, plan.roi.width, plan.roi.height)
      const end = performance.now()
      for (const result of [full, crop]) {
        assert.deepEqual(result.out.dims, [1,15,2100])
        assert.ok(result.out.data.every(Number.isFinite))
        assert.equal(result.boxes.length, 0)
      }
      if (i >= 0) rows.push([split-start, end-split, end-start])
    }
  } finally {
    await session.release()
  }
  const columns = ['fullMs','cropMs','pairMs']
  console.log({platform:'Desktop WASM, 1 thread', cpu:os.cpus()[0].model, node:process.version,
    app:APP_VERSION, model:MODEL_CONFIG.releaseVersion, input:'uniform gray 480x360', warmup, count})
  const stats = columns.map((step,j) => {
    const values = rows.map(row => row[j])
    return {step, mean:(values.reduce((a,b)=>a+b,0)/count).toFixed(2),
      p95:percentile(values,0.95).toFixed(2)}
  })
  console.table(stats)
  if (process.argv[2]) {
    const header = ['platform','model','input','sample',...columns].join(',')
    const lines = rows.map((row,i) => ['PC-WASM-1T',MODEL_CONFIG.releaseVersion,'gray480x360',
      i+1,...row.map(x => x.toFixed(5))].join(','))
    fs.writeFileSync(process.argv[2], [header,...lines,''].join('\r\n'), {flag:'wx'})
  }
}
main().catch(err => {console.error(err); process.exitCode = 1})
