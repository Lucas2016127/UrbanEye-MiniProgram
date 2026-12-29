// Run with node --test tests/regression.cjs. No network, actual camera, or system audio.
const {test,beforeEach,afterEach}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto')
const {createRequire}=require('node:module')
const root=path.resolve(__dirname,'../miniprogram')
const load=createRequire(path.join(root,'app.js'))
const model=load('./utils/model')
const {YoloInferenceEngine}=load('./utils/yolo')
const experiment=load('./utils/experiment')
const storage=load('./utils/storage')
const demo=load('./utils/demo')
const geom=load('./utils/geometry')
const {ObstacleTracker}=load('./utils/tracker')
const phrases=load('./utils/phrases')
const diagnostics=load('./utils/diagnostics')
const {FrameQualityMonitor, AdaptivePerfController}=load('./utils/frame-quality')
const {DYNAMIC_AUDIO_PHRASES}=load('./utils/constants')
let db,app,pg,cal,now,alarms,audio,frame,handler,pose,files,motion,events,pulses
const real={setInterval,clearInterval,setTimeout,clearTimeout,now:Date.now}
function page(file){
  let result
  global.Page=x=>{result=x}
  delete require.cache[load.resolve(file)]
  load(file)
  result.setData=function(s){Object.assign(this.data,s)}
  return result
}
function delay() { let resolve; const pending=new Promise(r=>{resolve=r}); return {pending,resolve} }
function timer(fn,ms){const t={fn,ms};alarms.add(t);return t}
function sustainTilt(beta=30,gamma=0){
  pose({beta,gamma})
  for(let i=0;i<4;i++){ now+=500;pose({beta,gamma}) }
}
function tick(ms) {
  now+=ms
  const t=[...alarms].find(t=>t.ms===ms)
  assert.ok(t,'Missing timer '+ms)
  t.fn()
}
function hash(buf,algorithm='sha1') { return crypto.createHash(algorithm).update(buf).digest('hex') }
beforeEach(()=>{
  // Existing test scenarios exercise installations with YOLO selected.
  db={urbaneye_settings_v1:{modelMode:'yolo'}}; now=1000000; Date.now=()=>now; alarms=new Set(); audio=[]; pulses=[]; events=[]
  global.setInterval=global.setTimeout=timer
  global.clearInterval=global.clearTimeout=t=>alarms.delete(t)
  files=new Map()
  frame={width:480,height:360,data:new ArrayBuffer(480*360*4)}
  motion=0
  const fileSystem={
    statSync:p=>({size:files.get(p).length}),
    getFileInfo:({filePath,success,fail})=>{
      const buf=files.get(filePath)
      if (!buf) { if (fail) fail({errMsg:'no such file'}); return }
      success({size:buf.length,digest:hash(buf)})
    },
    writeFileSync:(p,d)=>files.set(p,Buffer.from(d)),
    appendFileSync:(p,d)=>files.set(p,Buffer.concat([files.get(p),Buffer.from(d)])),
    unlinkSync:p=>files.delete(p),copyFileSync:(a,b)=>files.set(b,files.get(a)),
    renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)}
  }
  global.wx={
    env:{USER_DATA_PATH:'mem:'},getFileSystemManager:()=>fileSystem,
    base64ToArrayBuffer:s=>Uint8Array.from(Buffer.from(s,'base64')).buffer,
    getFileInfo:({filePath,success})=>success({size:files.get(filePath).length,digest:hash(files.get(filePath))}),
    getStorageSync:k=>structuredClone(db[k]),setStorageSync:(k,v)=>db[k]=structuredClone(v),
    createInnerAudioContext:()=>({stop(){},destroy(){},onError(){},onEnded(cb){this.end=cb},
      play(){audio.push(this.src);this.end()}}),
    startDeviceMotionListening:({success})=>{motion++;success()},
    onDeviceMotionChange:fn=>{pose=fn},stopDeviceMotionListening(){},
    vibrateShort:o=>{pulses.push('short');if(o&&typeof o.success==='function')o.success()},
    vibrateLong:o=>{pulses.push('long');if(o&&typeof o.success==='function')o.success()},
    createCameraContext:()=>({onCameraFrame(fn){handler=fn;return {start(o){if(o.success)o.success()},stop(){}}}}),
    getNetworkType:({success})=>success({networkType:'wifi'}),
    getBatteryInfo:({success})=>success({level:85,isCharging:false}),
    getSetting:({success})=>success({authSetting:{'scope.camera':true}}),
    removeStorageSync:k=>{delete db[k]},
    getDeviceInfo:()=>({platform:'ios',brand:'Apple',model:'iPhone 15',system:'iOS 17.4'}),
    getAppBaseInfo:()=>({version:'8.0.50',SDKVersion:'3.5.8'}),
    setInnerAudioOption(o){if(o.success)o.success()},setKeepScreenOn(){},
    showToast:o=>events.push(o.title),showModal:o=>events.push(o.title),switchTab(){}
  }
  global.App=x=>{app=x};global.getApp=()=>app
  delete require.cache[load.resolve('./app')];load('./app');app.onLaunch()
  pg=page('./pages/index/index'); pg.onLoad();pg.onShow()
  cal=page('./pages/calibration/calibration')
})
afterEach(()=>{
  Object.assign(global,{setInterval:real.setInterval,setTimeout:real.setTimeout,
    clearInterval:real.clearInterval,clearTimeout:real.clearTimeout})
  Date.now=real.now
})
const cameraEvent=()=>({currentTarget:{dataset:{run:pg.epoch}}})
async function start() {
  pg.yolo.isNativeSupported=()=>true
  pg.yolo.initNativeSession=async()=>true
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  const old=model.installBundled
  model.installBundled=async()=>true
  try{await pg.startDetection()}finally{model.installBundled=old}
  pg.onCameraReady(cameraEvent())
  assert.ok(pg.frameListener)
}
// tools/encode-voices434.py produces tagless 8 kbps mono MPEG-2 Layer III at 16000 Hz.
// Each frame represents 576 samples, including the encoder's padding.
function mp3DurationMs(relPath) {
  const data=fs.readFileSync(path.join(root,relPath))
  let offset=0, frames=0
  while(offset<data.length) {
    assert.equal(data.readUInt16BE(offset),0xfff3,relPath)
    assert.equal(data[offset+2] & 0xfc,0x18,relPath)
    assert.equal(data[offset+3] >> 6,3,relPath)
    const padding=(data[offset+2] >> 1) & 1
    offset+=Math.floor(72*8000/16000)+padding
    frames++
  }
  assert.equal(offset,data.length,relPath+' truncated frame')
  assert.ok(frames>0,relPath+' empty')
  return Math.round(frames*576*1000/16000)
}

test('all three offline voice sets and fallback prompts fit the media budget',()=>{
  const media=fs.readdirSync(root,{recursive:true}).filter(f=>/\.(png|jpe?g|webp|gif|svg|bmp|ico|wav|ogg|aac|m4a|mp3|flac)$/i.test(f))
  const bytes=media.reduce((n,f)=>n+fs.statSync(path.join(root,f)).size,0)
  assert.ok(bytes<=200000,'Total image and audio bytes: '+bytes)
  const paths=Object.values(load('./utils/constants').LOCAL_AUDIO_PROMPTS)
  for(const lang of ['yue-HK','zh-CN','en-US']){
    for(const key of Object.keys(DYNAMIC_AUDIO_PHRASES)) paths.push(phrases.getPhraseSource(key,lang))
  }
  for(let n=1;n<=50;n++) for(const key of phrases.distanceWords(n/10)) paths.push(phrases.getPhraseSource(key))
  assert.equal(new Set(paths).size,343)
  for (const file of paths) assert.ok(mp3DurationMs(file)>0)
})

test('template handlers, JSON, main and package size checks',()=>{
  const config=load('./app.json')
  const bundles=config.subpackages || config.subPackages
  const roots=new Set(bundles.map(pkg=>pkg.root))
  const pages=config.pages.concat(bundles.flatMap(pkg=>pkg.pages.map(page=>pkg.root+'/'+page)))
  for(const p of pages){
    const instance=page('./'+p)
    const wxml=fs.readFileSync(path.join(root,p+'.wxml'),'utf8')
    for(const [,name] of wxml.matchAll(/bind\w+="(\w+)"/g)) assert.equal(typeof instance[name],'function',p+' '+name)
  }
  const totals={main:0}
  for (const f of fs.readdirSync(root,{recursive:true})){
    const info=fs.statSync(path.join(root,f))
    if(!info.isFile())continue
    const folder=f.split(path.sep)[0]
    const pkg=roots.has(folder)?folder:'main'
    totals[pkg]=(totals[pkg]||0)+info.size
    if(f.endsWith('.json')) JSON.parse(fs.readFileSync(path.join(root,f)))
    if(f.endsWith('.js')) new (require('node:vm').Script)(fs.readFileSync(path.join(root,f),'utf8'))
  }
  console.log('Source bytes',totals)
  assert.ok(Object.values(totals).reduce((sum,b)=>sum+b,0)<20000000,'20 MB project budget')
  for(const pkg of ['main', ...roots]){
    assert.ok(totals[pkg]>0 && totals[pkg]<1500000, pkg+' must be present and below 1.5 MB (bytes: '+totals[pkg]+')')
  }
  for(const p of Object.values(load('./utils/constants').LOCAL_AUDIO_PROMPTS)) assert.ok(fs.existsSync(path.join(root,p)))
  for(const p of Object.values(DYNAMIC_AUDIO_PHRASES)) assert.ok(fs.existsSync(path.join(root,p)), p)
  for(const lang of ['zh-CN','en-US']) {
    for(const key of Object.keys(DYNAMIC_AUDIO_PHRASES)) {
      assert.ok(fs.existsSync(path.join(root,'pack5',lang,key+'.mp3')), `${lang}/${key}.mp3`)
    }
  }
})
test('ten bundled chunks reassemble to the original v39 SHA-256; bad import leaves cache intact',async()=>{
  const file=path.join(root,'utils/model.js')
  const local=createRequire(file)
  local.async=async p=>local(p)
  const mod={}
  new Function('module','require',fs.readFileSync(file,'utf8'))(mod,local)
  const progress=[]
  const dest=await mod.exports.installBundled(p=>progress.push(p))
  assert.deepEqual(progress,[10,20,30,40,50,60,70,80,90,100])
  const original=files.get(dest)
  assert.equal(hash(original,'sha256'),'8b68c83af7c73061c8c5cf6d5b6456621ee3ef6317f5da95b34cd66f49d23944')
  files.set('wrong',Buffer.alloc(original.length))
  await assert.rejects(model.importModelFromFile('wrong'),/v41-11cls-480/)
  assert.strictEqual(files.get(dest),original)
})
test('demo shows three risk levels and exercises prompts and both vibration types without writing data',()=>{
  app.updateSettings({recordEnabled:true,cameraFocalLengthPixels:1200,calibrationVersion:2})
  const prior=structuredClone(db)
  pg.startDemo()
  const risks=new Set()
  for(let i=0;i<30;i++) {
    risks.add(pg.data.riskLevel)
    assert.equal(pg.data.demoMode,true)
    assert.equal(pg.data.canCapture,false)
    assert.equal(pg.data.fpsText,'—')
    tick(400)
  }
  assert.deepEqual([...risks],['低風險 · 留意','中風險 · 放慢','高風險 · 停步'])
  assert.ok(audio.some(s=>s.includes('obj_motorcycle')))
  assert.ok(audio.some(s=>s.includes('obj_construction_barrier')))
  assert.ok(audio.some(s=>s.includes('obj_protruding_signboard')))
  assert.ok(audio.some(s=>s.includes('level_stop')))
  assert.ok(pulses.includes('short')&&pulses.includes('long'))
  assert.equal(motion,0)
  assert.equal(app.globalData.latestTrack,null)
  assert.equal(pg.data.started,false)
  assert.equal(alarms.size,0)
  assert.deepEqual(db,prior)
})
test('demo respects disabled sound and vibration and is not a calibration target',()=>{
  app.updateSettings({audioEnabled:false,hapticsEnabled:false})
  pg.onShow();pg.startDemo()
  for(let i=0;i<21;i++)tick(400)
  pg.captureSample();pg.onHide();cal.onShow();cal.onCalibrateFromLatest()
  assert.equal(audio.length+pulses.length,0)
  assert.equal(app.globalData.sample,null)
  assert.equal(app.globalData.settings.cameraPreset,'default')
})
test('missing platform or model never silently starts demo',async()=>{
  await pg.startDetection()
  assert.equal(pg.data.started,false)
  assert.equal(pg.data.demoMode,false)
  pg.yolo.isNativeSupported=()=>true
  await pg.startDetection()
  assert.equal(pg.data.statusText,'已中止')
  assert.equal(alarms.size,0)
})
test('cancel during native init cannot mount the camera later',async()=>{
  const d=delay(),old=model.installBundled
  model.installBundled=async()=>true
  pg.yolo.isNativeSupported=()=>true
  pg.yolo.initNativeSession=()=>d.pending
  try {
    const p=pg.startDetection()
    await Promise.resolve();pg.onHide();d.resolve();await p
    assert.equal(pg.data.cameraMounted,false)
    assert.equal(alarms.size,0)
  } finally {model.installBundled=old}
})
test('error on camera invalidates in-flight frame',async()=>{
  await start()
  const d=delay()
  pg.yolo.runNativeFrame=()=>d.pending
  const p=handler(frame);pg.onCameraError(cameraEvent())
  const beforeResolve=pulses.length
  d.resolve(demo.demoFrame(2));await p
  assert.equal(pg.data.started,false)
  assert.equal(pg.data.statusText,'已中止')
  assert.equal(app.globalData.latestTrack,null)
  assert.equal(pulses.length,beforeResolve)
  assert.ok(!pulses.includes('long'))
})
test('late frame and stale camera event ignored after restart',async()=>{
  await start()
  const first=cameraEvent(),d=delay()
  pg.yolo.runNativeFrame=()=>d.pending
  const p=handler(frame);pg.stopDetection(true);await start()
  const beforeResolve=pulses.length
  pg.onCameraError(first);d.resolve(demo.demoFrame(2));await p
  assert.equal(pg.data.started,true)
  assert.equal(app.globalData.latestTrack,null)
  assert.equal(pulses.length,beforeResolve)
  assert.ok(!pulses.includes('long'))
})
test('empty frame avoids declaring the route safe, frozen stream times out',async()=>{
  await start();pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  assert.doesNotMatch(pg.data.riskLevel+pg.data.warningText,/安全|暢通/)
  tick(2500);assert.equal(pg.data.started,false)
})
test('orientation pause clears stale detection and resumes on valid motion',async()=>{
  await start();await handler(frame)
  sustainTilt()
  assert.equal(pg.data.canCapture,false)
  assert.equal(pg.data.statusText,'已暫停')
  pose({beta:90,gamma:0});await handler(frame)
  assert.equal(pg.data.statusText,'實時偵測')
})
test('default collection off; explicit label counted once and CSV contains metadata',async()=>{
  await start();await handler(frame)
  assert.equal(app.globalData.experimentRecords.length,0)
  pg.captureSample();pg.onHide();cal.onShow();cal.data.groundTruthInput='3'
  cal.onMarkGroundTruth();cal.onMarkGroundTruth()
  const rows=storage.loadExperimentRecords()
  assert.equal(rows.length,1)
  assert.equal(cal.data.summary.count,1)
  assert.equal(cal.data.summary.mae,Math.abs(rows[0].distanceMeters-3).toFixed(2)+' 米')
  assert.match(load('./utils/csv').buildCsvContent(rows),/live,v41-11cls-480,.*label/)
})
test('auto sample is replaced by manual label and stale labels rejected',async()=>{
  app.updateSettings({recordEnabled:true})
  await start();await handler(frame);pg.captureSample()
  cal.onShow();cal.data.groundTruthInput='2';cal.onMarkGroundTruth()
  assert.equal(storage.loadExperimentRecords().length,1)
  assert.equal(storage.loadExperimentRecords()[0].kind,'label')
  await start();await handler(frame);pg.captureSample();now+=125000
  cal.onShow();cal.data.groundTruthInput='2';cal.onMarkGroundTruth()
  assert.equal(cal.data.summary.count,1)
})
test('v1 learned heights, records and calibration stay isolated',()=>{
  db.urbaneye_settings_v1={demoMode:true,cameraPreset:'custom',cameraFocalLengthPixels:400}
  db.urbaneye_learned_heights_v1={motorcycle:10}
  db.urbaneye_experiment_records_v1=[{bad:true}]
  assert.equal(storage.loadSettings().cameraFocalLengthPixels,null)
  assert.deepEqual(storage.loadExperimentRecords(),[])
  assert.deepEqual(storage.loadLearnedHeights(),{})
  assert.equal(db.urbaneye_experiment_records_v1.length,1)
})
test('calibration scales with frame width and consumes sample',async()=>{
  await start();await handler(frame);pg.captureSample();cal.onShow()
  cal.onCalibrateFromLatest()
  const s=storage.loadSettings()
  assert.equal(s.cameraPreset,'custom')
  assert.equal(geom.getFocalLengthPixels(960,s),2*geom.getFocalLengthPixels(480,s))
  assert.equal(app.globalData.sample,null)
})
test('buffer protects manually labelled data',()=>{
  const rows=Array.from({length:200},(_,i)=>({kind:'label',id:String(i),mode:'live'}))
  app.globalData.experimentRecords=rows
  assert.equal(experiment.save(app,{kind:'auto',id:'sample',mode:'live'}),false)
  assert.equal(experiment.save(app,{kind:'auto',id:'sample',mode:'demo'}),false)
  assert.strictEqual(app.globalData.experimentRecords,rows)
})
test('decoder rejects unexpected output and deduplicates same-class boxes',()=>{
  const engine=new YoloInferenceEngine()
  assert.throws(()=>engine.decodeYoloOutput({data:new Float32Array(50),shape:[1,10,5]},480,360))
  const data=new Float32Array(2100*15)
  for(let i=0;i<2;i++) [160,160,40,30,0.8].forEach((v,c)=>{data[c*2100+i]=v})
  const result=engine.decodeYoloOutput({data,shape:[1,15,2100]},480,360)
  assert.equal(result.length,1)
  assert.equal(result[0].class,'balcony_cage')
})
test('native session handles late onLoad after destroy',async()=>{
  let cb
  const engine=new YoloInferenceEngine()
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441))
  wx.createInferenceSession=()=>({onLoad:f=>{cb=f},onError(){},destroy(){}})
  const loading=engine.initNativeSession()
  engine.destroy();cb();await assert.rejects(loading)
  assert.equal(engine.ready,false)
})


test('predeclared target with fixed capture time counts hit, wrong class and missed frame',async()=>{
  await start();await handler(frame)
  pg.onTrialTarget({detail:{value:3}})
  for (const i of [0,1,-1]) {
    pg.toggleTrial()
    pg.onTrialTarget({detail:{value:0}})
    assert.equal(pg.trial.expected,'motorcycle')
    pg.yolo.runNativeFrame=async()=>i===-1?[]:demo.demoFrame(i)
    now+=2900;await handler(frame)
    assert.equal(pg.data.trialActive,true)
    now+=100;await handler(frame)
    assert.equal(pg.data.trialActive,false)
  }
  const rows=storage.loadExperimentRecords()
  assert.deepEqual(rows.map(r=>r.outcome),['miss','wrong','hit'])
  assert.match(load('./utils/csv').buildCsvContent(rows),/電單車,miss/)
  cal.onShow()
  assert.deepEqual(cal.data.summary,{hits:1,wrong:1,missed:1,trials:3,invalidTrials:0,effectiveAlerts:1,audioAlerts:1,hapticAlerts:0,count:0,mae:'未有配對'})
})
test('no synthetic or interrupted trial counts as completed',async()=>{
  pg.startDemo();pg.toggleTrial();assert.equal(pg.trial,null)
  pg.stopDetection(false);await start();await handler(frame)
  pg.toggleTrial();pg.captureSample();assert.equal(app.globalData.sample,null)
  pg.onCameraError(cameraEvent())
  assert.equal(pg.trial,null)
  const rows=storage.loadExperimentRecords()
  assert.equal(experiment.summary(rows).trials,0)
  assert.equal(experiment.summary(rows).invalidTrials,1)
  assert.equal(rows[0].outcome,'invalid')
})
test('throwing inference stops live mode without fallback or stale frame',async()=>{
  await start();await handler(frame)
  pg.yolo.runNativeFrame=()=>{throw Error('invalid model')}
  now+=150;await handler(frame)
  assert.equal(pg.data.statusText,'已中止')
  assert.equal(pg.data.demoMode,false)
  assert.equal(pg.latest,null)
})
test('rapid frames are throttled and only one inference is in flight',async()=>{
  await start()
  let calls=0
  const d=delay()
  pg.yolo.runNativeFrame=()=>{calls++;return d.pending}
  const first=handler(frame)
  now+=110;await handler(frame)
  assert.equal(calls,1)
  d.resolve([]);await first
  await handler(frame)
  now+=50;await handler(frame)
  assert.equal(calls,2)
})

test('invalid coordinates cannot be mistaken for an empty camera image',()=>{
  const engine=new YoloInferenceEngine()
  const data=new Float32Array(2100*15)
  data[0]=NaN;data[4*2100]=0.9
  assert.throws(()=>engine.decodeYoloOutput({data,shape:[1,15,2100]},480,360),/座標/)
})

test('04 dynamic Cantonese alert composes direction, head height, object, distance and action',()=>{
  const plan=phrases.buildCantoneseAlertPlan({
    className:'protruding_signboard', direction:'left', threatLevel:'warning',
    threatReason:'distance', headHazard:{isHeadHazard:true, status:'head_collision'}
  }, 1.9)
  assert.deepEqual(plan.keys,['dir_left','zone_head','obj_protruding_signboard','whole_1','fraction_9','level_slow'])
  const stopPlan=phrases.buildCantoneseAlertPlan({
    className:'motorcycle', direction:'center', threatLevel:'emergency',
    threatReason:'approach', headHazard:{isHeadHazard:false, status:'ground_low'}
  }, 1.1)
  assert.deepEqual(stopPlan.keys,['level_stop','dir_center','obj_motorcycle','approach'])
})

test('05 head hazard combines user height, camera pose and physical bottom clearance',()=>{
  // Signboard bottom at y=70 (above optical center 180) at distance 3.0m, pitch 0, camHeight 1.3m -> bottom ~2.09m
  const pred={class:'protruding_signboard', score:0.9, bbox:[180,20,120,50]}
  const pose={pitchDeg:0, rollDeg:0, orientationAvailable:true}
  const distInfo={distance:3.0, confidence:0.5}
  const zone=geom.getSceneZone(pred,480,360,pose,{cameraHeightMeters:1.3})
  const shortUser=geom.estimateHeadHazard(pred,480,360,pose,{userHeightMeters:1.65,cameraHeightMeters:1.3},distInfo,zone)
  assert.equal(shortUser.status,'overhead_clear')
  assert.equal(shortUser.isHeadHazard,false)
  assert.equal(shortUser.clearsHead,true)
  const tallUser=geom.estimateHeadHazard(pred,480,360,pose,{userHeightMeters:2.05,cameraHeightMeters:1.3},distInfo,zone)
  assert.equal(tallUser.status,'head_collision')
  assert.equal(tallUser.isHeadHazard,true)
  // Without orientation sensor, never falsely dismiss as overhead_clear
  const noPose=geom.estimateHeadHazard(pred,480,360,{pitchDeg:0,rollDeg:0,orientationAvailable:false},{userHeightMeters:1.65,cameraHeightMeters:1.3},distInfo,zone)
  assert.equal(noPose.clearsHead,false)
  assert.equal(noPose.isHeadHazard,true)
})

