"""Build offline MP3 in a staging directory. Requires FFmpeg and numpy."""
from pathlib import Path
import subprocess, os, wave, concurrent.futures
import numpy as np

root = Path(__file__).resolve().parents[1]
tmp = root.parent/'tmp'
stage = tmp/'audio434'
source = tmp/'voice434'
ffmpeg = os.getenv('FFMPEG', 'ffmpeg')
jobs = []
for lang in ['yue-HK','zh-CN','en-US']:
    folder = Path('assets/audio/phrases') if lang == 'yue-HK' else Path('pack5')/lang
    waves = sorted((source/lang).glob('*.wav'))
    assert len(waves) == 107
    jobs.extend((p, folder/(p.stem+'.mp3')) for p in waves)
for folder in ('assets/audio','assets/audio/distance'):
    jobs.extend((p, Path(folder)/p.name) for p in (root/'miniprogram'/folder).glob('*.mp3'))
assert len(jobs) == 343

def run(args, raw=None):
    return subprocess.run([ffmpeg,'-v','error',*args],input=raw,stdout=subprocess.PIPE,check=True).stdout

def encode(job):
    p, rel = job
    target=stage/rel
    target.parent.mkdir(parents=True,exist_ok=True)
    if p.suffix == '.wav':
        with wave.open(str(p)) as w:
            assert w.getnchannels()==1 and w.getsampwidth()==2
            rate=w.getframerate()
            pcm=w.readframes(w.getnframes())
    else:
        # Reuse previously encoded 8 kbps clips without another lossy conversion.
        if p.read_bytes()[:3] == bytes.fromhex("fff318"):
            target.write_bytes(p.read_bytes())
            return target.stat().st_size
        rate=22050
        pcm=run(['-i',str(p),'-ar',str(rate),'-ac','1','-f','s16le','-'])
    a=np.frombuffer(pcm,dtype='<i2').astype(float)
    voiced=np.flatnonzero(np.abs(a)>210)
    a=a[max(0,voiced[0]-int(rate*.030)):voiced[-1]+int(rate*.038)]
    rms=np.sqrt(np.mean(a*a))
    gain=min(29000/np.max(np.abs(a)),3700/rms)
    speed=1 if len(a)/rate<.36 or p.suffix=='.mp3' else 1.16
    raw=(a*gain).astype('<i2').tobytes()
    data=run(['-f','s16le','-ar',str(rate),'-ac','1','-i','-','-af',f'atempo={speed}',
              '-ar','16000','-c:a','libmp3lame','-b:a','8k','-cutoff','3700','-compression_level','0',
              '-write_xing','0','-id3v2_version','0','-f','mp3','-'],raw)
    assert len(data)>140 and data[:2]==b'\xff\xf3',rel
    target.write_bytes(data)
    return len(data)
with concurrent.futures.ThreadPoolExecutor(5) as pool:
    sizes=list(pool.map(encode,jobs))
print('Clips, min, max, total bytes:',len(sizes),min(sizes),max(sizes),sum(sizes))
assert sum(sizes)<=200000
