// Generate five data packages from the team's v41-11cls-480 HD unified export, leaving pack5 for speech.
const fs = require('node:fs')
const path = require('node:path')
const hash = require('node:crypto')
const model = fs.readFileSync(process.argv[2] || path.join(__dirname, '../../測試紀錄/4.4.0_高清480統一11類模型/v41_11cls_480_fp16_io32.onnx'))
if (hash.createHash('sha256').update(model).digest('hex') !== '8b68c83af7c73061c8c5cf6d5b6456621ee3ef6317f5da95b34cd66f49d23944') {
  throw Error('Unexpected model. Review input/output shapes, labels and update both fingerprints.')
}
const packages = [1,2,3,4,6]
const count = packages.length * 2
for (let i=0; i<count; i++) {
  const root = path.join(__dirname, '../miniprogram/pack' + packages[Math.floor(i/2)])
  fs.mkdirSync(root,{recursive:true})
  const part = model.subarray(Math.floor(model.length*i/count), Math.floor(model.length*(i+1)/count))
  fs.writeFileSync(path.join(root, i%2 ? 'b.js' : 'a.js'), "module.exports = '" + part.toString('base64') + "'\n")
}