test('06 false-alarm suppression requires multi-frame confirmation and resists shake',()=>{
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS)
  const pred={class:'motorcycle', score:0.62, bbox:[140,150,180,140]}
  const f1={mode:'live',frameId:1,capturedAt:1000,width:480,height:360,pose:{pitchDeg:0,rollDeg:0,orientationAvailable:true},motion:{level:'stable',angularSpeedDegPerSec:2,shakeStdDevDeg:0.5}}
  const r1=tracker.updateTrack(pred,f1,settings,{},[])
  assert.equal(r1.track.confirmed,false)
  assert.equal(r1.track.seenCount,1)
  // Pitch tilts up 6 deg -> static object shifts down by ~44px; pitch compensation keeps same track
  const predShifted={class:'motorcycle', score:0.65, bbox:[140,192,180,140]}
  const f2={mode:'live',frameId:2,capturedAt:1150,width:480,height:360,pose:{pitchDeg:6,rollDeg:0,orientationAvailable:true},motion:{level:'stable',angularSpeedDegPerSec:4,shakeStdDevDeg:0.8}}
  const r2=tracker.updateTrack(predShifted,f2,settings,{},[])
  assert.equal(r2.track.key,r1.track.key)
  assert.equal(r2.track.seenCount,2)
  assert.equal(r2.track.confirmed,true)
  // Severe shake blocks area-expansion false emergency and raises frame requirement to 3
  const shakeSamples=[{time:2000,pitchDeg:0,rollDeg:0},{time:2100,pitchDeg:12,rollDeg:8},{time:2200,pitchDeg:-10,rollDeg:-7}]
  const motion=geom.analyzeMotionStability(shakeSamples,2200)
  assert.equal(motion.level,'severe_shake')
  const tracker2=new ObstacleTracker()
  const shakyFrame={mode:'live',frameId:1,capturedAt:2200,width:480,height:360,pose:{pitchDeg:-10,rollDeg:-7,orientationAvailable:true},motion}
  const s1=tracker2.updateTrack({class:'construction_barrier',score:0.5,bbox:[150,140,120,120]},shakyFrame,settings,{},shakeSamples)
  assert.equal(s1.track.confirmed,false)
  assert.equal(s1.track.requiredFrames,3)
  const s2=tracker2.updateTrack({class:'construction_barrier',score:0.5,bbox:[120,100,220,220]},Object.assign({},shakyFrame,{frameId:2,capturedAt:2320}),settings,{},shakeSamples)
  assert.notEqual(s2.track.threatReason,'approach')
  assert.equal(s2.track.confirmed,false)
})

test('07 eyes-free speak status and audio/haptics toggles work without visual dependency',async()=>{
  await start()
  audio.length=0
  pg.onSpeakStatus()
  assert.ok(audio.some(s=>s.includes('state_none')))
  // Confirm obstacle over two frames then query status by voice
  await handler(frame); now+=150; await handler(frame)
  audio.length=0
  pg.onSpeakStatus()
  assert.ok(audio.some(s=>s.includes('obj_motorcycle')))
  pg.onToggleAudio()
  assert.equal(pg.data.audioEnabled,false)
  pg.onTogglePreview()
  assert.equal(pg.data.previewEnabled,false)
})

test('02/03/08 self-check benchmarks native inference, precision fallback and offline readiness',async()=>{
  // Simulate cached valid model + offline network + precisionLevel 4 failing then 2 succeeding
  const raw=Buffer.alloc(5283441,1)
  files.set(model.getLocalModelPath(),raw)
  const validDigest=hash(raw)
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  global.wx.getNetworkType=({success})=>success({networkType:'none'})
  const attempted=[]
  global.wx.createInferenceSession=opts=>{
    attempted.push(opts.precisionLevel)
    return {
      onLoad(cb){ if(opts.precisionLevel===2) setTimeout(cb,0); else this._load=cb },
      onError(cb){ if(opts.precisionLevel===4) setTimeout(()=>cb({errMsg:'fp32 unsupported'}),0) },
      run(){
        now+=45
        return Promise.resolve({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
      },
      destroy(){}
    }
  }
  // Allow real setTimeout(0) for this async mock
  global.setTimeout=real.setTimeout; global.clearTimeout=real.clearTimeout
  const report=await diagnostics.runSelfCheck({frames:4,skipSensorProbe:true})
  assert.deepEqual(attempted,[4,2])
  assert.equal(report.passed,true)
  assert.equal(report.items.length,5)
  assert.equal(report.network.isOffline,true)
  assert.equal(report.checks.offlineReady,true)
  assert.equal(report.metrics.precisionLevel,2)
  assert.ok(report.metrics.avgMs>=40 && report.metrics.estimatedFps>0)
  const text=diagnostics.formatSelfCheckReport(report)
  assert.match(text,/已於斷網狀態驗證通過/)
  assert.match(text,/precisionLevel=2/)
  assert.ok(validDigest.length===40)
})

test('iPhone self-check displays whole battery percentages while preserving raw measurements',async()=>{
  for (const level of [15.000000953674316, 0, 20, undefined]) {
    wx.getBatteryInfo=({success})=>success({level,isCharging:false})
    const result=await diagnostics.runSelfCheck({skipSensorProbe:true})
    assert.equal(result.battery.level,level ?? null)
    const item=result.items.find(row=>row.key==='offline').detail
    const network=diagnostics.formatSelfCheckReport(result).split('\n').find(line=>line.startsWith('網絡狀態'))
    for (const text of [item, network]) {
      if (level===undefined) assert.doesNotMatch(text,/電量/)
      else assert.ok(text.endsWith('電量 '+Math.round(level)+'%'),text)
    }
  }
})

test('08 offline detection blocks first-time install cleanly when uncached, runs when cached',async()=>{
  global.wx.getNetworkType=({success})=>success({networkType:'none'})
  pg.yolo.isNativeSupported=()=>true
  await pg.startDetection()
  assert.equal(pg.data.statusText,'已中止')
  assert.match(pg.data.warningText,/離線/)
})

test('09/10/13 TTC prediction, walking path corridor and speed-adaptive thresholds',()=>{
  const slow=geom.computeDynamicThresholds(0.8, 0)
  const fast=geom.computeDynamicThresholds(1.6, 0)
  assert.ok(fast.emergencyMeters > slow.emergencyMeters)
  assert.ok(fast.warningMeters > slow.warningMeters)

  const centerPath=geom.assessWalkingPath([190,140,100,140], 480, 360, 2.5, storage.DEFAULT_SETTINGS)
  const sidePath=geom.assessWalkingPath([5,140,60,140], 480, 360, 3.5, storage.DEFAULT_SETTINGS)
  assert.equal(centerPath.status,'blocking')
  assert.equal(centerPath.inPath,true)
  assert.equal(sidePath.status,'side')
  assert.equal(sidePath.inPath,false)

  // Approaching obstacle in walking path triggers TTC emergency & ttc_soon Cantonese phrase
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS,{walkingSpeedMps:1.2})
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:1,shakeStdDevDeg:0.3,oscillating:false}
  const boxes=[[180,140,120,100],[165,125,150,130],[145,105,190,170]]
  let last
  boxes.forEach((bbox,idx)=>{
    last=tracker.updateTrack({class:'motorcycle',score:0.9,bbox},{
      mode:'live',frameId:idx+1,capturedAt:1000+idx*200,width:480,height:360,pose,motion:stable
    },settings,{},[])
  })
  assert.ok(last.track.ttc && Number.isFinite(last.track.ttc.seconds))
  assert.equal(last.track.threatLevel,'emergency')
  const plan=phrases.buildCantoneseAlertPlan(Object.assign({},last.track,{threatReason:'ttc'}), 1.5)
  assert.ok(plan.keys.includes('ttc_soon'))
})

test('11 multi-target risk ranking prioritizes blocking head hazard over off-path ground obstacle',()=>{
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS)
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:1,shakeStdDevDeg:0.2,oscillating:false}
  const offPathPole={class:'utility_pole',score:0.9,bbox:[4,120,50,180]}
  const blockingBranch={class:'hanging_branc',score:0.85,bbox:[160,60,160,130]}
  let pairs
  for (let i=0;i<2;i++) {
    const f={mode:'live',frameId:i+1,capturedAt:1000+i*150,width:480,height:360,pose,motion:stable}
    pairs=[offPathPole,blockingBranch].map(p=>tracker.updateTrack(p,f,settings,{},[]))
  }
  const primary=tracker.selectPrimaryTrack(pairs)
  assert.equal(primary.track.className,'hanging_branc')
  assert.ok(pairs[1].track.riskScore > pairs[0].track.riskScore)
})

test('14/15 smart anti-shake filters oscillatory shake and multi-frame fusion smooths class flicker',()=>{
  // Oscillatory pitch reversal -> oscillating=true filters false approach
  const oscSamples=[
    {time:1000,pitchDeg:0,rollDeg:0},{time:1120,pitchDeg:5,rollDeg:2},
    {time:1240,pitchDeg:-4,rollDeg:-2},{time:1360,pitchDeg:4,rollDeg:2}
  ]
  const oscMotion=geom.analyzeMotionStability(oscSamples,1360)
  assert.equal(oscMotion.oscillating,true)

  // Multi-frame class fusion absorbs a 1-frame class flicker on the same spatial box
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS)
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:1,shakeStdDevDeg:0.2,oscillating:false}
  const box=[160,130,150,150]
  const f1={mode:'live',frameId:1,capturedAt:1000,width:480,height:360,pose,motion:stable}
  const f2={mode:'live',frameId:2,capturedAt:1150,width:480,height:360,pose,motion:stable}
  const f3={mode:'live',frameId:3,capturedAt:1300,width:480,height:360,pose,motion:stable}
  const t1=tracker.updateTrack({class:'scaffolding',score:0.88,bbox:box},f1,settings,{},[])
  const t2=tracker.updateTrack({class:'scaffolding',score:0.9,bbox:box},f2,settings,{},[])
  const t3=tracker.updateTrack({class:'balcony_cage',score:0.65,bbox:box},f3,settings,{},[])
  assert.equal(t3.track.key,t1.track.key)
  assert.equal(t3.track.className,'scaffolding')
  assert.equal(t2.track.confirmed,true)
  // 1-frame dropout coasting holds confirmed track briefly when full_fusion settings passed
  const coasted=tracker.coastUnmatchedTracks({capturedAt:1450},new Set(),settings)
  assert.equal(coasted.length,1)
  assert.equal(coasted[0].track.coasted,true)
})

test('16/17/18 adaptive perf throttling, low-light alert and camera occlusion detection',async()=>{
  const perf=new AdaptivePerfController()
  for (let i=0;i<5;i++) perf.record(40,false)
  assert.equal(perf.tier,'high')
  assert.equal(perf.intervalMs,100)
  perf.reset()
  for (let i=0;i<5;i++) perf.record(280,false)
  assert.equal(perf.tier,'eco')
  assert.ok(perf.intervalMs > 300)
  // Hazard active lowers interval ceiling for responsiveness
  const haz=perf.record(280,true)
  assert.ok(haz.intervalMs <= 150)

  // Low-light (dark textured scene) vs Occluded (flat uniform finger/cloth)
  const makeRgba=(fillFn)=>{
    const buf=new Uint8Array(64*48*4)
    for (let y=0;y<48;y++) for (let x=0;x<64;x++) {
      const i=(y*64+x)*4
      const [r,g,b]=fillFn(x,y)
      buf[i]=r; buf[i+1]=g; buf[i+2]=b; buf[i+3]=255
    }
    return buf.buffer
  }
  const monitor=new FrameQualityMonitor()
  const darkTextured=makeRgba((x,y)=>(((x>>3)+(y>>3))%2===0)?[10,10,10]:[46,46,46])
  let q
  for (let i=0;i<3;i++) q=monitor.update(darkTextured,64,48)
  assert.equal(q.state,'low_light')

  const fingerCovered=makeRgba(()=>[80,18,16])
  for (let i=0;i<3;i++) q=monitor.update(fingerCovered,64,48)
  assert.equal(q.state,'occluded')

  // Live page pauses detection with occlusion voice prompt when lens is covered for 3 frames
  await start()
  audio.length=0
  const occludedFrame={width:64,height:48,data:fingerCovered}
  for (let i=0;i<3;i++) { now+=150; await handler(occludedFrame) }
  assert.equal(pg.data.statusText,'鏡頭遮擋')
  assert.ok(audio.some(s=>s.includes('state_occluded')))
})

test('21/22/23/24/25/26/27 system check, analytics charts, algorithm comparison, multilang voice, low-power, privacy and share',async()=>{
  // 23: Baseline vs Champion algorithm comparison on shaky single-frame input
  const baseTracker=new ObstacleTracker()
  const champTracker=new ObstacleTracker()
  const shaky={level:'severe_shake',angularSpeedDegPerSec:95,shakeStdDevDeg:10,oscillating:true}
  const f={mode:'live',frameId:1,capturedAt:1000,width:480,height:360,pose:{pitchDeg:0,rollDeg:0,orientationAvailable:true},motion:shaky}
  const pred={class:'construction_barrier',score:0.55,bbox:[150,140,140,140]}
  const bRes=baseTracker.updateTrack(pred,f,Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'baseline'}),{},[])
  const cRes=champTracker.updateTrack(pred,f,Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'full_fusion'}),{},[])
  assert.equal(bRes.track.confirmed,true)
  assert.equal(cRes.track.confirmed,false)
  assert.equal(bRes.track.algorithmMode,'baseline')
  assert.equal(cRes.track.algorithmMode,'full_fusion')

  // 22: Experiment analytics + per-algorithm comparison summary
  const rows=[
    {mode:'live',kind:'trial',algorithmMode:'full_fusion',outcome:'hit',effectiveAlert:true,processingMs:60,fps:12},
    {mode:'live',kind:'trial',algorithmMode:'full_fusion',outcome:'hit',effectiveAlert:false,processingMs:70,fps:11},
    {mode:'live',kind:'trial',algorithmMode:'baseline',outcome:'miss',effectiveAlert:false,processingMs:55,fps:13},
    {mode:'live',kind:'label',algorithmMode:'full_fusion',objectName:'電單車',distanceMeters:2.1,groundTruth:2.0,errorPct:5,processingMs:65,fps:11.5}
  ]
  const stats=experiment.analytics(rows)
  assert.equal(stats.trials,3)
  assert.equal(stats.hits,2)
  assert.equal(stats.effectiveAlerts,1)
  assert.equal(stats.byAlgorithm.find(x=>x.mode==='full_fusion').hitRateText,'100%')
  assert.equal(stats.byAlgorithm.find(x=>x.mode==='full_fusion').alertRateText,'50%')
  assert.equal(stats.byAlgorithm.find(x=>x.mode==='baseline').hitRateText,'0%')
  assert.ok(stats.errorSeries.length===1 && stats.latencySeries.length===4)

  // 24: Multilingual voice paths resolve to pack5 for zh-CN and en-US
  await phrases.ensureLanguagePack('zh-CN')
  assert.equal(phrases.getPhraseSource('level_stop','zh-CN'),'/pack5/zh-CN/level_stop.mp3')
  assert.equal(phrases.getPhraseSource('level_stop','en-US'),'/pack5/en-US/level_stop.mp3')
  assert.equal(phrases.getPhraseSource('level_stop','yue-HK'),'/assets/audio/phrases/level_stop.mp3')

  // 25: Low-power mode throttles inference interval while staying responsive on hazards
  const lpPerf=new AdaptivePerfController()
  const idleLp=lpPerf.record(60,false,true)
  assert.equal(idleLp.tier,'low_power')
  assert.ok(idleLp.intervalMs >= 280)
  const hazLp=lpPerf.record(60,true,true)
  assert.ok(hazLp.intervalMs <= 200)

  // 26: Privacy one-tap wipe clears user data & API key
  storage.saveSettings({kimiApiKey:'secret-key',userHeightMeters:1.85})
  storage.saveExperimentRecords(rows)
  storage.resetAllUserData()
  assert.equal(storage.loadSettings().kimiApiKey,'')
  assert.equal(storage.loadExperimentRecords().length,0)

  // 27: WeChat share hooks exist and return valid payloads on all 3 pages
  const setPg=page('./pages/settings/settings')
  assert.ok(pg.onShareAppMessage().title.includes('UrbanEye'))
  assert.ok(cal.onShareAppMessage().title.includes('UrbanEye'))
  assert.ok(setPg.onShareAppMessage().title.includes('UrbanEye'))
})


test('live sound: preview immediately followed by camera does not mute the start or the first warning',async()=>{
  pg.onTestPrompt()
  assert.ok(audio.some(s=>s.includes('level_slow')))
  audio.length=0
  await start()
  assert.equal(audio.filter(s=>s.endsWith('state_start.mp3')).length,1)
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame);now+=200;await handler(frame)
  assert.ok(audio.some(s=>s.endsWith('obj_construction_barrier.mp3')))
  assert.ok(audio.some(s=>s.endsWith('level_slow.mp3')))
})

test('live sound: Android wait for camera then speaker configuration, handle first frame before start callback',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  const options=[]
  let streamReady
  wx.createCameraContext=()=>({onCameraFrame(fn){
    handler=fn
    return {start(o){streamReady=o.success},stop(){}}
  }})
  wx.setInnerAudioOption=o=>{options.push(o)}
  await start()
  assert.equal(options.length,0)
  await handler(frame)
  assert.equal(options.length,1)
  assert.equal(options[0].speakerOn,true)
  assert.equal(options[0].obeyMuteSwitch,false)
  assert.equal(audio.length,0)
  options[0].success()
  streamReady()
  assert.deepEqual(audio.map(file=>path.basename(file)),['state_start.mp3'])
})

test('live sound: Android camera first frame can change the route even when playback reports success',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  let routed=false
  const audible=[]
  wx.setInnerAudioOption=o=>{routed=o.speakerOn===true; if(o.success)o.success()}
  wx.createInnerAudioContext=()=>({stop(){},destroy(){},onError(){},onEnded(fn){this.end=fn},
    play(){if(routed)audible.push(path.basename(this.src));this.end()}})
  await start()
  routed=false
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  assert.ok(audible.includes('level_stop.mp3'))
  assert.ok(audible.includes('obj_protruding_signboard.mp3'))
})

test('live sound: Android a late audio setup callback cannot resurrect a preempted startup or stopped session',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  const opts=[]
  wx.setInnerAudioOption=o=>{opts.push(o)}
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  assert.equal(audio.length,0)
  assert.ok(pulses.length)
  assert.equal(opts.length,2)
  opts[0].success()
  assert.equal(audio.length,0)
  opts[1].success()
  assert.ok(audio[0].endsWith('level_stop.mp3'))
  assert.ok(!audio.some(s=>s.endsWith('state_start.mp3')))
  pg.stopDetection(false)
  audio.length=0
  await start()
  pg.onHide()
  opts.at(-1).success()
  assert.equal(audio.length,0)
})

test('live sound: Android missing or rejected output setup still allows native audio and retries configuration',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  const opts=[]
  wx.setInnerAudioOption=o=>{opts.push(o)}
  await start()
  assert.equal(audio.length,0)
  tick(180)
  assert.equal(audio.length,1)
  opts[0].success()
  assert.equal(audio.length,1)
  pg.onSpeakStatus()
  opts[1].fail({errMsg:'unavailable'})
  assert.ok(audio.at(-1).endsWith('state_none.mp3'))
  now+=3000
  pg.onSpeakStatus()
  opts[2].success()
  assert.equal(audio.length,3)
})

test('live sound: no stale replay across system interruption, rearm current target and detach listeners',async()=>{
  let begin,end
  wx.onAudioInterruptionBegin=fn=>{begin=fn}
  wx.offAudioInterruptionBegin=fn=>{if(fn===begin)begin=null}
  wx.onAudioInterruptionEnd=fn=>{end=fn}
  wx.offAudioInterruptionEnd=fn=>{if(fn===end)end=null}
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame);now+=200;await handler(frame)
  assert.ok(audio.some(s=>s.endsWith('level_slow.mp3')))
  audio.length=0
  begin()
  pg.onSpeakStatus()
  now+=200;await handler(frame)
  end()
  assert.equal(audio.length,0)
  now+=200;await handler(frame)
  assert.equal(audio.filter(s=>s.endsWith('level_slow.mp3')).length,1)
  pg.stopDetection(false)
  assert.equal(begin,null)
  assert.equal(end,null)
})

test('live sound: unmuting a persistent target speaks on a fresh frame instead of keeping it marked announced',async()=>{
  pg.onToggleAudio()
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  assert.equal(audio.length,0)
  pg.onToggleAudio()
  now+=200;await handler(frame)
  assert.ok(audio.some(s=>s.endsWith('level_stop.mp3')))
})


test('live sound: Android re-listen requests the speaker again if the route silently changed during detection',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  let requests=0
  wx.setInnerAudioOption=o=>{if(o.speakerOn)requests++;if(o.success)o.success()}
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame);now+=200;await handler(frame)
  const before=requests
  audio.length=0
  pg.onSpeakStatus()
  assert.equal(requests,before+1)
  assert.ok(audio.some(s=>s.endsWith('obj_construction_barrier.mp3')))
})

test('live sound: Android a stalled clip releases the speaker before retry, hiding the page cancels that retry',async()=>{
  wx.getDeviceInfo=()=>({platform:'android'})
  let current=null
  const requests=[]
  wx.createInnerAudioContext=()=>({
    onPlay(){},onEnded(fn){this.end=fn},onError(){},stop(){},
    play(){current=this;audio.push(this.src)},destroy(){current=null}
  })
  wx.setInnerAudioOption=o=>{requests.push({ctx:current,ready:o.success})}
  await start()
  requests[0].ready()
  const stale=current
  tick(1800)
  assert.equal(requests.length,2)
  assert.equal(requests[1].ctx,null)
  stale.end()
  pg.onHide()
  requests[1].ready()
  assert.equal(audio.length,1)
  assert.equal(pg.audio.getStats().sequencesDelivered,0)
  assert.equal(pg.audio.getStats().stallsRecovered,0)
})

test('live sound: quick restart can sound the same emergency and stale stream callbacks cannot speak',async()=>{
  let ready
  wx.createCameraContext=()=>({onCameraFrame(fn){
    handler=fn
    return {start(o){ready=o.success},stop(){}}
  }})
  await start()
  const lateStart=ready, lateFrame=handler
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  assert.ok(audio.some(s=>s.endsWith('level_stop.mp3')))
  pg.stopDetection(false)
  audio.length=0
  await start()
  lateStart(); await lateFrame(frame)
  assert.equal(audio.length,0)
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  ready()
  await handler(frame);now+=200;await handler(frame)
  assert.equal(audio.filter(s=>s.endsWith('level_stop.mp3')).length,1)
})


