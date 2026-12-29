// Trims leading/trailing silence from tools/.phrase-raw/*.wav and writes mono MP3 clips
// to miniprogram/assets/audio/phrases/. Run after tools/gen-phrases.ps1.
const fs = require('node:fs')
const { encodePrompt } = require('./encode-prompt.cjs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const rawDir = path.join(__dirname, '.phrase-raw')
const outDir = path.join(root, 'miniprogram/assets/audio/phrases')
const phrases = JSON.parse(fs.readFileSync(path.join(__dirname, 'phrases.json'), 'utf8'))

function readPcm(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw Error('not wav')
  let offset = 12, format = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      format = { channels: buffer.readUInt16LE(body + 2), rate: buffer.readUInt32LE(body + 4), bits: buffer.readUInt16LE(body + 14) }
    } else if (id === 'data') {
      if (!format || format.channels !== 1 || format.bits !== 16) throw Error('expected mono 16-bit PCM')
      return { rate: format.rate, pcm: buffer.subarray(body, body + size) }
    }
    offset = body + size + (size % 2)
  }
  throw Error('no data chunk')
}

function writeWav(rate, pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

fs.mkdirSync(outDir, { recursive: true })
let total = 0
for (const key of Object.keys(phrases)) {
  const { rate, pcm } = readPcm(fs.readFileSync(path.join(rawDir, key + '.wav')))
  if (rate !== 16000) throw Error(key + ': expected 16 kHz')
  const samples = pcm.length / 2
  const threshold = 500
  let start = 0, end = samples - 1
  while (start < samples && Math.abs(pcm.readInt16LE(start * 2)) < threshold) start++
  while (end > start && Math.abs(pcm.readInt16LE(end * 2)) < threshold) end--
  const pad = Math.round(rate * 0.03)
  start = Math.max(0, start - pad)
  end = Math.min(samples - 1, end + pad)
  const out = encodePrompt(writeWav(rate, pcm.subarray(start * 2, (end + 1) * 2)))
  fs.writeFileSync(path.join(outDir, key + '.mp3'), out)
  total += out.length
  console.log(key.padEnd(28), (out.length / 1024).toFixed(1) + ' KB', phrases[key])
}
console.log('total', (total / 1024).toFixed(1), 'KB')
