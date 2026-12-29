// Slice the team's v41 Cantonese recordings. Never cut the decimal part in the middle of a number.
const fs = require('node:fs')
const path = require('node:path')
const {encodePrompt} = require('./encode-prompt.cjs')
const input = process.argv[2]
if (!input) throw Error('Supply the directory containing distance-yue.wav and distance-yue.json')
const wav = fs.readFileSync(path.join(input, 'distance-yue.wav'))
const ranges = JSON.parse(fs.readFileSync(path.join(input, 'distance-yue.json'), 'utf8'))
const output = path.join(__dirname, '../miniprogram/assets/audio/distance')
if (wav.length !== 5043320 || wav.readUInt32LE(24)!==22050 || wav.readUInt16LE(22)!==1 ||
    wav.readUInt16LE(34)!==16 || wav.toString('ascii',36,40)!=='data') throw Error('Expected v41 mono PCM')
fs.mkdirSync(output,{recursive:true})
function clip(key, source, duration) {
  const [start,limit] = ranges[source]
  const end = duration ? start + 2 * Math.round(22.05 * duration) : limit
  if (start<44 || end>limit || end>wav.length || end<=start) throw Error(source)
  const buf = Buffer.concat([wav.subarray(0,44),wav.subarray(start,end)])
  buf.writeUInt32LE(buf.length-8,4)
  buf.writeUInt32LE(buf.length-44,40)
  // Fade at the cut between the whole number and the decimal point.
  if (duration) for (let i=0;i<100;i++) {
    const p=buf.length-2*(i+1)
    buf.writeInt16LE(Math.round(buf.readInt16LE(p)*i/100),p)
  }
  fs.writeFileSync(path.join(output, key+'.mp3'),encodePrompt(buf,1))
}
const cutMs = [312,255,311,348,367]
cutMs.forEach((ms,n)=>clip('whole_'+n,'d'+(10*n+1),ms))
for (let n=1;n<=9;n++) clip('fraction_'+n,'s'+n)
clip('five','d50')
