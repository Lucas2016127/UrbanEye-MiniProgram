// Optional local compatibility test. Uses the web runtime only, never calls a service.
const path = require('node:path')
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const base = path.join(__dirname,'../../程式4.0/vendor/onnxruntime')
const ort = require(path.join(base,'ort.wasm.min.js'))
const {YoloInferenceEngine} = require('../miniprogram/utils/yolo')
const {HeadScan}=require('../miniprogram/utils/head-scan')
const {DEFAULT_SETTINGS}=require('../miniprogram/utils/storage')
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = pathToFileURL(base+path.sep).href
const model = Buffer.concat([1,2,3,4,6].flatMap(i=>['a','b'].map(k=>
  Buffer.from(require('../miniprogram/pack'+i+'/'+k),'base64'))))
;(async()=>{
  const session=await ort.InferenceSession.create(new Uint8Array(model),{executionProviders:['wasm']})
  try {
    const engine=new YoloInferenceEngine()
    const rgba=new Uint8Array(480*360*4).fill(120)
    const input=engine.preprocessFrame(rgba.buffer,480,360)
    assert.deepEqual(session.inputNames,['images'])
    const out=await session.run({images:new ort.Tensor('float32',input,[1,3,480,480])})
    const {dims,data}=out[session.outputNames[0]]
    assert.deepEqual(dims,[1,15,4725])
    assert.ok(data.every(Number.isFinite))
    const boxes=engine.decodeYoloOutput({shape:dims,data},480,360)
    assert.equal(boxes.length,0)
    const scan=new HeadScan()
    const plan=scan.prepare({width:480,height:360,data:rgba},null,{...DEFAULT_SETTINGS,headScanEnabled:true},Date.now(),{})
    assert.equal(plan.state,'ready')
    const {width,height}=plan.roi
    const crop=engine.preprocessFrame(scan.pixels,width,height)
    const second=await session.run({images:new ort.Tensor('float32',crop,[1,3,480,480])})
    const cropOutput=second[session.outputNames[0]]
    assert.deepEqual(cropOutput.dims,[1,15,4725])
    assert.ok(cropOutput.data.every(Number.isFinite))
    const local=engine.decodeYoloOutput({shape:cropOutput.dims,data:cropOutput.data},width,height)
    assert.equal(local.length,0)
    console.log('WASM crop',width,height,'uniform gray detections:',local.length)
    console.log('WASM v41-11cls-480',session.inputNames,session.outputNames,dims,'uniform gray detections:',boxes.length)
  } finally {await session.release()}
})().catch(e=>{console.error(e.message);process.exitCode=1})