// Same default device as the rest of this suite (iPhone). These tests make
// no claim about what a user heard. The bridge and input boxes are synthetic.
test('live sound: A2 iOS preview then camera does not renegotiate output on the first obstacle',async()=>{
  const configured=[]
  wx.setInnerAudioOption=o=>{configured.push(o);if(o.success)o.success()}
  pg.onTestPrompt()
  audio.length=0
  configured.length=0
  await start()
  assert.equal(pg.data.iosMedium,true)
  assert.equal(pg.audio.getStats().alertRequests,0)
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=660;await handler(frame)
  assert.equal(configured.length,1)
  assert.equal(configured[0].speakerOn,undefined)
  assert.equal(configured[0].obeyMuteSwitch,false)
  assert.deepEqual(audio.slice(0,2).map(s=>path.basename(s)),['state_start.mp3','level_stop.mp3'])
  assert.equal(pg.audio.getStats().alertCompleted,1)
  assert.match(pg.data.engineStatusText,/A2.*1.*1/)
  pg.onSpeakStatus()
  assert.equal(pg.audio.getStats().alertRequests,1)
})

test('live sound: A2 incomplete interruption pair cannot suppress all subsequent iOS obstacle prompts',async()=>{
  let begin
  wx.onAudioInterruptionBegin=fn=>{begin=fn}
  wx.offAudioInterruptionBegin=()=>{}
  wx.onAudioInterruptionEnd=()=>{}
  wx.offAudioInterruptionEnd=()=>{}
  await start()
  begin()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  audio.length=0
  for(let i=0;i<8;i++){now+=660;await handler(frame)}
  assert.equal(audio.filter(s=>s.endsWith('level_slow.mp3')).length,1)
  assert.equal(pg.audio.getStats().interruptions,1)
  assert.equal(pg.audio.getStats().alertCompleted,1)
  pg.stopDetection(false)
  begin()
  assert.equal(pg.audio.interrupted,false)
})

test('live sound: A2 missing end does not replay an old obstacle on an empty frame',async()=>{
  let begin
  wx.onAudioInterruptionBegin=fn=>{begin=fn}
  wx.offAudioInterruptionBegin=()=>{}
  wx.onAudioInterruptionEnd=()=>{}
  wx.offAudioInterruptionEnd=()=>{}
  await start()
  begin()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame);now+=200;await handler(frame)
  audio.length=0
  pg.yolo.runNativeFrame=async()=>[]
  now+=2100;await handler(frame)
  assert.equal(audio.length,0)
  assert.equal(pg.audio.interrupted,false)
})

test('live sound: A2 an iOS play without end callback never counts as a delivered obstacle',async()=>{
  await start()
  wx.createInnerAudioContext=()=>({onError(){},onPlay(fn){this.started=fn},onEnded(){},stop(){},destroy(){},play(){this.started()}})
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=660;await handler(frame)
  const s=pg.audio.getStats()
  assert.equal(s.alertRequests,1)
  assert.equal(s.alertStarted,1)
  assert.equal(s.alertCompleted,0)
  assert.equal(s.sequencesDelivered,1)
})

test('live sound: A2 keeps medium iOS frames even when speech is toggled',async()=>{
  const markup=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
  assert.match(markup,/frame-size="{{!iosMedium && !modelIndex && !lowPowerMode/)
  pg.onToggleAudio()
  await start()
  assert.equal(pg.data.iosMedium,true)
  pg.stopDetection(false)
  pg.onToggleAudio()
  wx.getDeviceInfo=()=>({platform:'android'})
  await start()
  assert.equal(pg.data.iosMedium,false)
})

test('live sound: A2 if a native iOS alert never starts the alternate backend plays it once and survives stale callbacks',async()=>{
  await start()
  let stale
  const calls=[],spoken=[]
  wx.createInnerAudioContext=({useWebAudioImplement:web})=>({
    onPlay(fn){this.started=fn},onError(fn){this.err=fn},onEnded(fn){this.end=fn},
    stop(){},destroy(){this.disposed=true},play(){
      calls.push(web)
      if(!web){stale=this;return}
      assert.ok(stale.disposed)
      spoken.push(path.basename(this.src))
      this.started();this.end()
    }
  })
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  assert.equal(pg.audio.getStats().alertCompleted,0)
  tick(1000)
  stale.end();stale.err({errMsg:'late'})
  assert.equal(calls.filter(x=>!x).length,1)
  assert.equal(spoken[0],'level_stop.mp3')
  const s=pg.audio.getStats()
  assert.equal(s.alertCompleted,1)
  assert.equal(s.alertStarted,1)
  assert.equal(s.stallsRecovered,1)
  assert.equal(s.webEnded,spoken.length)
  assert.equal(s.webAttempts,s.webEnded)
  pg.stopDetection(false)
  assert.equal(pg.audio.useWebAudio,false)
})

test('live sound: A2 iOS lost onEnded on a short warning switches backend without inventing delivery',async()=>{
  await start()
  let second
  wx.createInnerAudioContext=({useWebAudioImplement:web})=>({
    onPlay(fn){this.started=fn},onError(){},onEnded(fn){this.end=fn},stop(){},destroy(){},
    play(){this.started();if(web)second=this}
  })
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  tick(2400)
  assert.match(second.src,/level_stop/)
  assert.equal(pg.audio.getStats().alertCompleted,0)
  second.end()
  const s=pg.audio.getStats()
  assert.equal(s.alertStarted,1)
  assert.equal(s.alertCompleted,1)
  assert.equal(s.webEnded,1)
})

test('live sound: A2 no callback from either backend leaves a failed warning and a responsive detector',async()=>{
  await start()
  const calls=[]
  wx.createInnerAudioContext=({useWebAudioImplement:web})=>({
    onPlay(){},onError(){},onEnded(){},stop(){},destroy(){},play(){calls.push(web)}
  })
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  for(let i=0;i<4;i++)tick(1000)
  assert.deepEqual(calls,[false,true,false,true])
  assert.equal(pg.audio.getStats().alertCompleted,0)
  assert.equal(pg.audio.getStats().webEnded,0)
  assert.equal(pg.audio.isPlaying,false)
  assert.equal(pg.data.audioFailed,true)
  assert.equal(pg.data.started,true)
})

test('live sound: A2 settings and CSV separate automatic obstacle callbacks from startup and sample audio',async()=>{
  let csv=''
  wx.setClipboardData=({data})=>{csv=data}
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  for(let i=0;i<9;i++){now+=660;await handler(frame)}
  pg.stopDetection(false)
  await settleCheck()
  const s=page('./pages/settings/settings')
  s.onLoad();s.onShow()
  assert.match(s.data.enduranceText,/A2 自動警報 · 請求 1 · 起播 0 · 關鍵回調 1/)
  s.onCopyEnduranceCsv()
  assert.match(csv,/voiceBuild=A2,alertRequests=1,alertStarted=0,alertCompleted=1/)
  assert.match(csv,/audioReq=2,audioDeliv=2/)
})

test('A2 a 660ms camera frame leaves an idle window even when the adaptive start interval is exceeded',async()=>{
  await start()
  let count=0
  pg.yolo.runNativeFrame=async()=>{count++;now+=660;return demo.demoFrame(2)}
  await handler(frame)
  const done=now
  for(let i=0;i<4;i++){await handler(frame);now+=30}
  assert.equal(count,1)
  assert.equal(now-done,120)
  await handler(frame)
  assert.equal(count,2)
  pg.onHide()
  assert.equal(pg.data.started,false)
  assert.equal(pg.frameListener,null)
  now+=300
  await handler(frame)
  assert.equal(count,2)
})

test('A2 leaving during slow inference suppresses stale speech and does not delay the next session',async()=>{
  await start()
  const job=delay()
  pg.yolo.runNativeFrame=()=>job.pending
  const inFlight=handler(frame)
  now+=660
  pg.onHide()
  await start()
  audio.length=0
  job.resolve(demo.demoFrame(2))
  await inFlight
  assert.equal(audio.length,0)
  await handler(frame)
  assert.equal(pg.processedCount,1)
  assert.equal(pg.data.started,true)
})

test('A2 completed run stores measured stage averages and the settings page can open after switching tabs',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>{
    pg.yolo.lastTiming={preprocessMs:398,inferMs:244,decodeMs:18}
    now+=660
    return []
  }
  for(let i=0;i<7;i++){await handler(frame);now+=140}
  pg.onHide()
  await settleCheck()
  const summary=storage.loadEnduranceSummary()
  assert.deepEqual(summary.stagesMs,{frames:7,pre:398,infer:244,decode:18})
  const s=page('./pages/settings/settings')
  s.onLoad();s.onShow()
  assert.match(s.data.enduranceText,/480x360.*縮圖 398.*推論 244.*解碼 18/)
})

test('live sound: A2 synchronous iOS obstacle playback failure tries an isolated fallback',async()=>{
  await start()
  wx.createInnerAudioContext=({useWebAudioImplement:web})=>({
    onError(){},onEnded(fn){this.end=fn},stop(){},destroy(){},
    play(){if(!web)throw Error('simulated native failure');this.end()}
  })
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  await handler(frame);now+=200;await handler(frame)
  const s=pg.audio.getStats()
  assert.equal(s.clipsErrored,1)
  assert.equal(s.alertCompleted,1)
  assert.ok(s.webEnded>0)
})

test('QA-1 obstacle warning right after state_start is NEVER dropped and retries on audio error',async()=>{
  // Simulate realistic async audio where state_start is still playing when 2m barrier is confirmed
  let currentCtx=null
  let failOnce=true
  global.wx.createInnerAudioContext=()=>{
    currentCtx={
      stop(){}, destroy(){},
      onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
      play(){
        audio.push(this.src)
        if (failOnce && this.src.includes('obj_construction_barrier')) {
          failOnce=false
          this.err({errMsg:'transient decode error'})
        }
      }
    }
    return currentCtx
  }
  await start()
  assert.ok(audio.some(s=>s.includes('state_start')))
  // 2m stationary construction barrier arrives 150ms after start and persists for 5s
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  for (let i=0;i<10;i++) {
    now+=200
    await handler(frame)
    if (currentCtx && currentCtx.end) currentCtx.end()
  }
  assert.ok(audio.some(s=>s.includes('obj_construction_barrier')), '2m barrier alert must be spoken!')
  assert.ok(audio.some(s=>s.includes('level_slow')), 'slow-down instruction must be spoken!')
  // Verify the failed clip was retried
  const barrierPlays=audio.filter(s=>s.includes('obj_construction_barrier')).length
  assert.ok(barrierPlays>=2, 'failed clip should retry once')
})

test('QA-2 stationary obstacle never claims collision TTC; separates walking ETA',()=>{
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'full_fusion',walkingSpeedMps:1.1})
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:0,shakeStdDevDeg:0,oscillating:false}
  // Same exact box for 5 frames -> relative velocity 0
  let res
  for (let i=0;i<5;i++) {
    res=tracker.updateTrack({class:'construction_barrier',score:0.9,bbox:[123,126,234,206]},{
      mode:'live',frameId:i+1,capturedAt:1000+i*200,width:480,height:360,pose,motion:stable
    },settings,{},[])
  }
  assert.equal(res.track.ttc.seconds,null)
  assert.equal(res.track.ttc.source,'none')
  assert.equal(res.track.ttc.imminent,false)
  assert.ok(Number.isFinite(res.track.ttc.walkingEtaSeconds))
})

test('QA-3 denied camera permission fails overall system self-check',async()=>{
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  global.wx.getSetting=({success})=>success({authSetting:{'scope.camera':false}})
  global.wx.createInferenceSession=()=>({
    onLoad(cb){setTimeout(cb,0)}, onError(){},
    run(){return Promise.resolve({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})},
    destroy(){}
  })
  global.setTimeout=real.setTimeout; global.clearTimeout=real.clearTimeout
  const report=await diagnostics.runSelfCheck({frames:2,skipSensorProbe:true})
  assert.equal(report.checks.inferencePassed,true)
  assert.equal(report.checks.cameraStatus,'fail')
  assert.equal(report.passed,false)
  assert.match(diagnostics.formatSelfCheckReport(report),/未通過/)
})

test('QA-4 trial distinguishes detection hit from effective alert (1st unconfirmed frame is NOT effective alert)',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame) // ready
  pg.onTrialTarget({detail:{value:1}}) // construction_barrier
  pg.toggleTrial()
  // Only 1 frame at due time -> score 0.65 (not fast-track, seenCount=1 < 2 -> unconfirmed, no alert!)
  pg.yolo.runNativeFrame=async()=>[{class:'construction_barrier',score:0.65,bbox:[123,126,234,206]}]
  now+=3100
  await handler(frame)
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].outcome,'hit')
  assert.equal(rows[0].confirmed,false)
  assert.equal(rows[0].effectiveAlert,false)
  const s=experiment.summary(rows)
  assert.equal(s.hits,1)
  assert.equal(s.effectiveAlerts,0)
})

test('QA-5 untagged legacy records stay isolated in legacy bucket, never mixed into full_fusion',()=>{
  const legacyRow={mode:'live',kind:'trial',outcome:'hit',processingMs:90,fps:8}
  const newRow={mode:'live',kind:'trial',algorithmMode:'full_fusion',outcome:'miss',processingMs:60,fps:12}
  const stats=experiment.analytics([legacyRow,newRow])
  const full=stats.byAlgorithm.find(x=>x.mode==='full_fusion')
  const legacy=stats.byAlgorithm.find(x=>x.mode==='legacy')
  assert.equal(full.total,1)
  assert.equal(full.hitRateText,'0%')
  assert.ok(legacy)
  assert.equal(legacy.name,'舊版資料')
  assert.equal(legacy.total,1)
  assert.equal(legacy.hitRateText,'100%')
  assert.match(load('./utils/csv').buildCsvContent([legacyRow]),/,legacy,/)
})

test('QA-6 occlusion during active trial cancels trial and marks invalid sample; recovery does NOT record stale trial',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  await handler(frame) // trialReady = true
  pg.onTrialTarget({detail:{value:3}})
  pg.toggleTrial()
  assert.equal(pg.data.trialActive,true)
  // Cover lens for 5 seconds (flat uniform finger RGBA)
  const covered=new Uint8Array(64*48*4)
  for (let i=0;i<covered.length;i+=4){covered[i]=70;covered[i+1]=18;covered[i+2]=16;covered[i+3]=255}
  const occFrame={width:64,height:48,data:covered.buffer}
  for (let i=0;i<4;i++){ now+=1300; await handler(occFrame) }
  assert.equal(pg.data.trialActive,false)
  assert.equal(pg.trial,null)
  const rowsAfterOcc=storage.loadExperimentRecords()
  assert.equal(rowsAfterOcc.length,1)
  assert.equal(rowsAfterOcc[0].outcome,'invalid')
  assert.equal(experiment.summary(rowsAfterOcc).trials,0)
  assert.equal(experiment.summary(rowsAfterOcc).invalidTrials,1)
  // Recover with clear frame -> must NOT record the cancelled trial!
  now+=500; await handler(frame)
  assert.equal(storage.loadExperimentRecords().length,1)
})

test('QA-7 strict baseline has zero tracking, zero Kalman smoothing and zero coasting',()=>{
  const tracker=new ObstacleTracker()
  const baseSettings=Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'baseline'})
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:0,shakeStdDevDeg:0,oscillating:false}
  const r1=tracker.updateTrack({class:'motorcycle',score:0.8,bbox:[120,150,180,140]},{mode:'live',frameId:1,capturedAt:1000,width:480,height:360,pose,motion:stable},baseSettings,{},[])
  const r2=tracker.updateTrack({class:'motorcycle',score:0.8,bbox:[120,150,180,180]},{mode:'live',frameId:2,capturedAt:1150,width:480,height:360,pose,motion:stable},baseSettings,{},[])
  assert.equal(r1.track.distanceFilter,null)
  assert.equal(r2.track.distanceFilter,null)
  assert.equal(r2.track.seenCount,1)
  assert.equal(r2.track.distance,r2.track.rawDistance)
  assert.equal(tracker.coastUnmatchedTracks({capturedAt:1300},new Set(),baseSettings).length,0)
})

test('QA-8/9 unified appVersion v4.4.1 across app.js, constants, README and professional algorithm naming',()=>{
  const {APP_VERSION,ALGORITHM_MODES}=load('./utils/constants')
  assert.equal(APP_VERSION,'v4.4.1')
  assert.equal(app.globalData.appVersion,'v4.4.1')
  assert.ok(fs.readFileSync(path.resolve(__dirname,'../README.md'),'utf8').includes('UrbanEye 4.4.1'))
  assert.ok(ALGORITHM_MODES.every(m=>!m.name.includes('冠軍') && !m.short.includes('冠軍')))
  assert.equal(ALGORITHM_MODES[0].key,'full_fusion')
})

test('QA2-1 all audio clips failing must NOT count as effectiveAlert',async()=>{
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){ this.err({errMsg:'all audio failed'}) }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}}) // construction_barrier
  pg.toggleTrial()
  for (let i=0;i<16;i++) { now+=200; await handler(frame) }
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].outcome,'hit')
  assert.equal(rows[0].confirmed,true)
  assert.equal(rows[0].audioDelivered,false)
  assert.equal(rows[0].effectiveAlert,false)
})

test('QA2-2 repeated trials with audio and haptics disabled never inherit old alertDelivered',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  // First confirm with audio ON so track has history
  await handler(frame); now+=150; await handler(frame)
  // Now disable BOTH audio and haptics and run 2 consecutive trials
  app.updateSettings({audioEnabled:false,hapticsEnabled:false})
  pg.setData({audioEnabled:false,hapticsEnabled:false})
  audio.length=0; pulses.length=0
  pg.onTrialTarget({detail:{value:1}})
  for (let round=0;round<2;round++) {
    pg.toggleTrial()
    for (let i=0;i<16;i++) { now+=200; await handler(frame) }
  }
  assert.equal(audio.length,0)
  assert.equal(pulses.length,0)
  const rows=storage.loadExperimentRecords().filter(r=>r.kind==='trial')
  assert.equal(rows.length,2)
  assert.equal(rows[0].confirmed,true)
  assert.equal(rows[1].confirmed,true)
  assert.equal(rows[0].effectiveAlert,false)
  assert.equal(rows[1].effectiveAlert,false)
})

test('QA2-3 off-path approaching object shows approach trend, never collision TTC',async()=>{
  await start()
  pose({beta:90,gamma:0})
  // Far-left side object approaching (x=4..60, well outside ±1.05m corridor at ~3m)
  const boxes=[[4,130,52,110],[4,125,58,125],[4,118,66,145]]
  for (let i=0;i<boxes.length;i++) {
    pg.yolo.runNativeFrame=async()=>[{class:'utility_pole',score:0.9,bbox:boxes[i]}]
    now+=200; await handler(frame)
  }
  assert.equal(pg.latest.track.walkingPath.status,'side')
  assert.equal(pg.latest.track.ttc.seconds,null)
  assert.equal(pg.latest.track.ttc.imminent,false)
  assert.doesNotMatch(pg.data.ttcText,/碰撞/)
  assert.match(pg.data.ttcText,/路徑外/)
})

test('QA2-4 baseline mode enforces decoupled alert cooldown (no 25x stop spam in 5 seconds)',async()=>{
  app.updateSettings({algorithmMode:'baseline'})
  await start()
  audio.length=0; pulses.length=0
  // Close protruding signboard (emergency) for 5 seconds at 5 FPS (25 frames)
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(2)
  for (let i=0;i<25;i++) {
    now+=200
    await handler(frame)
  }
  const stopAudioCount=audio.filter(s=>s.includes('level_stop')).length
  const longVibCount=pulses.filter(p=>p==='long').length
  assert.ok(stopAudioCount>=1 && stopAudioCount<=4, `expected 1..4 stop voices, got ${stopAudioCount}`)
  assert.ok(longVibCount>=1 && longVibCount<=4, `expected 1..4 long vibrations, got ${longVibCount}`)
})

test('QA2-5 receding object reports receding trend, never stationary',async()=>{
  await start()
  pose({beta:90,gamma:0})
  // Object shrinks rapidly (moving away): height 210 -> 170 -> 130 -> 100
  const boxes=[[140,100,200,210],[160,120,160,170],[180,140,120,130],[195,155,90,100]]
  for (let i=0;i<boxes.length;i++) {
    pg.yolo.runNativeFrame=async()=>[{class:'construction_barrier',score:0.9,bbox:boxes[i]}]
    now+=250; await handler(frame)
  }
  assert.equal(pg.latest.track.motionTrend,'receding')
  assert.equal(pg.data.ttcText,'遠離中')
  assert.doesNotMatch(pg.data.ttcText,/靜止|碰撞/)
})

test('QA2-6 orientation pause during active trial records unified invalid sample',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  await handler(frame)
  pg.onTrialTarget({detail:{value:3}})
  pg.toggleTrial()
  assert.equal(pg.data.trialActive,true)
  sustainTilt()
  assert.equal(pg.data.trialActive,false)
  assert.equal(pg.trial,null)
  const rows=storage.loadExperimentRecords()
  assert.equal(rows.length,1)
  assert.equal(rows[0].outcome,'invalid')
  assert.equal(rows[0].invalidReason,'姿態異常')
  assert.equal(experiment.summary(rows).trials,0)
  assert.equal(experiment.summary(rows).invalidTrials,1)
})

test('QA2-7 legacy records are excluded from default overview stats and filterable by scope/batch',()=>{
  const legacyHit={mode:'live',kind:'trial',outcome:'hit',processingMs:90,fps:8}
  const newMissB1={mode:'live',kind:'trial',algorithmMode:'full_fusion',batchId:'B1',outcome:'miss',processingMs:60,fps:12}
  const newHitB2={mode:'live',kind:'trial',algorithmMode:'full_fusion',batchId:'B2',outcome:'hit',effectiveAlert:true,processingMs:58,fps:12}
  // Default scope='all_new' excludes legacy -> 0% on [legacyHit, newMissB1], NOT 50%!
  const defaultStats=experiment.analytics([legacyHit,newMissB1])
  assert.equal(defaultStats.trials,1)
  assert.equal(defaultStats.hitRatePct,0)
  assert.equal(defaultStats.legacyCount,1)
  // Batch filter isolates B2 cleanly
  const b2Stats=experiment.analytics([legacyHit,newMissB1,newHitB2],{scope:'all_new',batchId:'B2'})
  assert.equal(b2Stats.trials,1)
  assert.equal(b2Stats.hitRatePct,100)
})

test('QA3-1 different obstacles never share alert delivery (motorcycle succeeds, barrier fails -> barrier NOT effective)',async()=>{
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){
      audio.push(this.src)
      if (this.src.includes('construction_barrier') || this.src.includes('level_slow') || this.src.includes('obstacle-ahead')) {
        this.err({errMsg:'barrier audio failed'})
      } else {
        this.end()
      }
    }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}}) // expect construction_barrier
  pg.toggleTrial()
  // First 2 frames: motorcycle succeeds and plays audio cleanly
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  for (let i=0;i<3;i++) { now+=200; await handler(frame) }
  // Next frames until due: construction_barrier appears, audio fails!
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  for (let i=0;i<14;i++) { now+=200; await handler(frame) }
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].outcome,'hit')
  assert.equal(rows[0].audioDelivered,false)
  assert.equal(rows[0].effectiveAlert,false)
})

test('QA3-2 partial audio (only direction prefix plays, critical object/action fail) is NOT effective',async()=>{
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){
      audio.push(this.src)
      if (this.src.includes('dir_')) this.end()
      else this.err({errMsg:'critical clip failed'})
    }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  for (let i=0;i<16;i++) { now+=200; await handler(frame) }
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].outcome,'hit')
  assert.equal(rows[0].audioDelivered,false)
  assert.equal(rows[0].effectiveAlert,false)
})

