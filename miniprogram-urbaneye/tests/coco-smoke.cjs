// Offline comparison against the web model. Run with node tests/coco-smoke.cjs
const fs=require('node:fs'), path=require('node:path'), {pathToFileURL}=require('node:url')
const assert=require('node:assert/strict')
const vendor=path.resolve(__dirname,'../../程式4.0/vendor')
const ort=require(vendor+'/onnxruntime/ort.wasm.min.js')
const tf=require(vendor+'/tensorflow/tf.min.js')
const {CocoSsdEngine,decodeBox}=require('../miniprogram/utils/detectors')
const spec=require('../miniprogram/utils/coco-parts')
ort.env.wasm.numThreads=1
ort.env.wasm.wasmPaths=pathToFileURL(vendor+'/onnxruntime/').href
async function run(){
  const p=vendor+'/tensorflow/coco-ssd/'
  const m=require(p+'model.json')
  const w=m.weightsManifest[0]
  const b=Buffer.concat(w.paths.map(f=>fs.readFileSync(p+f)))
  const ref=await tf.loadGraphModel(tf.io.fromMemory({modelTopology:m.modelTopology,
    weightSpecs:w.weights,weightData:b.buffer.slice(b.byteOffset,b.byteOffset+b.length)}))
  const data=Buffer.concat(spec.parts.map(f=>Buffer.from(require('../miniprogram/utils/'+String(f).split("'")[1]),'base64')))
  assert.equal(data.length,spec.size)
  assert.equal(require('node:crypto').createHash('sha1').update(data).digest('hex'),spec.digest)
  const s=await ort.InferenceSession.create(new Uint8Array(data),{executionProviders:['wasm']})
  const engine=new CocoSsdEngine()
  try {
    for(const [width,height] of [[300,300],[480,360]]){
      const rgba=new Uint8Array(width*height*4).fill(128)
      const rgb=new Int32Array(width*height*3)
      for(let i=0;i<width*height;i++){
        for(let c=0;c<3;c++){
          rgb[3*i+c]=rgba[4*i+c]=width===300?128:((i%width)*3+Math.floor(i/width)*7+c*80)%256
        }
      }
      const input=tf.tensor4d(rgb,[1,height,width,3],'int32')
      const out=await ref.executeAsync(input)
      const scores=out[0].dataSync(), boxes=out[1].dataSync()
      const tensor=engine.preprocessFrame(rgba.buffer,width,height)
      const {detections:r}=await s.run({images:new ort.Tensor('float32',tensor,[1,3,300,300])})
      const stride=8+spec.classes.length
      assert.deepEqual(r.dims,[1,1917,stride])
      let boxError=0, scoreError=0
      for(let i=0;i<1917;i++){
        const decoded=decodeBox(r.data,i*stride)
        decoded.forEach((v,j)=>{boxError+=Math.abs(v-boxes[i*4+j])})
        spec.ids.forEach((id,k)=>{scoreError+=Math.abs(r.data[i*stride+8+k]-scores[i*90+id-1])})
      }
      boxError/=1917*4
      scoreError/=1917*spec.classes.length
      console.log({width,height,classes:spec.classes.length,boxError,scoreError})
      tf.dispose([input,...out])
      assert.ok(boxError<0.002 && scoreError<0.002,'ONNX differs from TFJS')
      engine.decodeYoloOutput(r,width,height)
    }
  }finally{ref.dispose();await s.release()}
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
