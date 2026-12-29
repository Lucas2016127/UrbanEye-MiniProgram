// Trim the synthesized PCM before encoding the offline MP3s for pack5.
const fs = require('node:fs')
const { encodePrompt } = require('./encode-prompt.cjs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const rawDir = path.join(__dirname, '.phrase-raw-ml')
const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'phrases-multilang.json'), 'utf8'))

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

function resampleLinear(pcm, srcRate, dstRate) {
  const srcCount = pcm.length / 2
  const dstCount = Math.max(1, Math.round((srcCount * dstRate) / srcRate))
  const out = Buffer.alloc(dstCount * 2)
  const ratio = srcRate / dstRate
  for (let i = 0; i < dstCount; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = pcm.readInt16LE(Math.min(srcCount - 1, idx) * 2)
    const s1 = pcm.readInt16LE(Math.min(srcCount - 1, idx + 1) * 2)
    const sample = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)))
    out.writeInt16LE(sample, i * 2)
  }
  return out
}

function writeWav(rate, pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

let grandTotal = 0
for (const lang of ['zh-CN', 'en-US']) {
  const outDir = path.join(root, 'miniprogram/pack5', lang)
  fs.mkdirSync(outDir, { recursive: true })
  let total = 0
  for (const key of Object.keys(data[lang])) {
    const { rate, pcm } = readPcm(fs.readFileSync(path.join(rawDir, lang, key + '.wav')))
    const samples = pcm.length / 2
    let start = 0, end = samples - 1
    while (start < samples && Math.abs(pcm.readInt16LE(start * 2)) < 480) start++
    while (end > start && Math.abs(pcm.readInt16LE(end * 2)) < 480) end--
    const pad = Math.round(rate * 0.025)
    start = Math.max(0, start - pad)
    end = Math.min(samples - 1, end + pad)
    const trimmed = pcm.subarray(start * 2, (end + 1) * 2)
    const resampled = resampleLinear(trimmed, rate, 11025)
    const mp3 = encodePrompt(writeWav(11025, resampled))
    fs.writeFileSync(path.join(outDir, key + '.mp3'), mp3)
    total += mp3.length
  }
  grandTotal += total
  console.log(lang, (total / 1024).toFixed(1), 'KB')
}
console.log('pack5 total audio:', (grandTotal / 1024).toFixed(1), 'KB')