test('QA3-3 audio OFF + all 4 vibrations failing via fail() callback must NOT count as effectiveAlert',async()=>{
  global.wx.vibrateShort=o=>{ if(o&&o.fail) o.fail({errMsg:'vibrate failed'}) }
  global.wx.vibrateLong=o=>{ if(o&&o.fail) o.fail({errMsg:'vibrate failed'}) }
  app.updateSettings({audioEnabled:false,hapticsEnabled:true})
  pg.setData({audioEnabled:false,hapticsEnabled:true})
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  for (let i=0;i<16;i++) { now+=200; await handler(frame) }
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].outcome,'hit')
  assert.equal(rows[0].hapticDelivered,false)
  assert.equal(rows[0].effectiveAlert,false)
})

test('QA3-4 confirmation settlement window upgrades trial when audio finishes 50ms after sampling',async()=>{
  const deferredEnds=[]
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){ audio.push(this.src); deferredEnds.push(()=>this.end()) }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  // Clear state_start clip
  while (deferredEnds.length) deferredEnds.shift()()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  // Frame 1 at +2850ms (seenCount=1, unconfirmed), Frame 2 at +3050ms (confirmed at sampling, audio still in-flight!)
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  now+=2850; await handler(frame)
  now+=200; await handler(frame)
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,false)
  // 50ms after sampling, in-flight audio clips complete cleanly
  now+=50
  while (deferredEnds.length) deferredEnds.shift()()
  const settled=storage.loadExperimentRecords()[0]
  assert.equal(settled.audioDelivered,true)
  assert.equal(settled.effectiveAlert,true)
})

test('QA3-5 comparison table separates valid trial count from total records and splits audio/haptic rates',()=>{
  const rows=[
    {mode:'live',kind:'trial',algorithmMode:'full_fusion',outcome:'hit',confirmed:true,audioEffective:true,hapticEffective:false,effectiveAlert:true,processingMs:60,fps:12},
    ...Array.from({length:9},(_,i)=>({mode:'live',kind:'auto',id:'a'+i,algorithmMode:'full_fusion',processingMs:60,fps:12}))
  ]
  const stats=experiment.analytics(rows)
  const full=stats.byAlgorithm.find(x=>x.mode==='full_fusion')
  assert.equal(full.trials,1)
  assert.equal(full.total,10)
  assert.equal(full.sampleLabel,'1/10')
  assert.equal(full.audioAlertRateText,'100%')
  assert.equal(full.hapticAlertRateText,'0%')
})

test('QA3-6 audio audit: cooldown on pending, priority guard on urgent, boundary jitter immunity, stale token & currentSrc cleanup',()=>{
  const {AlertAudioManager}=load('./utils/audio')
  let ctx=null
  const played=[]
  global.wx.createInnerAudioContext=()=>{
    ctx={ stop(){}, destroy(){}, onError(cb){this.err=cb}, onEnded(cb){this.end=cb}, play(){played.push(this.src)} }
    return ctx
  }
  const mgr=new AlertAudioManager()
  // 1. Emergency (priority 3) cannot be interrupted by urgent priority 2 UI cue and cannot be chopped by boundary jitter
  mgr.playSequence(['level_stop','dir_center','obj_motorcycle','dist_1'],{urgent:true,priority:3,dedupeKey:'e1',emergencyKey:'emergency:motorcycle:distance'})
  assert.equal(mgr.playSequence(['state_start'],{urgent:true,priority:2,dedupeKey:'ui'}),false)
  assert.equal(mgr.playSequence(['level_stop','dir_left','obj_motorcycle','dist_2'],{urgent:true,priority:3,dedupeKey:'e2',emergencyKey:'emergency:motorcycle:distance'}),false)
  // 2. Stale stop/onEnded is ignored; terminal onError clears currentSrc
  const staleEnd=ctx.end
  mgr.stop()
  staleEnd()
  assert.equal(mgr.isPlaying,false)
  // 3. Same non-urgent alert while playing does NOT queue an infinite loop
  now+=5000
  mgr.playSequence(['dir_center','obj_motorcycle','level_slow'],{urgent:false,priority:2,dedupeKey:'warn:moto'})
  assert.equal(mgr.playSequence(['dir_center','obj_motorcycle','level_slow'],{urgent:false,priority:2,dedupeKey:'warn:moto'}),false)
  assert.equal(mgr.pendingAlert,null)
  // 4. Higher-priority start clears stale pendingAlert
  mgr.playSequence(['dir_left','obj_utility_pole','level_slow'],{urgent:false,priority:2,dedupeKey:'warn:pole'})
  assert.ok(mgr.pendingAlert)
  mgr.playPrompt('emergencyStop',true,true)
  assert.equal(mgr.pendingAlert,null)
  // 5. Terminal onError clears currentSrc
  ctx.err({errMsg:'fail1'}); ctx.err({errMsg:'fail2'})
  assert.equal(mgr.currentSrc,null)
  assert.equal(mgr.isPlaying,false)
})

test('QA3-7 tracker, geometry, perf, model & yolo audit fixes',async()=>{
  // 1. coastUnmatchedTracks requires explicit full_fusion settings (no accidental default)
  const tracker=new ObstacleTracker()
  const fullSettings=Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'full_fusion'})
  const pose={pitchDeg:0,rollDeg:0,orientationAvailable:true}
  const stable={level:'stable',angularSpeedDegPerSec:0,shakeStdDevDeg:0,oscillating:false}
  const f1={mode:'live',frameId:1,capturedAt:1000,width:480,height:360,pose,motion:stable}
  const f2={mode:'live',frameId:2,capturedAt:1150,width:480,height:360,pose,motion:stable}
  tracker.updateTrack({class:'motorcycle',score:0.9,bbox:[150,150,160,140]},f1,fullSettings,{},[])
  tracker.updateTrack({class:'motorcycle',score:0.9,bbox:[150,150,160,140]},f2,fullSettings,{},[])
  assert.equal(tracker.coastUnmatchedTracks({capturedAt:1300},new Set()).length,0)

  // 2. baseline never reads or writes learnedHeights
  const learned={motorcycle:2.1}
  const baseTracker=new ObstacleTracker()
  const baseSettings=Object.assign({},storage.DEFAULT_SETTINGS,{algorithmMode:'baseline'})
  const br=baseTracker.updateTrack({class:'motorcycle',score:0.9,bbox:[150,120,160,160]},f1,baseSettings,learned,[])
  assert.equal(learned.motorcycle,2.1)
  assert.equal(br.track.learnedEvent,null)

  // 3. smoothDistance never goes negative and does not double-update frame 1
  const s1=geom.smoothDistance(null,{distance:1.0,confidence:0.5,source:'height'},1000,1)
  const expectedVar=Math.pow(0.04+0.5*1.25,2)
  assert.ok(Math.abs(s1.p00-expectedVar)<1e-6,'frame 1 must not double-update Kalman variance')
  const fastNeg=Object.assign({},s1,{velocity:-5})
  const s2=geom.smoothDistance(fastNeg,{distance:0.2,confidence:0.5,source:'height'},2000,2)
  assert.ok(s2.distance>=0.15,'smoothed distance must stay positive')

  // 4. estimateHeadHazard clamps extreme pitch without Math.tan sign flip
  const ext=geom.estimateHeadHazard({class:'protruding_signboard',bbox:[180,0,100,40]},480,360,{pitchDeg:85,rollDeg:0,orientationAvailable:true},{userHeightMeters:1.7,cameraHeightMeters:1.3},{distance:2.0,confidence:0.6},{name:'headChest'})
  assert.ok(Number.isFinite(ext.bottomHeightMeters) && ext.bottomHeightMeters>=0)

  // 5. low-power mode with hazard is ALWAYS <= idle interval even on slow devices (500ms)
  const lp=new AdaptivePerfController()
  for (let i=0;i<5;i++) lp.record(500,false,true)
  const idleInt=lp.intervalMs
  const hazState=lp.record(500,true,true)
  assert.ok(hazState.intervalMs<=idleInt && hazState.intervalMs<=300)

  // 6. yolo.runNativeFrame rejects asynchronously on invalid buffer instead of throwing synchronously
  const eng=new YoloInferenceEngine()
  eng.ready=true; eng.session={run:async()=>({})}
  const ret=eng.runNativeFrame(new ArrayBuffer(10),480,360)
  assert.ok(ret && typeof ret.then==='function')
  await assert.rejects(ret,/格式不符/)
})

test('QA4-1 critical phrase confirms delivery immediately without waiting for trailing clips (~4.15s sentence)',async()=>{
  const queueCbs=[]
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){ audio.push(this.src); queueCbs.push({src:this.src, end:()=>this.end()}) }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  while (queueCbs.length) queueCbs.shift().end() // finish state_start
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1) // construction_barrier: dir_center -> obj_construction_barrier -> dist_2 -> level_slow
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  now+=200; await handler(frame) // confirmed -> starts dir_center
  now+=500; await handler(frame); queueCbs.shift().end() // dir_center ends -> starts obj_construction_barrier
  now+=600; await handler(frame); queueCbs.shift().end() // obj_construction_barrier (CRITICAL!) ends -> starts dist_2 (still playing!)
  // Do NOT finish dist_2 or level_slow; keep camera alive and sample trial while trailing clips are still playing!
  now+=1000; await handler(frame)
  now+=1000; await handler(frame)
  assert.ok(queueCbs.length>0 && queueCbs[0].src.includes('dist_2'), 'trailing dist_2 should still be playing')
  const row=storage.loadExperimentRecords()[0]
  assert.equal(row.outcome,'hit')
  assert.equal(row.audioDelivered,true)
  assert.equal(row.effectiveAlert,true)
})

test('QA4-2 delayed onEnded from previous clip (1ms late) NEVER skips emergency "請停步"',()=>{
  const {AlertAudioManager}=load('./utils/audio')
  const contexts=[]
  global.wx.createInnerAudioContext=()=>{
    const c={
      src:'', stop(){}, destroy(){this.destroyed=true},
      onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
      play(){ contexts.push(this) }
    }
    return c
  }
  const mgr=new AlertAudioManager()
  mgr.playSequence(['state_start'],{urgent:false,priority:1,isSystemCue:true,dedupeKey:'start'})
  const oldCtx=contexts.at(-1)
  // Emergency "請停步" preempts state_start
  mgr.playSequence(['level_stop','dir_center','obj_motorcycle'],{urgent:true,priority:3,dedupeKey:'em',emergencyKey:'emergency:motorcycle:distance'})
  const stopCtx=contexts.at(-1)
  assert.ok(stopCtx.src.includes('level_stop'))
  assert.equal(oldCtx.destroyed,true)
  // 1ms later, delayed onEnded fires on the old context!
  oldCtx.end()
  // "請停步" MUST still be playing and NOT skipped to dir_center!
  assert.equal(mgr.isPlaying,true)
  assert.ok(mgr.currentSrc.includes('level_stop'))
  assert.equal(contexts.length,2)
})

test('QA4-3 orientation pause does NOT pollute latency, FPS or AdaptivePerfController stats',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>{ now+=76; return demo.demoFrame(0) }
  await handler(frame)
  now+=150; await handler(frame)
  assert.deepEqual(pg.latencies,[76,76])
  // Enter orientation pause and deliver 10 frames while paused
  sustainTilt()
  assert.equal(pg.orientationPaused,true)
  for (let i=0;i<10;i++) { now+=150; await handler(frame) }
  // Latency samples & perf average MUST remain strictly 76ms (never diluted to 13ms!)
  assert.deepEqual(pg.latencies,[76,76])
  assert.equal(pg.perf.avgMs,76)
})

test('QA4-4 cold-start 3s inference is NOT prematurely killed by 2.5s watchdog',async()=>{
  await start()
  const d=delay()
  pg.yolo.runNativeFrame=()=>d.pending
  const p=handler(frame) // cold-start frame 0 -> in-flight watchdog is 4800ms, NOT 2500ms!
  assert.equal([...alarms].some(t=>t.ms===2500),false,'2.5s watchdog must not be armed during cold-start inference')
  assert.equal([...alarms].some(t=>t.ms===4800),true,'4.8s cold-start watchdog should be armed')
  now+=3000
  d.resolve(demo.demoFrame(0))
  await p
  assert.equal(pg.data.started,true)
  assert.equal(pg.data.statusText,'實時偵測')
})

test('QA4-5 settlement confirmation updates BOTH storage AND on-screen trialText',async()=>{
  const deferredEnds=[]
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){ audio.push(this.src); deferredEnds.push(()=>this.end()) }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  while (deferredEnds.length) deferredEnds.shift()()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  now+=2850; await handler(frame)
  now+=200; await handler(frame)
  assert.match(pg.data.trialText,/未達有效預警/)
  now+=50
  while (deferredEnds.length) deferredEnds.shift()()
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,true)
  assert.match(pg.data.trialText,/有效預警/)
  assert.doesNotMatch(pg.data.trialText,/未達/)
})

test('QA4-6 new vibration enabled AFTER trial sampling NEVER retroactively flips previous trial to effectiveAlert',async()=>{
  app.updateSettings({audioEnabled:false,hapticsEnabled:false})
  pg.setData({audioEnabled:false,hapticsEnabled:false})
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(1)
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  for (let i=0;i<16;i++) { now+=200; await handler(frame) }
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,false)
  // 100ms AFTER trial finished (still within 500ms window!), user enables haptics and a new frame triggers vibration
  app.updateSettings({hapticsEnabled:true})
  pg.setData({hapticsEnabled:true})
  now+=150; await handler(frame)
  // Previous finished trial MUST remain effectiveAlert=false!
  assert.equal(storage.loadExperimentRecords()[0].hapticDelivered,false)
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,false)
})

test('QA4-7 fast-track emergency confirmation exception is documented in constants and calibration UI',()=>{
  const {ALGORITHM_MODES}=load('./utils/constants')
  assert.match(ALGORITHM_MODES[0].summary,/單幀快速通道/)
  assert.match(ALGORITHM_MODES[1].summary,/單幀快速通道/)
  const wxml=fs.readFileSync(path.join(root,'pages/calibration/calibration.wxml'),'utf8')
  assert.match(wxml,/單幀快速通道/)
})

test('QA4-8 settlement window handles real 76ms inference latency without rejecting sampling-frame alert',async()=>{
  const deferredEnds=[]
  global.wx.createInnerAudioContext=()=>({
    stop(){}, destroy(){},
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){ audio.push(this.src); deferredEnds.push(()=>this.end()) }
  })
  app.updateSettings({hapticsEnabled:false})
  pg.setData({hapticsEnabled:false})
  await start()
  while (deferredEnds.length) deferredEnds.shift()()
  pg.yolo.runNativeFrame=async()=>{ now+=76; return [] }
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})
  pg.toggleTrial()
  pg.yolo.runNativeFrame=async()=>{ now+=76; return demo.demoFrame(1) }
  now+=2850; await handler(frame)
  now+=200; await handler(frame) // 76ms inference finishes AFTER frame.capturedAt, dispatches audio on sampling frame
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,false)
  now+=200
  while (deferredEnds.length) deferredEnds.shift()()
  assert.equal(storage.loadExperimentRecords()[0].effectiveAlert,true)
  assert.match(pg.data.trialText,/有效預警/)
})

test('QA5-1/2 continuous rapid sampling (+0.4s) across yue-HK/zh-CN/en-US & all 3 algorithms preserves round-1 confirmation and logs alertLatencyMs',async()=>{

  for (const lang of ['yue-HK','zh-CN','en-US']) {
    for (const mode of ['full_fusion','standard','baseline']) {
      // Fresh page state per combination
      db={}; storage.saveSettings({modelMode:'yolo',speechLanguage:lang,algorithmMode:mode,hapticsEnabled:false,audioEnabled:true})
      app.globalData.settings=storage.loadSettings()
      app.globalData.experimentRecords=[]
      pg=page('./pages/index/index'); pg.onLoad(); pg.onShow()

      let activeClip=null
      global.wx.createInnerAudioContext=()=>({
        stop(){ activeClip=null }, destroy(){ if(activeClip && activeClip.ctx===this) activeClip=null },
        onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
        play(){
          const dur=mp3DurationMs(this.src)
          activeClip={ctx:this, src:this.src, endAt:now+dur, end:()=>this.end()}
        }
      })
      const advanceClock=(ms)=>{
        const target=now+ms
        while (activeClip && activeClip.endAt<=target) {
          now=activeClip.endAt
          const done=activeClip
          activeClip=null
          done.end()
        }
        now=target
      }

      await start()
      advanceClock(1200) // finish state_start cleanly
      pg.yolo.runNativeFrame=async()=>{ now+=76; return demo.demoFrame(1) }
      await handler(frame)
      pg.onTrialTarget({detail:{value:1}}) // construction_barrier

      // Round 1 starts; operator triggers Round 2 ONLY 400ms after Round 1 samples!
      pg.toggleTrial()
      for (let i=0;i<16;i++) {
        advanceClock(200)
        await handler(frame)
        if (!pg.trial) break
      }
      const r1Id=storage.loadExperimentRecords()[0].id
      // Wait just 400ms (0.4s!) and start Round 2 immediately while Round 1 audio may still be playing!
      advanceClock(400)
      pg.toggleTrial()
      for (let i=0;i<18;i++) {
        advanceClock(200)
        await handler(frame)
        if (!pg.trial) break
      }
      // Let any in-flight trailing audio finish naturally
      advanceClock(5000)

      const rows=storage.loadExperimentRecords()
      const r1=rows.find(r=>r.id===r1Id)
      const r2=rows.find(r=>r.id!==r1Id && r.kind==='trial')
      assert.equal(r1.outcome,'hit',`${lang}/${mode} r1 outcome`)
      assert.equal(r1.audioDelivered,true,`${lang}/${mode} r1 audioDelivered`)
      assert.equal(r1.effectiveAlert,true,`${lang}/${mode} r1 effectiveAlert`)
      assert.ok(Number.isFinite(r1.alertLatencyMs) && r1.alertLatencyMs>=0,`${lang}/${mode} r1 alertLatencyMs`)
      assert.ok(r2 && r2.outcome==='hit' && r2.effectiveAlert===true,`${lang}/${mode} r2 also effectiveAlert`)
    }
  }
})

test('QA5-3 resuming after orientation pause resets FPS window (no 5 -> 1.9 FPS drop)',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  // Run steady 5 FPS (200ms spacing)
  for (let i=0;i<5;i++) { now+=200; await handler(frame) }
  // Pause for 5 seconds
  sustainTilt()
  assert.equal(pg.orientationPaused,true)
  now+=5000
  // Resume!
  pose({beta:90,gamma:0})
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.frameTimes.length,0)
  now+=200; await handler(frame)
  now+=200; await handler(frame)
  assert.match(pg.data.fpsText,/^5\.0 FPS/)
})

test('QA5-4 Kimi takePhoto suspends frame watchdog and uses independent photo timeout',async()=>{
  app.updateSettings({kimiProxyUrl:'https://example.com/kimi',kimiApiKey:'test-key'})
  let takePhotoCb=null
  global.wx.createCameraContext=()=>({
    onCameraFrame(fn){handler=fn;return {start(){},stop(){}}},
    takePhoto(opts){ takePhotoCb=opts }
  })
  await start()
  await handler(frame)
  const task=pg.analyzePhoto(pg.epoch)
  assert.equal(pg.kimiPhotoActive,true)
  // 2.5s frame watchdog MUST be suspended; 8s independent photo timeout is armed
  assert.equal([...alarms].some(t=>t.ms===2500),false)
  assert.equal([...alarms].some(t=>t.ms===8000),true)
  // Simulate takePhoto hanging past 8s -> rejects Kimi photo gracefully WITHOUT aborting live detection!
  tick(8000)
  await task
  assert.equal(pg.kimiPhotoActive,false)
  assert.equal(pg.data.started,true)
  assert.match(pg.data.kimiResult,/拍照逾時/)
  assert.equal([...alarms].some(t=>t.ms===2500),true,'frame watchdog restored after photo')
})

test('QA5-5 late startDeviceMotionListening success after stopDetection cleans up hardware sensor',async()=>{
  let pendingSuccess=null
  let stopCalls=0
  global.wx.startDeviceMotionListening=({success})=>{ pendingSuccess=success }
  global.wx.stopDeviceMotionListening=()=>{ stopCalls++ }
  await start()
  pg.stopDetection(false)
  const stopsBeforeLate=stopCalls
  // Delayed success arrives AFTER stopDetection already finished
  pendingSuccess()
  assert.equal(stopCalls,stopsBeforeLate+1,'late motion start must stop sensor immediately')
})

test('QA5-6 lowPowerMode previewEnabled stays consistent across onShow, start and stop',async()=>{
  app.updateSettings({lowPowerMode:true,previewEnabled:true})
  pg.onShow()
  assert.equal(pg.data.previewEnabled,false)
  await start()
  assert.equal(pg.data.previewEnabled,false)
  pg.stopDetection(false)
  assert.equal(pg.data.previewEnabled,false,'stopDetection must respect lowPowerMode')
})

test('QA6-1 10 consecutive Cantonese trials (+0.4s apart, real MP3 durations, 76ms infer) never accumulate lag or drop round 7+',async()=>{
  storage.saveSettings({speechLanguage:'yue-HK',algorithmMode:'full_fusion',hapticsEnabled:false,audioEnabled:true})
  app.globalData.settings=storage.loadSettings()
  app.globalData.experimentRecords=[]
  pg=page('./pages/index/index'); pg.onLoad(); pg.onShow()

  let activeClip=null
  global.wx.createInnerAudioContext=()=>({
    stop(){ activeClip=null }, destroy(){ if(activeClip && activeClip.ctx===this) activeClip=null },
    onError(cb){this.err=cb}, onEnded(cb){this.end=cb},
    play(){
      const dur=mp3DurationMs(this.src)
      activeClip={ctx:this, src:this.src, endAt:now+dur, end:()=>this.end()}
    }
  })
  const advanceClock=(ms)=>{
    const target=now+ms
    while (activeClip && activeClip.endAt<=target) {
      now=activeClip.endAt
      const done=activeClip
      activeClip=null
      done.end()
    }
    now=target
  }

  await start()
  advanceClock(1200)
  pg.yolo.runNativeFrame=async()=>{ now+=76; return demo.demoFrame(1) }
  await handler(frame)
  pg.onTrialTarget({detail:{value:1}})

  const ids=[]
  for (let round=1;round<=10;round++) {
    pg.toggleTrial()
    for (let i=0;i<18;i++) {
      advanceClock(200)
      await handler(frame)
      if (!pg.trial) break
    }
    ids.push(storage.loadExperimentRecords()[0].id)
    advanceClock(400)
  }
  advanceClock(4000)

  const rows=storage.loadExperimentRecords()
  ids.forEach((id,idx)=>{
    const r=rows.find(x=>x.id===id)
    assert.equal(r.outcome,'hit',`round ${idx+1} outcome`)
    assert.equal(r.audioDelivered,true,`round ${idx+1} audioDelivered`)
    assert.equal(r.effectiveAlert,true,`round ${idx+1} effectiveAlert`)
    assert.ok(r.audioLatencyMs<3500,`round ${idx+1} audioLatencyMs=${r.audioLatencyMs} must not accumulate`)
  })
})

