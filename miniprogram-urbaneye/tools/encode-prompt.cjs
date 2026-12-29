// Keep speech on device. A raw CBR stream also lets the simulator time each clip
// directly from its MPEG frames, without a second duration table.
const { spawnSync } = require('node:child_process')

function encodePrompt(wav, tempo = 1.09) {
  const result = spawnSync(process.env.FFMPEG || 'ffmpeg', [
    '-v', 'error', '-f', 'wav', '-i', 'pipe:0', '-map_metadata', '-1',
    ...(tempo === 1 ? [] : ['-af', 'atempo=' + tempo]),
    '-ac', '1', '-ar', '22050', '-c:a', 'libmp3lame', '-b:a', '16k',
    '-compression_level', '0', '-write_xing', '0', '-id3v2_version', '0',
    '-f', 'mp3', 'pipe:1'
  ], { input: wav, windowsHide: true })
  if (result.error) throw result.error
  if (result.status || !result.stdout.length) throw Error(result.stderr.toString() || 'Empty MP3')
  return result.stdout
}

module.exports = { encodePrompt }