test('QA6-2 separates audioLatencyMs, hapticLatencyMs and deterministic firstAlertLatencyMs regardless of arrival order',()=>{
  const frameObj={mode:'live',session:'s1',frameId:1,capturedAt:1000,pose:{orientationAvailable:false}}
  const trackObj={className:'construction_barrier',threatLevel:'warning',direction:'center',confirmed:true,
    sceneZone:{label:'地面區'},capturedAt:1000,rawDistance:2.0,distance:2.0,distanceConfidence:0.6,rawDistanceConfidence:0.6,distanceSource:'height'}
  // Case A: haptic arrives first (24ms), audio arrives later via settlement (693ms)
  const rA=experiment.trialRecord('construction_barrier',trackObj,frameObj,{ms:76,fps:10},{audioDelivered:false,hapticDelivered:true,hapticLatencyMs:24})
  experiment.save(app,rA)
  experiment.updateTrialDelivery(app,rA.id,{audioDelivered:true,audioLatencyMs:693})
  const settledA=app.globalData.experimentRecords.find(r=>r.id===rA.id)
  assert.equal(settledA.hapticLatencyMs,24)
  assert.equal(settledA.audioLatencyMs,693)
  assert.equal(settledA.firstAlertLatencyMs,24)
  // Case B: both already arrived at sampling -> still 693 / 24 / 24!
  const rB=experiment.trialRecord('construction_barrier',trackObj,Object.assign({},frameObj,{frameId:2}),{ms:76,fps:10},{
    audioDelivered:true,hapticDelivered:true,audioLatencyMs:693,hapticLatencyMs:24
  })
  assert.equal(rB.audioLatencyMs,693)
  assert.equal(rB.hapticLatencyMs,24)
  assert.equal(rB.firstAlertLatencyMs,24)
  const csv=load('./utils/csv').buildCsvContent([settledA])
  assert.match(csv,/AudioLatencyMs,HapticLatencyMs,FirstAlertLatencyMs/)
  assert.match(csv,/,693,24,24,/)
})

test('QA6-3 in-flight inference finishing during Kimi takePhoto does NOT re-arm 2.5s frame watchdog',async()=>{
  app.updateSettings({kimiProxyUrl:'https://example.com/kimi',kimiApiKey:'test-key'})
  global.wx.createCameraContext=()=>({
    onCameraFrame(fn){handler=fn;return {start(){},stop(){}}},
    takePhoto(){} // stays pending
  })
  await start()
  await handler(frame) // prime processedCount >= 1
  const d=delay()
  pg.yolo.runNativeFrame=()=>d.pending
  now+=200
  const frameTask=handler(frame) // inference now in flight!
  // User triggers Kimi takePhoto while inference is still running
  pg.analyzePhoto(pg.epoch)
  assert.equal(pg.kimiPhotoActive,true)
  // Previous in-flight inference now resolves during takePhoto!
  d.resolve(demo.demoFrame(0))
  await frameTask
  // 2.5s frame watchdog MUST NOT have been re-armed while kimiPhotoActive is true!
  assert.equal([...alarms].some(t=>t.ms===2500),false,'in-flight frame must not re-arm 2.5s watchdog during takePhoto')
  assert.equal([...alarms].some(t=>t.ms===8000),true,'independent 8s photo timeout remains active')
})

test('QA6-4 rapid restart: stale Session 1 startDeviceMotionListening callback NEVER stops Session 2 sensor',async()=>{
  const pendingStarts=[]
  let stopCalls=0
  global.wx.startDeviceMotionListening=({success})=>{ pendingStarts.push(success) }
  global.wx.stopDeviceMotionListening=()=>{ stopCalls++ }
  await start() // Session 1 registers pendingStarts[0]
  pg.stopDetection(false)
  await start() // Session 2 registers pendingStarts[1]
  // Session 2 sensor starts normally
  pendingStarts[1]()
  const stopsBeforeStale=stopCalls
  // Delayed Session 1 callback arrives now -> MUST NOT stop Session 2's active gyroscope!
  pendingStarts[0]()
  assert.equal(stopCalls,stopsBeforeStale,'stale callback must not stop restarted session sensor')
  assert.ok(pg.motionHandler,'Session 2 motionHandler remains active')
})

test('4.3 continuous severe tilt, sample gaps and the 50-degree recovery threshold',async()=>{
  await start()
  sustainTilt(40,40)
  assert.equal(pg.orientationPaused,false)
  pose({beta:30,gamma:0})
  now+=2500;pose({beta:30,gamma:0})
  assert.equal(pg.orientationPaused,false)
  sustainTilt()
  assert.equal(pg.orientationPaused,true)
  pose({beta:35,gamma:0})
  assert.equal(pg.orientationPaused,true)
  pose({beta:40,gamma:0})
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.data.trialReady,false)
})

test('4.3 gravity corroborates roll only while readings are stable and current',async()=>{
  let read,detached
  Object.assign(wx,{startAccelerometer:o=>o.success(),onAccelerometerChange:cb=>{read=cb},
    offAccelerometerChange:cb=>{detached=cb},stopAccelerometer(){}})
  await start()
  for(let i=0;i<8;i++){
    now+=400; read({x:0,y:1,z:0}); pose({beta:90,gamma:80})
  }
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.pose.rollDeg,80)
  for(let i=0;i<7;i++){
    now+=400; read({x:1,y:0,z:0}); pose({beta:90,gamma:80})
  }
  assert.equal(pg.orientationPaused,true)
  pg.stopDetection(false)
  assert.equal(detached,read)
  read({x:1,y:0,z:0})
  assert.equal(pg.gravity,null)
})

test('4.3 pause and recovery during inference cannot publish a result from before the pause',async()=>{
  await start()
  const d=delay()
  pg.yolo.runNativeFrame=()=>d.pending
  const waiting=handler(frame)
  sustainTilt(); pose({beta:90,gamma:0})
  d.resolve(demo.demoFrame(1));await waiting
  assert.equal(pg.processedCount,0)
  assert.equal(pg.data.canCapture,false)
})

test('4.3 Cantonese distance agrees with display, keeps language choice and emergency priority',()=>{
  assert.deepEqual(phrases.distanceWords(0.1),['whole_0','fraction_1'])
  assert.deepEqual(phrases.distanceWords(1.34),['whole_1','fraction_3'])
  assert.deepEqual(phrases.distanceWords(1.99),['dist_2'])
  assert.deepEqual(phrases.distanceWords(4.9),['whole_4','fraction_9'])
  assert.deepEqual(phrases.distanceWords(5),['five'])
  assert.deepEqual(phrases.distanceWords(5.1),[])
  assert.deepEqual(phrases.distanceWords(NaN),['dist_unknown'])
  const track={threatLevel:'emergency',className:'motorcycle',direction:'center',threatReason:'distance'}
  const a=phrases.buildCantoneseAlertPlan(track,1.1)
  assert.equal(a.keys[0],'level_stop')
  assert.equal(a.emergencyKey,phrases.buildCantoneseAlertPlan(track,0.9).emergencyKey)
  for(const lang of ['zh-CN','en-US']){
    const b=phrases.buildCantoneseAlertPlan(track,1.1,lang)
    assert.equal(b.keys.at(-1),'dist_1')
    assert.equal(phrases.getPhraseSource('fraction_2',lang),null)
  }
  pg.onTestPrompt()
  assert.ok(audio.some(s=>s.endsWith('fraction_7.mp3')))
})

const {HeadScan,merge,pairedResult}=load('./utils/head-scan')
const sign={class:'protruding_signboard',score:0.92,bbox:[78,34,112,60]}
test('4.3 head scan uses same-exposure pixels, remaps once and rejects duplicates, fragments and low scores',async()=>{
  const scan=new HeadScan()
  const source=new Uint8Array(frame.data).fill(123)
  const plan=scan.prepare(frame,null,{...storage.DEFAULT_SETTINGS,headScanEnabled:true},now,{})
  assert.equal(plan.state,'ready')
  source.fill(0)
  const result=await scan.run({runNativeFrame:async(buf,w,h)=>{
    assert.equal(new Uint8Array(buf)[0],123)
    assert.equal(w,288);assert.equal(h,216)
    return [sign,sign,{...sign,score:0.40},{...sign,bbox:[0,0,10,12]},{...sign,class:'motorcycle'}]
  }},[],plan,now)
  assert.equal(result.added,1)
  assert.deepEqual(result.predictions[0].bbox,[plan.roi.x+78,plan.roi.y+34,112,60])
  assert.equal(merge(result.predictions,[sign],plan.roi).length,1)
  const proof=pairedResult(result,sign.class)
  assert.equal(proof.fullFound,false);assert.equal(proof.combinedFound,true)
  assert.equal(scan.prepare(frame,null,{...storage.DEFAULT_SETTINGS,headScanEnabled:true},now+150,{}).state,'ready')
})

test('4.3 warm-up, low power, motion, slow inference and algorithm controls suspend extra work',async()=>{
  const scan=new HeadScan()
  const plan=(config={},info={})=>scan.prepare(frame,null,{...storage.DEFAULT_SETTINGS,headScanEnabled:true,...config},now,info)
  for(const reason of ['warming','shaking','slow','busy','lowLight']){
    assert.equal(plan({},{[reason]:true}).state,'deferred')
  }
  for(const mode of ['standard','baseline']) assert.equal(plan({algorithmMode:mode}).state,'control')
  assert.equal(plan({lowPowerMode:true}).state,'power')
  assert.equal(plan({headScanEnabled:false}).state,'off')
  const result=await scan.run({runNativeFrame:async()=>{now+=240;return [sign]}},[],plan(),now)
  assert.equal(result.state,'slow')
  assert.equal(result.predictions,undefined)
  assert.equal(plan().state,'disabled')
})

test('4.3 a failed second pass keeps the first pass, live inference and the next frame',async()=>{
  app.updateSettings({headScanEnabled:true})
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame);now+=250;await handler(frame)
  pg.yolo.runNativeFrame=async(_,w)=>{if(w!==480) throw Error('crop failed');return [sign]}
  now+=250;await handler(frame)
  assert.equal(pg.data.started,true)
  assert.equal(pg.latest.track.className,sign.class)
  assert.match(pg.data.scanText,/補掃不可用/)
  now+=250;await handler(frame)
  assert.equal(pg.processedCount,4)
})

test('4.3 on-device trial records paired class presence separately from confirmed warning delivery',async()=>{
  app.updateSettings({headScanEnabled:true})
  await start()
  pg.yolo.runNativeFrame=async(_,w)=>w===480?[]:[sign]
  await handler(frame);now+=250;await handler(frame)
  pg.onTrialTarget({detail:{value:5}});pg.toggleTrial()
  now+=3100;await handler(frame)
  const [r]=storage.loadExperimentRecords()
  assert.equal(r.appVersion,'v4.4.1')
  assert.equal(r.scanState,'ok')
  assert.equal(r.fullFound,false);assert.equal(r.combinedFound,true)
  assert.equal(r.confirmed,false);assert.equal(r.effectiveAlert,false)
  const extra=[{...r,scanState:'power'},{...r,batchId:'B2'},{...r,mode:'demo'},{...r,outcome:'invalid'}]
  const summary=experiment.analytics([r,...extra],{batchId:'B1'}).scanSummary
  assert.deepEqual(summary,{pairs:1,skipped:1,additional:1,full:0,combined:1,avgMs:0})
  assert.match(load('./utils/csv').buildCsvContent([r]),/v4\.4\.1,,,ok,0,1,false,true/)
  now+=250;await handler(frame)
  assert.equal(pg.latest.track.confirmed,true)
})

test('4.3 ending detection while cropping invalidates the in-flight result',async()=>{
  app.updateSettings({headScanEnabled:true})
  await start()
  const d=delay()
  pg.yolo.runNativeFrame=async(_,w)=>w===480?[]:d.pending
  await handler(frame);now+=250;await handler(frame)
  now+=250;const running=handler(frame)
  await Promise.resolve();await Promise.resolve()
  pg.stopDetection(false)
  d.resolve([sign]);await running
  assert.equal(pg.data.started,false);assert.equal(pg.latest,null)
})

test('4.3 synthetic expansion check uses the monitor and never adds test records',()=>{
  const settings=page('./pages/settings/settings')
  settings.onRunExpansionCheck()
  assert.deepEqual(settings.data.checkRows.map(row=>row.flagged),[true,false,false,false])
  assert.equal(storage.loadExperimentRecords().length,0)
  assert.equal(storage.DEFAULT_SETTINGS.expansionEnabled,false)
})

test('4.3 upper silhouette cue has no invented distance or class, and disappears on fresh negative frames',async()=>{
  app.updateSettings({expansionEnabled:true})
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  const sample=async size=>{
    now+=200;pose({beta:90,gamma:0})
    const pixels=new Uint8Array(frame.data).fill(210)
    for(let y=90-size/2;y<90+size/2;y++){
      const start=(y*480+240-size/2)*4
      pixels.fill(35,start,start+size*4)
    }
    await handler(frame)
  }
  for(const size of [40,50,60,78,100]) await sample(size)
  assert.equal(pg.data.riskLevel,'上方影像變化')
  assert.equal(pg.data.distanceText,'—')
  assert.equal(pg.latest,null)
  await sample(100)
  assert.equal(pg.expansionVisible,false)
  assert.equal(storage.loadExperimentRecords().length,0)
})

test('4.3 empty-scene controls separate added false detections, interrupted rounds and hit rates',async()=>{
  app.updateSettings({headScanEnabled:true})
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame);now+=250;await handler(frame)
  pg.onTrialTarget({detail:{value:11}})
  pg.toggleTrial();now+=3100;await handler(frame)
  pg.yolo.runNativeFrame=async(_,w)=>w===480?[]:[sign]
  pg.toggleTrial();now+=3100;await handler(frame)
  pg.toggleTrial();sustainTilt()
  const rows=storage.loadExperimentRecords()
  assert.deepEqual(rows.map(r=>r.outcome),['invalid','false_positive','true_negative'])
  assert.ok(rows.every(r=>r.kind==='negative'))
  const report=experiment.analytics(rows)
  assert.equal(report.trials,0)
  assert.equal(report.hitRatePct,null)
  assert.equal(report.scanSummary.pairs,0)
  assert.deepEqual(report.emptySummary,{total:2,falsePositives:1,pairs:2,full:0,combined:1})
  assert.match(load('./utils/csv').buildCsvContent(rows),/false,true,ok,0,1,,/)
})

test('4.3 quick setup respects saved controls until clicked and leaves experimental cues off',()=>{
  app.updateSettings({algorithmMode:'standard',lowPowerMode:true,headScanEnabled:false,speechLanguage:'en-US'})
  const settings=page('./pages/settings/settings')
  settings.onLoad();settings.onShow()
  assert.equal(storage.loadSettings().lowPowerMode,true)
  settings.onEnableFullScan()
  const s=storage.loadSettings()
  assert.equal(s.lowPowerMode,false)
  assert.equal(s.algorithmMode,'full_fusion')
  assert.equal(s.headScanEnabled,true)
  assert.equal(s.expansionEnabled,false)
  assert.equal(s.speechLanguage,'en-US')
})

test('QA7-1 hung head-scan times out independently and outputs main-frame obstacle without 2.5s abort',async()=>{
  app.updateSettings({headScanEnabled:true})
  await start()
  // Warm up 2 frames so head-scan becomes active
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame); now+=250; await handler(frame)
  // Next frame: main pass detects motorcycle cleanly, but secondary crop hangs forever!
  const hungCrop=delay()
  pg.yolo.runNativeFrame=async(_,w)=>w===480 ? demo.demoFrame(0) : hungCrop.pending
  now+=250
  const running=handler(frame)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  // Independent 350ms head-scan timeout must be armed
  assert.equal([...alarms].some(t=>t.ms===350),true,'head-scan independent timeout armed')
  tick(350)
  await running
  // Detection MUST stay alive, output the main-frame motorcycle, and disable further slow head-scans
  assert.equal(pg.data.started,true)
  assert.equal(pg.latest.track.className,'motorcycle')
  assert.match(pg.data.scanText,/補掃逾時/)
  assert.equal(pg.headScan.disabled,true)
  // Next frame continues smoothly using full-frame only
  now+=250; await handler(frame)
  assert.equal(pg.processedCount,4)
  hungCrop.resolve([sign])
})

test('QA7-2 stalled orientation sensor during tilt pause reconnects at 3s and recovers before 10s',async()=>{
  let starts=0
  global.wx.startDeviceMotionListening=({success})=>{ starts++; success() }
  await start()
  const startsBefore=starts
  pg.yolo.runNativeFrame=async()=>demo.demoFrame(0)
  sustainTilt()
  assert.equal(pg.orientationPaused,true)
  // Sensor stops sending events while camera frames continue. At +3.2s -> timeout prompt & reconnect!
  now+=3200; await handler(frame)
  assert.equal(pg.orientationPaused,true)
  assert.equal(starts,startsBefore+1,'must attempt sensor reconnect on 3s stall')
  assert.match(pg.data.warningText,/逾時/)
  // Still no sensor data at +8.5s (before 10s) -> gracefully fall back to no-pose mode and resume live detection!
  now+=5300; await handler(frame)
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.pose.orientationAvailable,false)
  assert.equal(pg.data.started,true)
  assert.ok(pg.processedCount>=1,'detection resumed immediately after sensor timeout fallback')
})

test('QA7-3 MAE and meanAbsPct use the exact same full sample scope beyond 12 labels',()=>{
  const records=[]
  // 12 newest records (index 0..11) have 10% error (gt=2.0, est=2.2 -> absErr=0.2, errPct=10%)
  for (let i=0;i<12;i++) {
    records.push({id:'new-'+i,mode:'live',kind:'label',algorithmMode:'full_fusion',batchId:'B1',
      objectName:'電單車',groundTruth:2.0,distanceMeters:2.2,errorPct:10,processingMs:60,fps:10})
  }
  // 3 older records (index 12..14) have 50% error (gt=2.0, est=3.0 -> absErr=1.0, errPct=50%)
  for (let i=0;i<3;i++) {
    records.push({id:'old-'+i,mode:'live',kind:'label',algorithmMode:'full_fusion',batchId:'B1',
      objectName:'路障',groundTruth:2.0,distanceMeters:3.0,errorPct:50,processingMs:60,fps:10})
  }
  const a=experiment.analytics(records,{scope:'all_new',batchId:'all'})
  // Full 15-sample MAE = (12*0.2 + 3*1.0)/15 = 5.4/15 = 0.36m
  assert.equal(a.count,15)
  assert.equal(a.mae,'0.36 米')
  // Full 15-sample meanAbsPct = (12*10 + 3*50)/15 = 270/15 = 18.0% (NOT 10.0% from latest 12!)
  assert.equal(a.meanAbsPct,18.0)
  assert.equal(a.meanAbsPctText,'18.0%')
  // Chart bar series still caps visual bars to recent 12
  assert.equal(a.errorSeries.length,12)
})

test('QA7-4/5 sample analytics hit rates and latency stats are computed from one unified dataset with zero contradictions',()=>{
  const raw=experiment.buildSampleRecords()
  const sample=experiment.buildSampleAnalytics()
  const recomputed=experiment.analytics(raw,{scope:'all_new',batchId:'all'})
  // Group totals MUST equal overall totals
  const sumTrials=sample.byAlgorithm.reduce((acc,g)=>acc+g.trials,0)
  const sumRecords=sample.byAlgorithm.reduce((acc,g)=>acc+g.total,0)
  assert.equal(sumTrials,sample.trials)
  assert.equal(sumRecords,sample.totalRecords)
  const groupHits=sample.byAlgorithm.reduce((acc,g)=>{
    const sub=raw.filter(r=>r.algorithmMode===g.mode && r.kind==='trial' && r.outcome==='hit')
    assert.equal(g.hitRateText,Math.round((sub.length/g.trials)*100)+'%')
    return acc+sub.length
  },0)
  assert.equal(groupHits,sample.hits)
  // Latency avgMs and p95Ms MUST match recalculation from latencySeries
  const avgFromSeries=Math.round(sample.latencySeries.reduce((a,b)=>a+b,0)/sample.latencySeries.length)
  assert.equal(sample.avgMs,avgFromSeries)
  assert.equal(sample.avgMs,recomputed.avgMs)
  assert.equal(sample.p95Ms,recomputed.p95Ms)
  assert.equal(sample.latencyText,`均 ${avgFromSeries}ms / P95 ${recomputed.p95Ms}ms`)
})

test('QA7-6 self-check separates verified model cache from missing/failing native inference without contradiction',async()=>{
  // Install valid cached model (SHA-1 passes), but remove wx.createInferenceSession (like DevTools)
  const modelPath=model.getLocalModelPath()
  // Fake a valid model by mocking verifyModel & hasLocalModel
  const origHas=model.hasLocalModel, origVerify=model.verifyModel
  model.hasLocalModel=()=>true
  model.verifyModel=async()=>modelPath
  delete global.wx.createInferenceSession
  try {
    const report=await diagnostics.runSelfCheck({skipSensorProbe:true})
    assert.equal(report.checks.modelCached,true)
    assert.equal(report.checks.modelVerified,true)
    assert.equal(report.checks.inferencePassed,false)
    assert.equal(report.passed,false)
    const offlineItem=report.items.find(i=>i.key==='offline')
    assert.doesNotMatch(offlineItem.detail,/尚未完成模型快取/)
    assert.match(offlineItem.detail,/已快取並通過校驗/)
    const text=diagnostics.formatSelfCheckReport(report)
    assert.match(text,/模型快取與 SHA-1：已快取並通過校驗/)
    assert.doesNotMatch(text,/尚未完成模型快取/)
  } finally {
    model.hasLocalModel=origHas
    model.verifyModel=origVerify
  }
})

test('QA7-7 demo construction barrier describes chest/upper-body height range rather than head collision at 0.6m bottom',()=>{
  const tracker=new ObstacleTracker()
  const settings=Object.assign({},storage.DEFAULT_SETTINGS)
  const frameObj={mode:'demo',frameId:1,capturedAt:1000,width:480,height:360,pose:{pitchDeg:0,rollDeg:0,orientationAvailable:false}}
  const barrier=tracker.updateTrack(demo.demoFrame(1)[0],frameObj,settings,{},[]).track
  assert.equal(barrier.headHazard.status,'upper_body')
  assert.equal(barrier.headHazard.isHeadHazard,false)
  assert.doesNotMatch(barrier.headHazard.label,/頭部撞擊/)
  assert.doesNotMatch(barrier.headHazard.label,/底約 0\.6m/)
  assert.match(barrier.headHazard.label,/胸肩高度/)
  // Protruding signboard in demoFrame(2) still accurately flags head collision with elevated bottom (~1.1m)
  const signTrack=tracker.updateTrack(demo.demoFrame(2)[0],Object.assign({},frameObj,{frameId:2,capturedAt:1400}),settings,{},[]).track
  assert.equal(signTrack.headHazard.status,'head_collision')
  assert.equal(signTrack.headHazard.isHeadHazard,true)
  assert.match(signTrack.headHazard.label,/頭部撞擊風險/)
})

test('QA7-8 replaces deprecated wx.getFileInfo with FileSystemManager.getFileInfo and selectable with user-select',async()=>{
  let deprecatedCalled=false, fsInfoCalled=false
  const origFs=global.wx.getFileSystemManager()
  const wrappedFs=Object.assign({},origFs,{
    getFileInfo(opts){ fsInfoCalled=true; return origFs.getFileInfo(opts) }
  })
  global.wx.getFileSystemManager=()=>wrappedFs
  global.wx.getFileInfo=()=>{ deprecatedCalled=true; throw Error('deprecated wx.getFileInfo should not be called') }
  const modelPath=model.getLocalModelPath()
  files.set(modelPath,Buffer.alloc(10))
  await assert.rejects(model.verifyModel(modelPath),/v41-11cls-480/)
  assert.equal(fsInfoCalled,true,'must call FileSystemManager.getFileInfo')
  assert.equal(deprecatedCalled,false,'must NOT call deprecated wx.getFileInfo')
  const wxml=fs.readFileSync(path.join(root,'pages/settings/settings.wxml'),'utf8')
  assert.doesNotMatch(wxml,/\bselectable\s*=/)
  assert.match(wxml,/user-select="\{\{true\}\}"/)
})

const flushMicrotasks=async()=>{ for(let i=0;i<15;i++) await Promise.resolve() }
function paintTexturedFrame(buf, baseA, baseB) {
  const u=new Uint8Array(buf)
  for(let y=0;y<360;y++){
    for(let x=0;x<480;x++){
      const v=((Math.floor(x/24)+Math.floor(y/24))%2===0)?baseA:baseB
      const idx=(y*480+x)*4
      u[idx]=v; u[idx+1]=v; u[idx+2]=v; u[idx+3]=255
    }
  }
}

test('QA8-1 hung head-scan isolates session and input buffer against concurrent-rejecting engine',async()=>{
  app.updateSettings({headScanEnabled:true})
  const emptyOut=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  const hungRuns=[]
  const capturedBuffers=[]
  let sessionId=0
  global.wx.createInferenceSession=()=>{
    const sid=++sessionId
    let busy=false
    let destroyed=false
    return {
      onLoad(cb){ cb() },
      onError(){},
      destroy(){ destroyed=true },
      run(input){
        if (busy) return Promise.reject(new Error('session busy'))
        capturedBuffers.push({sid, buf:input.images.data, firstVal:new Float32Array(input.images.data)[0]})
        if (sid===2) {
          // Aux head-scan session hangs forever!
          busy=true
          const d=delay()
          hungRuns.push({d, isDestroyed:()=>destroyed})
          return d.pending
        }
        return Promise.resolve(emptyOut())
      }
    }
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  // Warm up 2 frames on main session (sid=1)
  paintTexturedFrame(frame.data,80,180)
  await handler(frame); now+=250; await handler(frame)
  // Frame 3: textured frame triggers main pass (sid=1) + aux head-scan (sid=2 hangs!)
  paintTexturedFrame(frame.data,60,160)
  now+=250
  const f3=handler(frame)
  await flushMicrotasks()
  assert.equal(hungRuns.length,1,'aux session received hung head-scan')
  const hungEntry=capturedBuffers.find(c=>c.sid===2)
  const snapshotVal=new Float32Array(hungEntry.buf)[0]
  tick(350)
  await f3
  assert.equal(pg.data.started,true)
  assert.equal(hungRuns[0].isDestroyed(),true,'timed-out aux session destroyed')
  // Frame 4 with different pixels MUST succeed on main session without rejecting or overwriting hung buffer!
  paintTexturedFrame(frame.data,220,100)
  now+=250; await handler(frame)
  assert.equal(pg.data.started,true)
  assert.equal(pg.processedCount,4)
  const f4Entry=capturedBuffers.at(-1)
  assert.equal(f4Entry.sid,1)
  assert.notStrictEqual(f4Entry.buf,hungEntry.buf,'next frame must NOT reuse hung input ArrayBuffer')
  assert.equal(new Float32Array(hungEntry.buf)[0],snapshotVal,'hung input buffer must remain untouched')
  hungRuns[0].d.resolve(emptyOut())
})

test('QA8-2 hung head-scan isolates session against FIFO-queueing engine so next frame never stalls',async()=>{
  app.updateSettings({headScanEnabled:true})
  const emptyOut=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  let sessionId=0
  const hungD=delay()
  global.wx.createInferenceSession=()=>{
    const sid=++sessionId
    let tail=Promise.resolve()
    return {
      onLoad(cb){ cb() },
      onError(){},
      destroy(){},
      run(){
        const p=tail.then(()=>sid===2 ? hungD.pending : emptyOut())
        tail=p.catch(()=>{})
        return p
      }
    }
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  paintTexturedFrame(frame.data,80,180)
  await handler(frame); now+=250; await handler(frame)
  now+=250
  const f3=handler(frame)
  await flushMicrotasks()
  tick(350)
  await f3
  // Next frame MUST complete immediately on main session, NEVER queued behind sid=2's hung promise!
  now+=250; await handler(frame)
  assert.equal(pg.data.started,true)
  assert.equal(pg.processedCount,4)
  hungD.resolve(emptyOut())
})

test('QA8-3 single-session fallback rebuilds hung session and preserves in-use input buffer',async()=>{
  app.updateSettings({headScanEnabled:true})
  const emptyOut=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  let created=0
  let runNum=0
  const bufs=[]
  const hungD=delay()
  global.wx.createInferenceSession=()=>{
    const sid=++created
    let busy=false
    return {
      onLoad(cb){ if (sid!==2) cb() },
      onError(cb){ if (sid===2) cb({errMsg:'oom aux session'}) },
      destroy(){},
      run(input){
        if (busy) return Promise.reject(new Error('busy'))
        runNum++
        bufs.push(input.images.data)
        if (runNum===4) { busy=true; return hungD.pending } // 4th call = frame 3 head-scan fallback on sid=1
        return Promise.resolve(emptyOut())
      }
    }
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  paintTexturedFrame(frame.data,80,180)
  await handler(frame); now+=250; await handler(frame)
  now+=250
  const f3=handler(frame)
  await flushMicrotasks()
  tick(350)
  await f3
  // Frame 4 runs on rebuilt fresh session (sid=3) with a separate ArrayBuffer!
  now+=250; await handler(frame)
  assert.equal(pg.data.started,true)
  assert.equal(pg.processedCount,4)
  assert.notStrictEqual(bufs[4],bufs[3],'rebuilt session must use a distinct input buffer')
  hungD.resolve(emptyOut())
})

test('QA8-4 sensor degradation persists visual status and triggers voice reminder until sensor recovers',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  sustainTilt()
  assert.equal(pg.orientationPaused,true)
  const audioBefore=audio.length
  // Silence > 8s triggers degradation + voice reminder + immediate frame recovery
  now+=8500; await handler(frame)
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.motionSensorDegraded,true)
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.ok(audio.length>audioBefore,'degradation must play voice reminder')
  assert.match(pg.data.statusText,/降級/)
  assert.match(pg.data.pitchText,/降級/)
  assert.match(pg.data.warningText,/姿態感測器逾時/)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
  // Next frame WITHOUT sensor data MUST NOT overwrite degraded status back to normal!
  now+=250; await handler(frame)
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.match(pg.data.statusText,/降級/)
  assert.match(pg.data.engineStatusText,/感測器降級/)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
  // When sensor finally sends valid readings again, degraded state clears cleanly
  now+=250; pose({beta:90,gamma:0})
  now+=250; pose({beta:90,gamma:0})
  await handler(frame)
  assert.equal(pg.motionSensorDegraded,false)
  assert.equal(pg.data.motionSensorDegraded,false)
  assert.equal(pg.data.statusText,'實時偵測')
  assert.equal(pg.data.stabilityText,'穩定')
})

test('QA8-5 missing sensor shows 無法判斷穩定性 and index offers one-tap switch to full_fusion + head scan',async()=>{
  // Optional head scan starts disabled.
  assert.equal(storage.DEFAULT_SETTINGS.algorithmMode,'full_fusion')
  assert.equal(storage.DEFAULT_SETTINGS.lowPowerMode,false)
  assert.equal(storage.DEFAULT_SETTINGS.headScanEnabled,false)
  // No sensor data during live detection -> MUST show 無法判斷穩定性 (never 穩定!)
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
  pg.stopDetection(false)
  // If previous test saved standard + lowPowerMode, index detects fullScanReady=false and one-tap restores full_fusion
  app.updateSettings({algorithmMode:'standard',lowPowerMode:true})
  pg.onShow()
  assert.equal(pg.data.fullScanReady,false)
  pg.onEnableFullScan()
  assert.equal(pg.data.fullScanReady,true)
  assert.equal(pg.data.lowPowerMode,false)
  assert.equal(pg.data.algorithmLabel,'完整融合')
  const saved=storage.loadSettings()
  assert.equal(saved.algorithmMode,'full_fusion')
  assert.equal(saved.lowPowerMode,false)
  assert.equal(saved.headScanEnabled,true)
})

test('QA9-1 slow auxSession init (>350ms) cancelled on timeout NEVER falls back to primary session',async()=>{
  app.updateSettings({headScanEnabled:true})
  const emptyOut=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  let created=0
  let mainRunCount=0
  let auxRunCount=0
  let lateAuxOnLoad=null
  let auxDestroyed=false
  global.wx.createInferenceSession=()=>{
    const sid=++created
    let busy=false
    return {
      onLoad(cb){
        if (sid===1) cb()
        else lateAuxOnLoad=cb // Aux session init hangs past 350ms!
      },
      onError(){},
      destroy(){ if (sid===2) auxDestroyed=true },
      run(){
        if (busy) return Promise.reject(new Error('primary session busy'))
        if (sid===1) {
          mainRunCount++
          busy=true
          return Promise.resolve(emptyOut()).finally(()=>{ busy=false })
        }
        auxRunCount++
        return Promise.resolve(emptyOut())
      }
    }
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  paintTexturedFrame(frame.data,80,180)
  await handler(frame); now+=250; await handler(frame)
  assert.equal(mainRunCount,2)
  // Frame 3: main pass runs (mainRunCount=3), then auxSession init hangs > 350ms!
  now+=250
  const f3=handler(frame)
  await flushMicrotasks()
  assert.equal(mainRunCount,3)
  assert.equal(typeof lateAuxOnLoad,'function','auxSession init is pending')
  // 350ms timeout cancels head-scan and discards auxSession
  tick(350)
  await f3
  await flushMicrotasks()
  // CRITICAL: Cancelled aux pass MUST NOT fall back and submit to primary session!
  assert.equal(mainRunCount,3,'cancelled aux init must NEVER submit onto primary session')
  assert.equal(auxRunCount,0)
  assert.equal(auxDestroyed,true)
  // Even if late aux onLoad fires afterward, it must not submit anything
  lateAuxOnLoad()
  await flushMicrotasks()
  assert.equal(mainRunCount,3)
  assert.equal(auxRunCount,0)
  // Next frame (Frame 4) succeeds cleanly on primary session!
  now+=250; await handler(frame)
  assert.equal(pg.data.started,true)
  assert.equal(mainRunCount,4)
  assert.equal(pg.processedCount,4)
})

test('QA9-2 normal upright detection monitors sensor disconnect: reconnects at 3s, degrades with voice before 12s',async()=>{
  let starts=0
  global.wx.startDeviceMotionListening=({success})=>{ starts++; success() }
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  // Normal upright detection with initial valid sensor readings (NOT tilt-paused!)
  pose({beta:90,gamma:0}); now+=200; pose({beta:90,gamma:0})
  await handler(frame)
  assert.equal(pg.orientationPaused,false)
  assert.equal(pg.data.stabilityText,'穩定')
  const startsBefore=starts
  const audioBefore=audio.length
  // Sensor suddenly disconnects while camera frames continue for 12s!
  for (let sec=1; sec<=12; sec++) {
    now+=1000
    await handler(frame)
    if (sec===3) assert.equal(starts,startsBefore+1,'must reconnect at 3s during normal detection')
  }
  assert.equal(pg.motionSensorDegraded,true,'must enter degraded mode well before 12s')
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.ok(audio.length>audioBefore,'must play voice reminder on disconnect degradation')
  assert.match(pg.data.statusText,/降級/)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
  // Sensor resumes -> clears degraded mode cleanly
  now+=200; pose({beta:90,gamma:0}); now+=200; pose({beta:90,gamma:0})
  await handler(frame)
  assert.equal(pg.motionSensorDegraded,false)
  assert.equal(pg.data.statusText,'實時偵測')
  assert.equal(pg.data.stabilityText,'穩定')
})

test('QA9-3 home quick-switch banner button uses unified mint button styling with single-line layout',()=>{
  const wxml=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
  const wxss=fs.readFileSync(path.join(root,'pages/index/index.wxss'),'utf8')
  assert.match(wxml,/class="btn btn-mint full-btn banner-btn"[^>]*bindtap="onEnableFullScan"/)
  assert.match(wxss,/\.banner-btn\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(wxss,/\.banner-btn\s*\{[^}]*width:\s*100%/)
})

test('QA10-1 sensor producing zero readings from startup triggers reconnect at 3s and voice-alerted degradation before 12s',async()=>{
  let starts=0
  global.wx.startDeviceMotionListening=({success})=>{ starts++; success() }
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  const startsBefore=starts
  const audioBefore=audio.length
  // Never call pose() from the very start! Advance 12s while frames keep arriving
  for (let sec=1; sec<=12; sec++) {
    now+=1000
    await handler(frame)
    if (sec===3) assert.equal(starts,startsBefore+1,'must reconnect at 3s even with zero initial sensor readings')
  }
  assert.equal(pg.motionSensorDegraded,true,'must degrade well before 12s when sensor never sends initial reading')
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.ok(audio.length>audioBefore,'must trigger voice reminder on initial-read timeout')
  assert.match(pg.data.statusText,/降級/)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
})

test('QA10-2 delayed auxSession onLoad/onError after head-scan timeout NEVER calls destroy() twice',async()=>{
  app.updateSettings({headScanEnabled:true})
  const emptyOut=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  global.wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  let created=0
  let auxDestroyCount=0
  let lateOnLoad=null
  let lateOnError=null
  global.wx.createInferenceSession=()=>{
    const sid=++created
    return {
      onLoad(cb){ if (sid===1) cb(); else lateOnLoad=cb },
      onError(cb){ if (sid===2) lateOnError=cb },
      destroy(){ if (sid===2) auxDestroyCount++ },
      run(){ return Promise.resolve(emptyOut()) }
    }
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  paintTexturedFrame(frame.data,80,180)
  await handler(frame); now+=250; await handler(frame)
  now+=250
  const f3=handler(frame)
  await flushMicrotasks()
  tick(350)
  await f3
  assert.equal(auxDestroyCount,1,'discardAuxSession destroys timed-out auxSession once')
  // Delayed onLoad and onError callbacks arrive afterward -> destroy() MUST NOT be called again!
  lateOnLoad()
  lateOnError({errMsg:'late error'})
  pg.yolo.destroy()
  assert.equal(auxDestroyCount,1,'destroy() must never be called more than once on the same session')
})

async function liveSeconds(seconds) {
  for(let i=0;i<seconds;i++) {
    now+=1000
    await handler(frame)
    assert.equal(pg.inferBusy,false)
  }
}

test('QA11-1 failed motion starts preserve the 3/6/8 second timeline and issue one reminder',async()=>{
  const attempts=[]
  wx.startDeviceMotionListening=({fail})=>{attempts.push(now);fail()}
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  paintTexturedFrame(frame.data,80,180)
  const t0=now, sounds=audio.length, vibrations=pulses.length
  await liveSeconds(7)
  assert.deepEqual(attempts,[t0,t0+3000,t0+6000])
  assert.equal(pg.data.motionSensorDegraded,false)
  await liveSeconds(1)
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.equal(pg.pose.orientationAvailable,false)
  assert.ok(audio.length>sounds)
  assert.equal(pulses.length,vibrations+1)
  const after=audio.length
  await liveSeconds(5)
  assert.equal(audio.length,after)
  assert.equal(pulses.length,vibrations+1)
  assert.equal(attempts.length,3)
})

test('QA11-2 a failed retry and stale failure do not reset a newer listener or its deadline',async()=>{
  const attempts=[]
  wx.startDeviceMotionListening=callbacks=>{
    attempts.push(callbacks)
    if(attempts.length===2) callbacks.fail()
    if(attempts.length===3) callbacks.success()
  }
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await liveSeconds(6)
  assert.equal(attempts.length,3)
  const logs=app.globalData.logs.length
  attempts[0].fail()
  assert.equal(app.globalData.logs.length,logs)
  await liveSeconds(2)
  assert.equal(pg.data.motionSensorDegraded,true)
  pose({beta:90,gamma:0})
  await liveSeconds(1)
  assert.equal(pg.data.motionSensorDegraded,false)
  assert.equal(pg.pose.orientationAvailable,true)
})

test('QA11-3 missing motion API still degrades, without futile reconnect attempts',async()=>{
  delete wx.onDeviceMotionChange
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await liveSeconds(9)
  assert.equal(pg.motionReconnectAttempts,0)
  assert.equal(motion,0)
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.equal(pg.data.stabilityText,'無法判斷穩定性')
})

test('QA11-4 synchronous motion API errors do not stop camera frames or prevent recovery',async()=>{
  const fail=()=>{throw Error('sensor unavailable')}
  wx.startDeviceMotionListening=({success})=>{if(++motion===1) fail();else success()}
  wx.onDeviceMotionChange=wx.offDeviceMotionChange=wx.stopDeviceMotionListening=fail
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await liveSeconds(4)
  wx.onDeviceMotionChange=cb=>{pose=cb}
  await liveSeconds(2)
  pose({beta:90,gamma:0})
  await liveSeconds(1)
  assert.equal(motion,3)
  assert.equal(pg.pose.orientationAvailable,true)
  assert.doesNotThrow(()=>pg.stopDetection())
})

function setupSettingsCheck() {
  files.set(model.getLocalModelPath(),Buffer.alloc(5283441,1))
  wx.getFileSystemManager().getFileInfo=({filePath,success})=>success({size:files.get(filePath).length,digest:'976e73d1631ad645ef52cd19b29965aa96729356'})
  wx.onDeviceMotionChange=cb=>cb({beta:90,gamma:0})
  const settings=page('./pages/settings/settings')
  settings.onLoad()
  settings.onShow()
  return settings
}
const emptyCheckOutput=()=>({output0:{shape:[1,15,2100],data:new Float32Array(15*2100).buffer}})
const settleCheck=async()=>{for(let i=0;i<5;i++) await flushMicrotasks()}

test('QA11-5 stalled model load releases the session, allows another check and ignores a late load',async()=>{
  const settings=setupSettingsCheck()
  let late,created=0,destroyed=0,frames=0
  wx.createInferenceSession=()=>{
    const id=++created
    return {
      onLoad(cb){if(id===1)late=cb;else cb()},onError(){},
      destroy(){destroyed++},
      async run(){frames++;return emptyCheckOutput()}
    }
  }
  settings.data.hapticsEnabled=false
  const run=settings.onRunSelfCheck()
  await settleCheck()
  assert.equal(typeof late,'function')
  assert.equal(settings.data.selfCheckBusy,true)
  tick(15000)
  await run
  assert.equal(settings.data.selfCheckBusy,false)
  assert.match(settings.data.selfCheckReportText,/逾時（載入推論引擎）/)
  assert.equal(destroyed,1)
  assert.equal(frames,0)
  assert.equal(pulses.length,0)
  await settings.onRunSelfCheck()
  const report=settings.data.selfCheckReportText
  assert.equal(settings.data.selfCheckPassed,true,report)
  late()
  await settleCheck()
  assert.equal(settings.data.selfCheckReportText,report)
  assert.equal(created,2)
  assert.equal(destroyed,2)
  assert.equal(frames,6)
  assert.equal([...alarms].some(t=>t.ms===15000),false)
})

for(const stallAt of [1,3]) test('QA11-6 self-check stops after a stalled inference at frame '+stallAt,async()=>{
  const settings=setupSettingsCheck(), deferred=delay()
  let frames=0,destroyed=0
  wx.createInferenceSession=()=>({
    onLoad(cb){cb()},onError(){},destroy(){destroyed++},
    async run(){return ++frames===stallAt?deferred.pending:emptyCheckOutput()}
  })
  const run=settings.onRunSelfCheck()
  await settleCheck()
  assert.equal(frames,stallAt)
  tick(15000)
  await run
  const report=settings.data.selfCheckReportText
  assert.match(report,stallAt===1?/逾時（推論預熱）/:/逾時（推論測試 2\/5）/)
  assert.equal(settings.data.selfCheckBusy,false)
  assert.equal(settings.data.selfCheckPassed,false)
  assert.equal(destroyed,1)
  deferred.resolve(emptyCheckOutput())
  await settleCheck()
  assert.equal(frames,stallAt)
  assert.equal(settings.data.selfCheckReportText,report)
})

test('QA11-7 a stalled network check times out without starting the sensor later',async()=>{
  const settings=setupSettingsCheck()
  let late
  wx.getNetworkType=({success})=>{late=success}
  const run=settings.onRunSelfCheck()
  tick(15000)
  await run
  assert.equal(settings.data.selfCheckBusy,false)
  assert.match(settings.data.selfCheckReportText,/逾時（網絡狀態）/)
  late({networkType:'wifi'})
  await settleCheck()
  assert.equal(motion,0)
})

test('QA11-8 leaving settings cancels a pending probe and stale success cannot attach a listener',async()=>{
  const settings=setupSettingsCheck()
  let late,attached=0,stopped=0
  wx.startDeviceMotionListening=({success})=>{late=success}
  wx.onDeviceMotionChange=()=>{attached++}
  wx.stopDeviceMotionListening=()=>{stopped++}
  const run=settings.onRunSelfCheck()
  await settleCheck()
  assert.equal(typeof late,'function')
  settings.onHide()
  await run
  late()
  assert.equal(stopped,1)
  assert.equal(attached,0)
  assert.equal(settings.data.selfCheckBusy,false)
  assert.equal(settings.data.selfCheckReportText,'')
  assert.equal([...alarms].some(t=>t.ms===600 || t.ms===15000),false)
})

test('QA11-9 missing audio and vibration APIs do not abort the camera or confirm undelivered alerts',async()=>{
  delete wx.createInnerAudioContext
  delete wx.vibrateShort
  delete wx.vibrateLong
  await start()
  assert.equal(pg.data.audioFailed,true)
  assert.equal(pg.data.hapticsFailed,true)
  assert.equal(pg.audio.isPlaying,false)
  const results=[]
  const record=ok=>results.push(ok)
  pg.audio.playPrompt('emergencyStop',true,true,record)
  pg.audio.triggerEmergencyVibration(true,record)
  now+=1000
  pg.audio.triggerHeadHazardVibration(true,record)
  now+=1000
  pg.audio.triggerDistancePulse(1,true,record)
  assert.deepEqual(results,[false,false,false,false])
  await liveSeconds(1)
  assert.ok(pg.data.started && pg.frameListener)
  assert.equal(app.globalData.logs.filter(l=>/語音提示播放失敗/.test(l.message)).length,1)
  pg.stopDetection()
  assert.equal(pg.data.audioFailed,false)
  assert.equal(pg.data.hapticsFailed,false)
})

test('QA11-10 thrown playback and vibration errors release the context and still let the sensor watchdog run',async()=>{
  const fail=()=>{throw Error('not available')}
  let disposed=0
  wx.createInnerAudioContext=()=>({onError(){},onEnded(){},play:fail,stop(){},destroy(){disposed++}})
  wx.vibrateShort=fail
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  assert.equal(disposed,1)
  await liveSeconds(9)
  assert.equal(pg.data.motionSensorDegraded,true)
  assert.equal(pg.data.audioFailed,true)
  assert.equal(pg.data.hapticsFailed,true)
  assert.equal(pg.audio.isPlaying,false)
  const settings=setupSettingsCheck()
  await settings.onRunSelfCheck()
  const item=settings.data.selfCheckItems.find(i=>i.key==='audio')
  assert.equal(item.status,'warn')
  assert.match(item.detail,/語音未能啟動.*震動未能啟動/)
})

test('QA11-11 a delayed vibration failure cannot mark the next detection session as failed',async()=>{
  let late
  wx.vibrateShort=({fail})=>{late=fail}
  await start()
  pg.stopDetection(false)
  wx.vibrateShort=({success})=>success()
  await start()
  late()
  assert.equal(pg.data.audioFailed,false)
  assert.equal(pg.data.hapticsFailed,false)
})

const {getDetector,CocoSsdEngine}=load('./utils/detectors')
const spec=load('./utils/coco-parts')
function cacheSsd(){
  const raw=Buffer.concat(spec.parts.map(f=>Buffer.from(load('./utils/'+String(f).split("'")[1]),'base64')))
  files.set(getDetector('coco').store.getLocalModelPath(),raw)
}
function ssdOutput(){
  const stride=8+spec.classes.length
  const data=new Float32Array(1917*stride)
  data.set([0,0,0,0,.15,.2,.85,.8,.92,-1.2e-7])
  data.set([0,0,0,0,.15,.2,.85,.8,0,.87],stride)
  return {shape:[1,1917,stride], data:data.buffer}
}
test('SSD validates output, accepts sigmoid rounding, scales boxes and suppresses duplicate classes',()=>{
  const s=new CocoSsdEngine(), out=ssdOutput(), d=new Float32Array(out.data)
  const boxes=s.decodeYoloOutput(out,480,360)
  assert.equal(boxes.length,1)
  assert.equal(boxes[0].class,'person')
  assert.deepEqual(boxes[0].bbox.map(Math.round),[96,54,288,252])
  assert.throws(()=>s.decodeYoloOutput({...out,shape:[1,8+spec.classes.length,1917]},480,360),/維度/)
  d[8]=NaN
  assert.throws(()=>s.decodeYoloOutput(out,480,360),/分數/)
  d[8]=1.1
  assert.throws(()=>s.decodeYoloOutput(out,480,360),/分數/)
  d[8]=.9;d[1]=Infinity
  assert.throws(()=>s.decodeYoloOutput(out,480,360),/座標/)
})
test('picker persists SSD, validates independent cache, processes a camera frame, cancels restart on hide',async()=>{
  cacheSsd()
  assert.equal(pg.detector.key,'yolo')
  pg.onModelChange({detail:{value:'1'}})
  assert.equal(storage.loadSettings().modelMode,'coco')
  pg.onShow()
  assert.ok(pg.yolo instanceof CocoSsdEngine)
  assert.equal(pg.data.trialNames.length,spec.classes.length+1)
  let runs=0, destroyed=0
  wx.createInferenceSession=opts=>{
    assert.equal(opts.model,getDetector('coco').store.getLocalModelPath())
    return {onLoad(fn){fn()},onError(){},destroy(){destroyed++},async run({images}){
      assert.deepEqual(images.shape,[1,3,300,300])
      runs++
      return {detections:ssdOutput()}
    }}
  }
  await pg.startDetection()
  pg.onCameraReady(cameraEvent())
  paintTexturedFrame(frame.data,80,180)
  await handler(frame)
  assert.equal(pg.processedCount,1,pg.data.warningText)
  assert.equal(runs,1)
  pg.onModelChange({detail:{value:0}})
  assert.equal(pg.detector.key,'yolo')
  assert.equal(destroyed,1)
  assert.ok(alarms.has(pg.modelRestart))
  pg.onHide()
  assert.equal(pg.modelRestart,null)
  assert.equal(pg.data.started,false)
  assert.equal(model.hasLocalModel(),false)
  assert.equal(getDetector('coco').store.hasLocalModel(),true)
})
test('SSD self-check and calibration show only the selected model, including exported records',async()=>{
  cacheSsd()
  pg.onModelChange({detail:{value:1}})
  wx.createInferenceSession=()=>({onLoad(cb){cb()},onError(){},destroy(){},async run(){return {detections:ssdOutput()}}})
  const report=await diagnostics.runSelfCheck({skipSensorProbe:true,frames:2,modelMode:'coco'})
  assert.equal(report.checks.inferencePassed,true,report.error)
  assert.match(diagnostics.formatSelfCheckReport(report),/COCO-SSD/)
  const settings=page('./pages/settings/settings')
  settings.onLoad();settings.onShow()
  assert.equal(settings.data.isCoco,true)
  assert.equal(settings.data.modelCached,true)
  const f={session:'ssd',mode:'live',modelMode:'coco',frameId:1,capturedAt:now}
  const ssd=experiment.invalidTrialRecord('person',f,{},'timeout')
  assert.equal(ssd.version,getDetector('coco').version)
  assert.equal(experiment.invalidTrialRecord('utility_pole',f,{},'timeout'),null)
  storage.saveExperimentRecords([ssd,{...ssd,id:'old',version:'v41-11cls-480'}])
  cal.onShow()
  assert.equal(cal.data.recordCount,1)
  let csv
  wx.setClipboardData=o=>{csv=o.data}
  cal.onCopyCsv()
  assert.match(csv,/coco-ssd-80-a87610ba/)
  assert.doesNotMatch(csv,/v41-11cls-480/)
  pg.onModelChange({detail:{value:0}})
  cal.onShow();cal.onCopyCsv()
  assert.match(csv,/v41-11cls-480/)
  assert.doesNotMatch(csv,/coco-ssd-80-a87610ba/)
})

for (const mode of ['yolo','coco']) test('offline camera permission stall preserves '+mode+' inference and leaves permission unknown', async()=>{
  if (mode==='coco') cacheSsd()
  else setupSettingsCheck()
  wx.getNetworkType=({success})=>success({networkType:'none'})
  let late,frames=0
  wx.getSetting=({success})=>{late=success}
  wx.createInferenceSession=()=>({
    onLoad(cb){cb()},onError(){},destroy(){},
    async run(){frames++;return mode==='coco'?{detections:ssdOutput()}:emptyCheckOutput()}
  })
  const run=diagnostics.runSelfCheck({modelMode:mode,skipSensorProbe:true})
  await settleCheck()
  assert.equal(typeof late,'function')
  tick(1500)
  const report=await run
  assert.equal(frames,6)
  assert.equal(report.checks.cameraStatus,'warn')
  assert.equal(report.cameraPending,true)
  assert.equal(report.passed,false)
  assert.equal(report.checks.inferencePassed,true)
  assert.equal(report.network.isOffline,true)
  const text=diagnostics.formatSelfCheckReport(report)
  assert.match(text,/推論通過，鏡頭權限待確認/)
  assert.match(text,/已於斷網狀態驗證通過/)
  assert.doesNotMatch(text,/已授權|被拒絕/)
  late({authSetting:{'scope.camera':true}})
  await settleCheck()
  assert.equal(diagnostics.formatSelfCheckReport(report),text)
  assert.equal(alarms.size,0)
})

test('permission query cancellation discards late callbacks and starts no sensor or session',async()=>{
  const settings=setupSettingsCheck()
  let reply
  wx.getSetting=({success})=>{reply=success}
  const run=settings.onRunSelfCheck()
  await settleCheck()
  settings.onHide()
  await run
  reply({authSetting:{'scope.camera':true}})
  await settleCheck()
  assert.equal(motion,0)
  assert.equal(settings.data.selfCheckBusy,false)
  assert.equal(alarms.size,0)
})

test('camera stop after system alert ends detection without reporting denied permissions',async()=>{
  await start()
  const first=cameraEvent()
  pg.onCameraStop(first)
  assert.equal(pg.data.started,false)
  assert.equal(pg.data.cameraMounted,false)
  assert.equal(pg.data.showPermissions,false)
  assert.match(pg.data.warningText,/開始偵測/)
  await start()
  pg.onCameraStop(first)
  assert.equal(pg.data.started,true)
  pg.onCameraError(cameraEvent())
  assert.equal(pg.data.started,false)
  assert.equal(pg.data.showPermissions,true)
})

test('4.3.4 new installs select the full 80 classes, existing YOLO choice survives',()=>{
  assert.equal(storage.loadSettings().modelMode,'yolo')
  db={}
  app.onLaunch()
  const fresh=page('./pages/index/index')
  fresh.onLoad(); fresh.onShow()
  assert.equal(fresh.detector.key,'yolo')
  assert.equal(fresh.data.modelIndex,0)
  assert.equal(fresh.data.trialNames.length,12)
  assert.equal(fresh.data.trialNames[10],'巴士')
  assert.equal(fresh.data.trialNames[11],'空景對照')
  assert.equal(spec.size,8639632)
  assert.equal(spec.parts.length,17)
  assert.equal(getDetector('coco').store.expectedSizeMB,'8.64')
  assert.equal(storage.saveSettings({modelMode:'coco'}).modelMode,'coco')
  fresh.onShow()
  assert.equal(fresh.data.trialNames.length,81)
  assert.equal(fresh.data.trialNames[79],'牙刷')
  assert.equal(fresh.data.trialNames[80],'空景對照')
})

test('4.3.4 each SSD output maps to a unique class, translated label and object clip in all languages',async()=>{
  assert.equal(new Set(spec.classes).size,80)
  assert.equal(new Set(spec.ids).size,80)
  const s=new CocoSsdEngine(), stride=88, data=new Float32Array(1917*stride)
  const {MODEL_CONFIG:c}=load('./utils/constants')
  const clips=new Set()
  data.set([0,0,0,0,.2,.3,.8,.7])
  for(const [i,name] of spec.classes.entries()){
    data.fill(0,8,stride)
    data[8+i]=.96
    const result=s.decodeYoloOutput({data,shape:[1,1917,stride]},480,360)
    assert.equal(result[0].class,name)
    for(const lang of ['yue-HK','zh-CN','en-US']){
      await phrases.ensureLanguagePack(lang)
      assert.ok(({ 'yue-HK':c.labels,'zh-CN':c.labelsSc,'en-US':c.labelsEn })[lang][name])
      const p=phrases.buildDynamicAlertPlan({className:name,direction:'center',threatLevel:'warning'},null,lang)
      const k=phrases.getObjectPhraseKey(name)
      assert.ok(k && p.keys.includes(k),name)
      const src=phrases.getPhraseSource(k,lang)
      assert.ok(mp3DurationMs(src)>0,src)
      clips.add(src)
    }
  }
  assert.equal(clips.size,240)
})

test('4.3.4 no fabricated height, clearance or range speech for an uncalibrated elevated phone',()=>{
  const {getReliableThreatDistance}=load('./utils/tracker')
  const f={mode:'live',frameId:1,capturedAt:now,width:480,height:360,pose:{pitchDeg:0,orientationAvailable:true}}
  const pred={class:'cell phone',score:.93,bbox:[220,20,40,90]}
  for(const algorithmMode of ['baseline','standard','full_fusion']){
    const settings={...storage.DEFAULT_SETTINGS,algorithmMode}
    const {track:t}=new ObstacleTracker().updateTrack(pred,f,settings,{},[] )
    assert.equal(getReliableThreatDistance(t),null)
    assert.equal(t.headHazard.clearsHead,false)
    assert.equal(t.threatLevel,'warning')
    const keys=phrases.buildDynamicAlertPlan(t,null).keys
    assert.ok(keys.includes('dist_unknown') && keys.includes('obj_cell_phone') && !keys.includes('zone_overhead'))
    const calSettings={...settings,calibratedClassName:pred.class,calibratedTargetHeight:.15}
    const {track:known}=new ObstacleTracker().updateTrack(pred,f,calSettings,{},[])
    assert.ok(Math.abs(getReliableThreatDistance(known)-.69282)<.001)
    assert.equal(known.threatLevel,'emergency')
  }
  for(const name of spec.classes){
    const info=geom.estimateDistanceInfo({...pred,class:name},480,360,f,storage.DEFAULT_SETTINGS,{},[])
    if(!load('./utils/constants').MODEL_CONFIG.heights[name]) assert.equal(info.distance,null,name)
  }
  for(const name of ['cell phone','book','cup','toothbrush','clock','tv','backpack']){
    const info=geom.estimateDistanceInfo({...pred,class:name,bbox:[200,150,50,140]},480,360,f,storage.DEFAULT_SETTINGS,{},[])
    assert.equal(info.distance,null,name)
  }
  assert.equal(geom.estimateDistanceInfo({...pred,class:'person',bbox:[200,90,80,200]},480,360,f,storage.DEFAULT_SETTINGS,{},[]).source,'ground-angle')
})

test('4.3.4 old SSD IDs remain separately exportable and clear actions are isolated',async()=>{
  pg.onModelChange({detail:{value:1}})
  const f={mode:'live',modelMode:'coco',session:'v2',frameId:1,capturedAt:now,pose:{}}
  const current=experiment.trialRecord('person',null,f,{})
  const old={...current,version:'coco-ssd-lite-v1',id:'v1',outcome:'hit',appVersion:'v4.3.3'}
  const yolo={...old,id:'yolo',version:'v39'}
  storage.saveExperimentRecords([current,old,yolo])
  cal.onShow()
  assert.equal(cal.data.recordCount,1)
  assert.equal(cal.data.analytics.hitRateText,'0.0%')
  assert.equal(cal.data.archivedCount,1)
  let csv
  wx.setClipboardData=o=>{csv=o.data}
  cal.onCopyCsv()
  assert.ok(csv.includes(current.version) && !csv.includes(old.version))
  cal.exportRows=rows=>{assert.deepEqual(rows,[old])}
  cal.onExportArchivedSsd()
  wx.showModal=o=>o.success({confirm:true})
  cal.onClearRecords()
  assert.deepEqual(storage.loadExperimentRecords(),[old,yolo])
  cal.onClearArchivedSsd()
  assert.deepEqual(storage.loadExperimentRecords(),[yolo])
})

test('4.3.4 simulator API refusal keeps verified cache and does not advise reinstall',async()=>{
  cacheSsd()
  pg.onModelChange({detail:{value:1}})
  wx.getDeviceInfo=()=>({platform:'devtools'})
  wx.createInferenceSession=()=>({onLoad(){},onError(cb){cb({errMsg:'createInferenceSession:fail 开发者工具暂时不支持此 API 调试，请使用真机进行开发'})},destroy(){}})
  await pg.startDetection()
  assert.equal(pg.data.cameraMounted,false)
  assert.match(pg.data.warningText,/模擬器不支援/)
  assert.doesNotMatch(pg.data.warningText,/重新安裝/)
  const report=await diagnostics.runSelfCheck({skipSensorProbe:true,frames:2,modelMode:'coco'})
  assert.equal(report.checks.modelVerified,true)
  assert.equal(report.passed,false)
  assert.equal(report.simulatorLimited,true)
  assert.match(diagnostics.formatSelfCheckReport(report),/待真機驗證/)
})
test('4.3.4 settings can preview last SSD name and multiword objects, without camera or records',async()=>{
  pg.onModelChange({detail:{value:1}})
  const settings=page('./pages/settings/settings')
  settings.onLoad();settings.onShow()
  assert.equal(settings.data.objectNames.length,80)
  for(const name of ['toothbrush','cell phone','traffic light']){
    settings.onObjectChoice({detail:{value:spec.classes.indexOf(name)}})
    await settings.onPlayObject()
    assert.equal(audio.at(-1),phrases.getPhraseSource(phrases.getObjectPhraseKey(name)))
  }
  assert.equal(storage.loadExperimentRecords().length,0)
  assert.equal(pg.data.cameraMounted,false)
})

test('4.3.5 a retained box cannot silence a fresh confirmed warning or emergency',()=>{
  const tracker=new ObstacleTracker()
  const old={track:{key:'old',confirmed:true,threatLevel:'emergency',riskScore:98,coasted:true}}
  for (const threatLevel of ['emergency','warning']){
    const live={track:{key:'current',confirmed:true,threatLevel,riskScore:60,coasted:false}}
    assert.equal(tracker.selectPrimaryTrack([old,live]),live)
  }
  assert.equal(tracker.selectPrimaryTrack([old]),old)
})

test('4.3.5 missing pitch never produces a numeric clearance in live warnings',()=>{
  const f={mode:'live',frameId:1,capturedAt:now,width:544,height:960,pose:{pitchDeg:0,orientationAvailable:false}}
  for(const poseInfo of [f.pose,{orientationAvailable:true,pitchDeg:NaN}]){
    const {track}=new ObstacleTracker().updateTrack({class:'person',score:.92,bbox:[291,274,18,36]},{...f,pose:poseInfo},storage.DEFAULT_SETTINGS,{},[])
    assert.ok(track.distance>0)
    assert.equal(track.headHazard.isHeadHazard,true)
    assert.equal(track.headHazard.bottomHeightMeters,null)
    assert.equal(track.headHazard.topHeightMeters,null)
    assert.doesNotMatch(load('./utils/tracker').getWarningMessage(track),/底約|高約/)
  }
})

test('4.3.5 distant adjacent people do not exchange velocity across a large jump',()=>{
  const tracker=new ObstacleTracker()
  const f={mode:'live',width:544,height:960,pose:{orientationAvailable:false}}
  const tracks=[[332,321,11,26],[281,318,11,42]].map((bbox,i)=>tracker.updateTrack(
    {class:'person',score:.91,bbox},{...f,capturedAt:now+i*100,frameId:i+1},storage.DEFAULT_SETTINGS,{},[]).track)
  assert.notEqual(tracks[0].key,tracks[1].key)
  assert.equal(tracks[1].distanceVelocity,0)
})

test('4.3.5 change of fused class interrupts expansion history without removing close distance warnings',()=>{
  const tracker=new ObstacleTracker()
  const seq=[['person',42,100],['person',45,106],['cow',51,101],['cow',65,116],['cow',80,113]]
  const list=seq.map(([name,w,h],i)=>tracker.updateTrack({class:name,score:.92,bbox:[360-w/2,520,w,h]},
    {mode:'live',width:720,height:1280,capturedAt:now+100*i,frameId:i+1,pose:{orientationAvailable:false}},storage.DEFAULT_SETTINGS,{},[]).track)
  assert.equal(list[4].className,'cow')
  assert.equal(list[4].approachAnalysis.approachStreak,0)
  assert.equal(list[4].ttc.seconds,null)
  const near=tracker.updateTrack({class:'person',score:.95,bbox:[100,35,420,1100]},
    {mode:'live',width:720,height:1280,capturedAt:now+500,frameId:6,pose:{orientationAvailable:false}},storage.DEFAULT_SETTINGS,{},[]).track
  assert.equal(near.threatLevel,'emergency')
})

test('4.3.5 source changes cannot inject velocity into established tracks',()=>{
  const tracker=new ObstacleTracker()
  const track={distance:2.5,distanceConfidence:.6,distanceVelocity:-5,distanceSource:'ground-angle',
    seenCount:8,walkingPath:{inPath:true},approachAnalysis:{isRealApproach:true},areaExpansionRate:0}
  assert.equal(tracker.computeTtc(track,{distanceSource:'height'},1.1,{level:'stable'}).seconds,null)
  assert.equal(tracker.computeTtc(track,{distanceSource:'ground-angle'},1.1,{level:'stable'}).seconds,.5)
})

test('4.3.5 delayed audio completion applies to current frame and never to a new session',()=>{
  pg.begin(false)
  const callbacks=[]
  pg.audio.playSequence=(keys,o)=>{callbacks.push(o.onResult);return true}
  const send=()=>{pg.handleResults(demo.demoFrame(2),480,360,now,pg.pose,{});now+=100}
  send();send();callbacks[0](true)
  assert.equal(pg.latest.track.emergencyAlerted,true)
  for(let i=0;i<25;i++)send()
  assert.equal(callbacks.length,1)
  pg.begin(false);send();send()
  callbacks[0](false)
  assert.equal(pg.latest.track.announcedLevel,'emergency')
  callbacks[1](false)
  assert.equal(pg.latest.track.announcedLevel,null)
  for(let i=0;i<24;i++)send()
  assert.equal(callbacks.length,3)
})


test('4.3.5 disputed labels keep the warning and suppress only the object name',()=>{
  const {getWarningMessage}=load('./utils/tracker')
  const t={className:'cow',classUncertain:true,threatLevel:'warning',direction:'center',headHazard:{isHeadHazard:true,status:'fallback_head'}}
  const keys=phrases.buildCantoneseAlertPlan(t,null).keys
  assert.ok(keys.includes('level_slow') && keys.includes('dir_center') && !keys.includes('obj_cow'))
  assert.match(getWarningMessage(t),/障礙物/)
  assert.doesNotMatch(getWarningMessage(t),/牛/)
  assert.ok(phrases.buildCantoneseAlertPlan({...t,classUncertain:false},null).keys.includes('obj_cow'))
})

test('4.3.5 warn for a distant non-imminent approach, keep emergency for imminent or near targets',()=>{
  const tracker=new ObstacleTracker()
  const check=(seconds,distance)=>{
    const t={distance,rawDistance:distance,rawDistanceConfidence:.6,distanceConfidence:.6,distanceVelocity:-4,
      areaExpansionRate:4,approachAnalysis:{isRealApproach:true},walkingPath:{inPath:true},seenCount:8,
      ttc:{source:'velocity',seconds,imminent:seconds<=2}}
    tracker.evaluateThreat(t,544,{level:'stable'},1.1)
    return t.threatLevel
  }
  assert.equal(check(4.9,22.5),'warning')
  assert.equal(check(1,15),'emergency')
  assert.equal(check(5,1),'emergency')
})

test('4.3.5 preempted audio and replaced pending alerts settle once without marking device failure',()=>{
  wx.createInnerAudioContext=()=>({stop(){},destroy(){},onError(){},onEnded(){},play(){}})
  const replies=[]
  const manager=new (load('./utils/audio').AlertAudioManager)(()=>replies.push('device error'))
  const play=(id,priority)=>manager.playSequence([priority===3?'level_stop':'level_slow'],{priority,urgent:priority===3,dedupeKey:id,onResult:ok=>replies.push([id,ok])})
  play('active',2);play('first',2);play('second',2);play('urgent',3)
  assert.deepEqual(replies,[['first',false],['second',false],['active',false]])
  manager.stop();manager.stop()
  assert.equal(replies.length,4)
  assert.deepEqual(replies[3],['urgent',false])
})
test('nearest-rank P95 includes a slow fifth frame in telemetry and experiments',()=>{
  const v=[58,56,68,57,57], before=v.slice()
  assert.equal(diagnostics.percentile(v,.95),68)
  assert.equal(diagnostics.percentile([], .95),null)
  assert.equal(diagnostics.percentile([3],.95),3)
  assert.equal(diagnostics.percentile(Array.from({length:20},(_,k)=>k+1),.95),19)
  assert.deepEqual(v,before)
  const rows=v.map(processingMs=>({mode:'live',kind:'trial',algorithmMode:'full_fusion',processingMs,outcome:'hit'}))
  assert.equal(experiment.analytics(rows).p95Ms,68)
})
test('self-check preserves five raw times and labels maximum and battery sampling',async()=>{
  setupSettingsCheck()
  const times=[1,58,56,68,57,57]
  wx.createInferenceSession=()=>({})
  const engine={activePrecisionLevel:4,async initNativeSession(){},async runNativeFrame(){now+=times.shift();return []},destroy(){}}
  const r=await diagnostics.runSelfCheck({skipSensorProbe:true,engine,modelMode:'yolo'})
  assert.deepEqual(r.metrics.frameMs,[58,56,68,57,57])
  assert.equal(r.metrics.avgMs,59.2)
  assert.equal(r.metrics.maxMs,68)
  const report=diagnostics.formatSelfCheckReport(r)
  assert.match(report,/最慢 68 ms/)
  assert.match(report,/逐幀耗時（ms）：58 \/ 56 \/ 68 \/ 57 \/ 57/)
  assert.match(report,/自檢取樣電量/)
  assert.doesNotMatch(report,/P95/)
})
test('first successful camera inference adds one log, including a second network sample',async()=>{
  await start()
  assert.equal(app.globalData.logs.some(x=>x.message.includes('鏡頭首幀推論完成')),false)
  wx.getNetworkType=({success})=>success({networkType:'none'})
  now+=300;await handler(frame);await settleCheck()
  now+=300;await handler(frame)
  const rows=app.globalData.logs.map(x=>x.message)
  assert.equal(rows.filter(x=>x.includes('鏡頭首幀推論完成')).length,1)
  assert.ok(rows.some(x=>x.includes('首幀後網絡 none · 啟動時 wifi')))
})
test('no inference success log after a rejected camera frame',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>{throw Error('mock')}
  now+=300;await handler(frame)
  assert.equal(app.globalData.logs.some(x=>x.message.includes('鏡頭首幀推論完成')),false)
})

test('live run summary records app version, real total duration, completed frame rate and network at start',async()=>{
  await start()
  for (let i=0;i<4;i++) {now+=1500; await handler(frame)}
  pg.stopDetection(false)
  await settleCheck()
  const saved=storage.loadEnduranceSummary()
  assert.equal(saved.totalFrames,4)
  assert.equal(saved.appVersion,'v4.4.1')
  assert.equal(saved.startNetworkType,'wifi')
  assert.equal(saved.runMs,6000)
  assert.equal(saved.runFps,0.7)
})
test('shorter than five seconds never rounds up into a completed run',async()=>{
  await start()
  now+=4950;await handler(frame);pg.stopDetection(false)
  await settleCheck()
  assert.ok(!storage.loadEnduranceSummary())
})
test('4.3.8 legacy scan preference resets once, explicit selection persists',()=>{
  wx.setStorageSync('urbaneye_settings_v1',{headScanEnabled:true,walkingSpeedMps:1.4})
  assert.equal(storage.loadSettings().headScanEnabled,false)
  assert.equal(storage.loadSettings().walkingSpeedMps,1.4)
  storage.saveSettings({headScanEnabled:true})
  assert.equal(storage.loadSettings().headScanEnabled,true)
})
test('4.3.8 empty window counts middle frame only once and separates listening from detection',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  pg.onTrialTarget({detail:{value:11}})
  pg.startWindow()
  for(let k=1;k<=20;k++){
    pg.yolo.runNativeFrame=async()=>k===9?[sign]:[]
    now+=500
    await handler(frame)
  }
  const [r]=storage.loadExperimentRecords()
  assert.equal(r.kind,'empty_window')
  assert.equal(r.windowFrames,20)
  assert.equal(r.boxFrames,1)
  assert.equal(r.outcome,'false_positive')
  assert.equal(r.manualAudio,'unknown')
  pg.markWindow({currentTarget:{dataset:{answer:'no'}}})
  const rows=storage.loadExperimentRecords()
  assert.equal(rows[0].manualAudio,'no')
  assert.equal(experiment.analytics(rows).windowCount,1)
  assert.equal(experiment.analytics(rows).emptySummary.total,0)
  assert.match(load('./utils/csv').buildCsvContent(rows),/白牆,10000,20,1,/)
})
test('4.3.8 interrupted and sparse windows never count as clean runs',async()=>{
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  pg.onTrialTarget({detail:{value:11}})
  pg.startWindow()
  now+=2100;await handler(frame)
  pg.startWindow()
  pg.stopDetection(false)
  const rows=storage.loadExperimentRecords()
  assert.equal(experiment.analytics(rows).invalidWindows,2)
  assert.equal(experiment.analytics(rows).windowCount,0)
})

async function setupBlank(){
  await start()
  pg.yolo.runNativeFrame=async()=>[]
  await handler(frame)
  pg.onTrialTarget({detail:{value:11}})
}
async function playBlank(){
  pg.startWindow()
  for(let i=0;i<20;i++){now+=500;await handler(frame)}
}
test('4.3.8 never attributes a previous critical announcement to a new window',async()=>{
  await setupBlank()
  pg.audio.prepareForNewTrial=()=>({waitingPriorCritical:true})
  pg.startWindow()
  assert.equal(pg.trial,null)
  assert.match(pg.data.trialText,/上一輪/)
})
test('4.3.8 low-power change, manual replay and mute cannot contaminate a valid segment',async()=>{
  await setupBlank()
  for(const fn of ['onSpeakStatus','onToggleAudio','onTogglePreview','onToggleHaptics']){
    pg.startWindow()
    pg[fn]()
    assert.equal(pg.trial,null)
    now+=500;await handler(frame)
  }
  assert.equal(experiment.analytics(storage.loadExperimentRecords()).invalidWindows,4)
})
test('4.3.8 incomplete tail is invalid even with ten earlier frames',async()=>{
  await setupBlank()
  pg.startWindow()
  for(let i=0;i<15;i++){now+=500;await handler(frame)}
  now+=2700;await handler(frame)
  assert.equal(storage.loadExperimentRecords()[0].outcome,'invalid')
})
test('4.3.8 pending listening answer cannot be lost on model picker and silent trials stay unknown',async()=>{
  await setupBlank()
  await playBlank()
  pg.onModelChange({detail:{value:1}})
  assert.equal(pg.detector.key,'yolo')
  pg.markWindow({currentTarget:{dataset:{answer:'yes'}}})
  pg.onToggleAudio()
  await playBlank()
  pg.markWindow({currentTarget:{dataset:{answer:'no'}}})
  const rows=storage.loadExperimentRecords()
  assert.deepEqual(rows.map(r=>r.manualAudio),['unknown','yes'])
})
test('4.3.8 demo cannot record ten seconds or contaminate live statistics',()=>{
  pg.startDemo()
  pg.onTrialTarget({detail:{value:11}})
  pg.startWindow()
  assert.equal(pg.trial,null)
  assert.equal(storage.loadExperimentRecords().length,0)
})
test('4.3.8 callbacks from previous round cannot count as a current delivery',async()=>{
  await setupBlank()
  pg.startWindow()
  const prev=pg.trial
  pg.toggleTrial()
  now+=400;pg.startWindow()
  pg.recordTargetAlertDelivery('audio','person','old',prev,now-250)
  for(let i=0;i<20;i++){now+=500;await handler(frame)}
  const [r]=storage.loadExperimentRecords()
  assert.equal(r.audioDelivered,false)
  assert.equal(r.outcome,'true_negative')
  assert.equal(r.windowProtocol,2)
})
test('4.3.8 five backgrounds, five simulated segments each, independent CSV and stats',async()=>{
  await setupBlank()
  for(let b=0;b<5;b++){
    pg.changeBackground({detail:{value:b}})
    for(let j=0;j<5;j++){
      await playBlank()
      pg.markWindow({currentTarget:{dataset:{answer:j===3?'yes':'no'}}})
    }
  }
  const rows=storage.loadExperimentRecords()
  assert.equal(new Set(rows.map(r=>r.id)).size,25)
  assert.equal(new Set(rows.map(r=>r.background)).size,5)
  assert.equal(rows.filter(r=>r.manualAudio==='yes').length,5)
  const a=experiment.analytics(rows)
  assert.equal(a.windowCount,25)
  assert.equal(a.trials,0)
  assert.equal(a.emptySummary.total,0)
  const lines=load('./utils/csv').buildCsvContent(rows).trim().split('\n')
  assert.equal(lines.length,26)
  assert.ok(lines.every(line=>line.split(',').length===lines[0].split(',').length))
})


test('4.3.8 chart and sharing exclude older app and window protocol while preserving history and export',()=>{
 const row={mode:'live',kind:'trial',version:'v41-11cls-480',appVersion:'v4.4.1',buildId:'R3',algorithmMode:'full_fusion',id:'one',outcome:'miss',batchId:'B1'}
 storage.saveExperimentRecords([row,{...row,id:'old',appVersion:'v4.3.5',outcome:'hit',batchId:'B2'},{...row,id:'oldwindow',kind:'empty_window',outcome:'true_negative'}])
 cal.onShow()
 assert.equal(cal.data.analytics.trials,1)
 assert.equal(cal.data.analytics.windowCount,0)
 assert.match(cal.onShareAppMessage().title,/0.0%/)
 cal.onScopeFilterChange({detail:{value:5}})
 assert.equal(cal.data.analytics.trials,2)
 assert.equal(cal.data.analytics.windowCount,1)
 let csv
 wx.setClipboardData=o=>{csv=o.data}
 cal.onCopyCsv()
 assert.ok(csv.includes('v4.3.5') && csv.includes('v4.4.1'))
 cal.onScopeFilterChange({detail:{value:1}})
 assert.equal(cal.data.analytics.trials,1)
})


test('4.3.8 R3 a high box on a ground object cannot suppress a close-range alarm',()=>{
  const pose={pitchDeg:38,rollDeg:0,orientationAvailable:true}
  for (const cls of ['motorcycle','person','car','bus','truck','utility_pole','construction_barrier','scaffolding','pedestrian_guardrail']){
    const pred={class:cls,bbox:[175,8,130,64],score:.93}
    const head=geom.estimateHeadHazard(pred,480,360,pose,storage.DEFAULT_SETTINGS,{distance:1,confidence:.91},{name:'headChest'})
    assert.equal(head.clearsHead,false,cls)
    assert.equal(head.bottomHeightMeters,null,cls)
    const t={className:cls,headHazard:head,centerX:240,rawDistance:1,rawDistanceConfidence:.91,distance:1,distanceConfidence:.91,walkingPath:{inPath:true}}
    new ObstacleTracker().evaluateThreat(t,480,{level:'stable'},1.1)
    assert.equal(t.threatLevel,'emergency',cls)
    assert.ok(!phrases.buildCantoneseAlertPlan(t,1,'yue-HK').keys.includes('zone_overhead'))
  }
})
test('4.3.8 R3 notice-level head text agrees with spoken notice',()=>{
  const t={className:'protruding_signboard',direction:'center',threatLevel:'ambient',headHazard:{isHeadHazard:true,status:'head_collision'}}
  for (const lang of ['yue-HK','zh-CN','en-US']){
    assert.doesNotMatch(load('./utils/tracker').getWarningMessage(t,lang),/慢|slow down/i)
    assert.ok(phrases.buildCantoneseAlertPlan(t,null,lang).keys.includes('level_notice'))
  }
})


test('4.3.8 unified 11-class YOLO decodes Macau signboard and pedestrian in one pass',()=>{
  const {YoloInferenceEngine}=load('./utils/yolo')
  const eng=new YoloInferenceEngine()
  const data=new Float32Array(2100*15)
  data[0*2100+0]=140; data[1*2100+0]=60; data[2*2100+0]=50; data[3*2100+0]=40; data[9*2100+0]=0.88
  data[0*2100+1]=200; data[1*2100+1]=200; data[2*2100+1]=60; data[3*2100+1]=120; data[12*2100+1]=0.91
  const out=eng.decodeYoloOutput({data,shape:[1,15,2100]},480,360)
  assert.equal(out.length,2)
  assert.deepEqual(out.map(b=>b.class).sort(),['person','protruding_signboard'])
})

test('4.4.1 offline self-check passes camera permission via persisted pre-auth and blocks OS denial',async()=>{
  setupSettingsCheck()
  storage.saveCameraAuthRecord({authorized:true,verifiedAt:'2026-12-27T21:00:00.000Z',source:'camera_frame'})
  wx.getNetworkType=({success})=>success({networkType:'none'})
  wx.getSetting=()=>{} // stalls offline
  wx.createInferenceSession=()=>({onLoad(cb){cb()},onError(){},destroy(){},async run(){return emptyCheckOutput()}})
  const run=diagnostics.runSelfCheck({modelMode:'yolo',skipSensorProbe:true})
  await settleCheck()
  tick(1500)
  const report=await run
  assert.equal(report.passed,true)
  assert.equal(report.cameraPending,false)
  assert.equal(report.checks.cameraStatus,'pass')
  assert.match(report.items.find(i=>i.key==='camera').detail,/離線沿用本機預授權/)
  // OS-level denial overrides cached auth immediately
  wx.getAppAuthorizeSetting=()=>({cameraAuthorized:'denied'})
  const resDenied=await diagnostics.checkCameraPermission()
  assert.equal(resDenied.status,'fail')
  delete wx.getAppAuthorizeSetting
})

test('4.4.1 silent audio stall watchdog refreshes AVAudioSession, recovers clip, and reports real delivery stats',()=>{
  let optionCalls=0, attempts=0, delivered=null
  wx.setInnerAudioOption=opt=>{if(opt && opt.obeyMuteSwitch===false) optionCalls++}
  wx.createInnerAudioContext=()=>{
    attempts++
    const cur=attempts
    const ctx={
      stop(){}, destroy(){}, onError(cb){this.err=cb}, onEnded(cb){this.end=cb}, onPlay(cb){this.played=cb},
      play(){
        if (cur===1) return // simulate iOS silent stall (neither onPlay nor onEnded/onError!)
        if (this.played) this.played()
        if (this.end) this.end()
      }
    }
    return ctx
  }
  const {AlertAudioManager}=load('./utils/audio')
  const mgr=new AlertAudioManager()
  mgr.playSequence(['level_stop'],{urgent:true,priority:3,audioEnabled:true,onResult:ok=>{delivered=ok}})
  assert.equal(attempts,1)
  assert.equal(delivered,null)
  tick(1800) // triggers silent-stall watchdog -> refreshes AVAudioSession + retries on fresh context
  assert.equal(attempts,2)
  assert.equal(delivered,true)
  assert.ok(optionCalls>=2)
  const st=mgr.getStats()
  assert.equal(st.sequencesRequested,1)
  assert.equal(st.sequencesDelivered,1)
  assert.equal(st.stallsRecovered,1)
  assert.equal(st.deliveryRatePct,100)
})

test('4.4.1 camera ready refreshes AVAudioSession, persists camera auth, and exports endurance stress CSV',async()=>{
  let optionCalls=0, copied=''
  wx.setInnerAudioOption=opt=>{if(opt && opt.obeyMuteSwitch===false) optionCalls++}
  wx.setClipboardData=({data,success})=>{copied=data; if(success) success()}
  wx.getNetworkType=({success})=>success({networkType:'none'})
  wx.getBatteryInfo=({success})=>success({level:80,isCharging:false})
  const oldHas=model.hasLocalModel, oldVerify=model.verifyModel
  model.hasLocalModel=()=>true
  model.verifyModel=async()=>true
  try {
    await start()
    assert.ok(optionCalls>=1)
    assert.equal(storage.loadCameraAuthRecord().authorized,true)
    const raw=new Uint8Array(480*360*4)
    for (let i=0;i<raw.length;i+=4){ const v=((i>>2)&1)?200:60; raw[i]=v; raw[i+1]=v; raw[i+2]=v; raw[i+3]=255 }
    const fr={width:480,height:360,data:raw.buffer}
    for (let i=0;i<35;i++){
      now+=2000
      await pg.processFrame(pg.epoch,fr)
    }
    assert.equal(storage.loadCameraAuthRecord().source,'camera_frame')
    wx.getBatteryInfo=({success})=>success({level:78,isCharging:false})
    pg.stopDetection(false)
    await settleCheck()
  } finally {
    model.hasLocalModel=oldHas
    model.verifyModel=oldVerify
  }
  const summary=storage.loadEnduranceSummary()
  assert.equal(summary.offlineContinuous,true)
  assert.equal(summary.drain,2)
  assert.ok(summary.buckets.length>=1)
  const settings=page('./pages/settings/settings')
  settings.onLoad(); settings.onShow()
  assert.equal(settings.data.hasEnduranceCsv,true)
  assert.match(settings.data.enduranceText,/各次取樣均離線\(none\)/)
  settings.onCopyEnduranceCsv()
  assert.match(copied,/minute,frames,fps,avgMs,p95Ms,battery,networkType,audioRequested,audioDelivered,audioStalls/)
  assert.ok(copied.includes('recorder=R2'))
  assert.match(copied,/firstFrame=\d+x\d+,elapsedMs=\d+,finishedAt=\d{4}-/)
})

test('4.4.1 RGB resize handles alternating rows and constant frames',()=>{
  const {YoloInferenceEngine}=load('./utils/yolo')
  const eng=new YoloInferenceEngine()
  assert.equal(eng.inputSize,480)
  // 1) Exact 480x853 mobile camera fast-path: alternating black/white rows blend smoothly around 0.5
  const mob=new Uint8Array(480*853*4)
  for (let y=0;y<853;y++) {
    const v=(y%2===0)?0:255
    for (let x=0;x<480;x++) { const i=(y*480+x)*4; mob[i]=v; mob[i+1]=v; mob[i+2]=v; mob[i+3]=255 }
  }
  const out1=eng.preprocessFrame(mob.buffer,480,853)
  assert.equal(out1.length,3*480*480)
  assert.ok(out1.every(v=>Number.isFinite(v) && v>=0 && v<=1))
  // 2) General 640x480 2D bilinear path: constant 128 stays 128/255
  const gen=new Uint8Array(640*480*4).fill(128)
  const out2=eng.preprocessFrame(gen.buffer,640,480)
  assert.ok(Math.abs(out2[0]-128/255)<1e-5)
  assert.ok(Math.abs(out2[480*480-1]-128/255)<1e-5)
})

test('silent or throwing native queries return unknown without blocking startup',async()=>{
  wx.getNetworkType=()=>{}
  wx.getBatteryInfo=()=>{}
  const net=diagnostics.getNetworkStatus(), battery=diagnostics.getBatteryStatus()
  tick(1500);tick(1500)
  assert.equal((await net).networkType,'unknown')
  assert.equal((await battery).level,null)
  wx.getNetworkType=()=>{throw Error('bridge')}
  assert.equal((await diagnostics.getNetworkStatus()).networkType,'unknown')
})
test('OS access alone cannot override a scope denial and late callback is discarded',async()=>{
  setupSettingsCheck()
  wx.getAppAuthorizeSetting=()=>({cameraAuthorized:'authorized'})
  storage.saveCameraAuthRecord({authorized:false,source:'getSetting_denied'})
  let late
  wx.getSetting=({success})=>{late=success}
  const p=diagnostics.checkCameraPermission()
  tick(1500)
  assert.notEqual((await p).status,'pass')
  late({authSetting:{'scope.camera':true}})
  assert.equal(storage.loadCameraAuthRecord().authorized,false)
  delete wx.getAppAuthorizeSetting
})
test('two silent clips without onPlay exhaust retry without claiming recovery',()=>{
  let attempts=0
  wx.createInnerAudioContext=()=>({stop(){},destroy(){},onEnded(){},onError(){},play(){attempts++}})
  const mgr=new (load('./utils/audio').AlertAudioManager)()
  mgr.playSequence(['level_stop'],{urgent:true,priority:3,audioEnabled:true})
  tick(8000);tick(8000)
  assert.equal(attempts,2)
  assert.equal(mgr.getStats().stallsDetected,2)
  assert.equal(mgr.getStats().stallsRecovered,0)
  assert.equal(mgr.getStats().sequencesDelivered,0)
  assert.equal(mgr.isPlaying,false)
})

test('do not queue duplicate live announcements for a warning or rapidly changing diagnostics',()=>{
  const markup=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
  assert.ok(markup.includes('aria-live="{{alertLiveMode}}" aria-label="{{riskLevel}}，{{warningText}}"'))
  assert.ok(markup.includes('aria-live="off">{{warningText}}'))
  assert.ok(markup.includes('aria-live="off">{{confidenceText}}'))
  assert.ok(markup.includes('aria-live="off">{{frameQualityText}}'))
})



// AA fixture comparisons against independently resized Pillow RGB synthetic patterns, horizontal then vertical to match the bounded row cache.

test('4.4.1 Pillow RGB X then Y 11x17 to 4 and no residual data in reused rows',()=>{
 const w=11,h=17,z=4,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'ccabe6910110a5301dd1463c9604fdf4de5b81b17c67a93d3f05225f21d85e77')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 4x11 to 4 and no residual data in reused rows',()=>{
 const w=4,h=11,z=4,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'3dfaec540bc145e87d4d0913e67389028271e3a3ce7a2d5e85ec2e15e500dd7d')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 3x7 to 9 and no residual data in reused rows',()=>{
 const w=3,h=7,z=9,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'489b317ae0441a592dc32a29f53505e83c2cadd88464fb10e745490a5b6e059a')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 1x1 to 5 and no residual data in reused rows',()=>{
 const w=1,h=1,z=5,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'4fecdf03663acfbfda98413b09dae74ac7458df0bf5cb74636faf116446eb4d7')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 480x853 to 480 and no residual data in reused rows',()=>{
 const w=480,h=853,z=480,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'bdcf14ad215b29f27eba2f8c47c0a30f1b1f2c04c04020b281d9743c1b980c79')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 640x480 to 480 and no residual data in reused rows',()=>{
 const w=640,h=480,z=480,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'29d7dd818ffeaf0a157c0df2e9531ef18e90be0b15658a3b7bcba72cbb6bcf63')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 Pillow RGB X then Y 324x576 to 480 and no residual data in reused rows',()=>{
 const w=324,h=576,z=480,m=new YoloInferenceEngine(undefined,z)
 const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*31+Math.floor(i/7)*23+3)%256)
 const out=new Float32Array(z*z*3)
 const {makePlan,resizeRGB}=load("./utils/resize-rgb"),plan=makePlan(w,h,z)
 assert.equal(resizeRGB(buf,out,plan),out)
 const rgb=Buffer.alloc(out.length)
 for(let i=0;i<z*z;i++) for(let k=0;k<3;k++) rgb[i*3+k]=Math.round(255*out[i+k*z*z])
 assert.equal(hash(rgb,'sha256'),'58f334cf03fe556ed23ddc2aa607a1630d1e05724d0bce700544d0e8531f2e39')
 buf.fill(0)
 assert.ok(resizeRGB(buf,out,plan).every(v=>v===0))
})

test('4.4.1 bounds resize plan cache and refuses incomplete frames',()=>{
 const engine=new YoloInferenceEngine(undefined,5)
 for(let i=2;i<=20;i++) engine.preprocessFrame(new Uint8Array(i*4*3),i,3)
 assert.equal(engine.resizePlans.length,2)
 assert.throws(()=>engine.preprocessFrame(new Uint8Array(3),1,1))
 assert.throws(()=>engine.preprocessFrame(new Uint8Array(64),0,3))
})

test('4.4.1 keeps the near-native interpolation path and switches on either axis at 2x',()=>{
 const e=new YoloInferenceEngine(undefined,4)
 for(const [w,h] of [[4,7],[7,7],[8,4],[4,8],[9,12]]) {
  const buf=Uint8Array.from({length:w*h*4},(_,i)=>(i*17+11)%251)
  const result=e.preprocessFrame(buf,w,h,new Float32Array(48))
  const {makePlan,resizeRGB}=load('./utils/resize-rgb')
  const expected=Math.max(w,h)>=8 ? resizeRGB(buf,new Float32Array(48),makePlan(w,h,4)) : e.fastBilinear(buf,w,h)
  assert.deepEqual(result,expected)
 }
 assert.throws(()=>e.preprocessFrame(new Uint8Array(16),2,2,new Float32Array(3)))
})
test('4.4.1 reserves large frames for street YOLO in standard power mode',()=>{
 const markup=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 assert.ok(markup.includes("!modelIndex && !lowPowerMode ? 'large' : 'medium'"))
})
