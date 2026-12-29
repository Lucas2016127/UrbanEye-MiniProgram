const {APP_VERSION,LANGUAGES,ALGORITHM_MODES,MODEL_CONFIG,THRESHOLDS,getClassLabel} = require('../../utils/constants')
const storage = require('../../utils/storage')
const geometry = require('../../utils/geometry')
const {ObstacleTracker, getReliableThreatDistance, isThreatDistanceUncertain,
  getThreatDetailText, getWarningMessage, getDirectionText, getAlertLabel} = require('../../utils/tracker')
const {detectors,getDetector} = require('../../utils/detectors')
const {HeadScan,pairedResult} = require('../../utils/head-scan')
const {ExpansionMonitor} = require('../../utils/expansion')
const {AlertAudioManager} = require('../../utils/audio')
const {buildCantoneseAlertPlan, isTrackHeadRisk, ensureLanguagePack, distanceWords} = require('../../utils/phrases')
const diagnostics = require('../../utils/diagnostics')
const {FrameQualityMonitor, AdaptivePerfController} = require('../../utils/frame-quality')
const {stages,demoFrame,drawStreet} = require('../../utils/demo')
const experiment = require('../../utils/experiment')
const kimi = require('../../utils/kimi')

const empty = {
  detectObject:'—', distanceText:'—', distanceSourceText:'等待目標', directionText:'—',
  canCapture:false, headHazardText:'', confidenceText:'', ttcText:'', pathText:'', riskScoreText:''
}
const idle = Object.assign({},empty,{
  started:false, demoMode:false, cameraMounted:false, cameraId:0, scanText:'', statusText:'待機', riskLevel:'尚未開始',
  riskCardClass:'', alertLiveMode:'polite', warningText:'按「開始偵測」使用後置鏡頭。', fpsText:'—', pitchText:'—',
  stabilityText:'—', frameQualityText:'正常', perfText:'', motionSensorDegraded:false, kimiBusy:false, kimiResult:'',
  audioFailed:false, hapticsFailed:false, showPermissions:false, step:0, trialActive:false, trialText:'', trialReady:false, pendingWindow:''
})

Page({
  data:Object.assign({},idle,{
    backgrounds:['白牆','空地','窗戶','冷氣機外牆','螢幕'], backgroundIndex:0,
    appVersion:APP_VERSION,
    modelNames:detectors.map(d=>d.name), modelIndex:0, modelName:detectors[0].name,
    trialNames:MODEL_CONFIG.classNames.map(c=>getClassLabel(c)).concat('空景對照'), trialIndex:0,
    languageNames:LANGUAGES.map(l=>l.name), languageIndex:0, previewEnabled:true, logs:[],
    engineStatusText:'', algorithmLabel:'完整融合', lowPowerMode:false, headScanEnabled:false, fullScanReady:false, enduranceText:'',
    offlineMode:false, networkText:'', audioEnabled:true, hapticsEnabled:true, recording:false
  }),

  onLoad() {
    this.app=getApp()
    this.audio=new AlertAudioManager(channel=>{
      const key=channel==='audio'?'audioFailed':'hapticsFailed'
      if (!this.data.started || this.data[key]) return
      this.setData({[key]:true})
      this.addLog(channel==='audio'?'語音提示播放失敗，請檢查裝置。':'震動提示未能送出，請檢查裝置。')
    })
    this.tracker=new ObstacleTracker()
    this.detector=getDetector(this.app.globalData.settings.modelMode)
    this.yolo=this.detector.create()
    this.frameQuality=new FrameQualityMonitor()
    this.perf=new AdaptivePerfController()
    this.epoch=0
    this.motionStartSeq=0
    this.pitchSamples=[]
    this.latencies=[]
    this.lastTapTime=0
    this.kimiLastRequest=0
    this.lastShakePromptAt=0
    this.lastQualityPromptAt=0
    this.lastFrameQuality={state:'ok',meanLuma:128}
  },
  onReady() { this.initOverlayCanvas() },
  getEffectivePreviewEnabled(demo=false) {
    if (demo) return true
    const s=(this.app && this.app.globalData && this.app.globalData.settings) || storage.DEFAULT_SETTINGS
    return s.lowPowerMode ? false : Boolean(s.previewEnabled)
  },
  selectDetector(mode) {
    const detector=getDetector(mode)
    const changed=this.detector!==detector
    if (changed) {
      this.yolo.destroy()
      this.detector=detector
      this.yolo=detector.create()
    }
    const cached=detector.store.hasLocalModel()
    this.setData({
      modelIndex:detectors.indexOf(detector), modelName:detector.name,
      trialNames:detector.classes.map(c=>getClassLabel(c)).concat('空景對照'),
      trialIndex:changed?0:this.data.trialIndex,
      engineStatusText:cached?'模型已快取 · '+detector.name:'首次啟動會載入模型分包',
      networkText:this.data.offlineMode?(cached?'離線就緒':'離線（未快取）'):this.data.networkText
    })
  },
  onModelChange(e) {
    const next=detectors[Number(e.detail.value)]
    if (this.data.pendingWindow || !next || next===this.detector || this.data.demoMode || this.kimiPhotoActive || this.trial) return
    const restart=this.data.started || !!this.modelRestart
    this.stopDetection(false)
    this.app.updateSettings({modelMode:next.key})
    this.selectDetector(next.key)
    this.addLog('已切換至'+next.name)
    if (restart) {
      const epoch=this.epoch
      this.modelRestart=setTimeout(()=>{
        this.modelRestart=null
        if (this.epoch===epoch && !this.data.started) this.startDetection()
      },150)
    }
  },
  onShow() {
    const s=storage.loadSettings()
    this.app.globalData.settings=s
    this.selectDetector(s.modelMode)
    const algo=ALGORITHM_MODES.find(m=>m.key===s.algorithmMode)||ALGORITHM_MODES[0]
    const headScanEnabled=s.headScanEnabled===true
    const fullScanReady=(s.algorithmMode||'full_fusion')==='full_fusion' && !s.lowPowerMode && headScanEnabled
    ensureLanguagePack(s.speechLanguage)
    this.setData({
      languageIndex:Math.max(0,LANGUAGES.findIndex(l=>l.key===s.speechLanguage)),
      previewEnabled:this.getEffectivePreviewEnabled(false), audioEnabled:s.audioEnabled, hapticsEnabled:s.hapticsEnabled,
      lowPowerMode:!!s.lowPowerMode, headScanEnabled, fullScanReady, algorithmLabel:algo.short,
      recording:!!s.recordEnabled,
      logs:this.app.globalData.logs.slice(0,8)
    })
    diagnostics.getNetworkStatus().then(net=>{
      const hasModel=this.detector.store.hasLocalModel()
      this.setData({
        offlineMode:net.isOffline,
        networkText:net.isOffline ? (hasModel?'離線就緒':'離線（未快取）') : '在線'
      })
    })
  },
  onHide() { this.stopDetection(false) },
  onUnload() { this.stopDetection(false); this.audio.destroy() },
  active(id) { return id===this.epoch && this.data.started },
  addLog(msg) {
    this.app.addLog((this.data.demoMode?'[示範] ':'')+msg)
    this.setData({logs:this.app.globalData.logs.slice(0,8)})
  },
  onLanguageChange(e) {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const idx=Number(e.detail.value)
    const lang=LANGUAGES[idx].key
    this.app.updateSettings({speechLanguage:lang})
    this.setData({languageIndex:idx})
    ensureLanguagePack(lang).then(ok=>{
      if (ok && this.data.audioEnabled && !this.trial) {
        this.audio.playSequence(['state_start'],{urgent:true,priority:2,audioEnabled:true,language:lang,dedupeKey:'lang-'+lang})
      }
    })
  },
  onTogglePreview() {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const previewEnabled=!this.data.previewEnabled
    const patch=previewEnabled ? {previewEnabled, lowPowerMode:false} : {previewEnabled}
    this.app.updateSettings(patch)
    this.setData(Object.assign({previewEnabled}, previewEnabled?{lowPowerMode:false}:{}))
    this.audio.triggerStateFeedback(previewEnabled?'start':'stop',this.data.hapticsEnabled)
    this.clearCanvas()
  },
  onToggleAudio() {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const audioEnabled=!this.data.audioEnabled
    const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
    this.app.updateSettings({audioEnabled})
    this.setData({audioEnabled})
    if (audioEnabled) {
      if (this.data.cameraMounted) this.rearmCameraSpeech()
      this.audio.playSequence(['state_start'],{urgent:true,priority:2,isSystemCue:true,audioEnabled:true,language:lang})
    } else this.audio.stop()
    this.audio.triggerStateFeedback(audioEnabled?'start':'stop',this.data.hapticsEnabled)
  },
  rearmCameraSpeech() {
    // When muted, a track may already have triggered vibration without speech.
    this.lastAlertRecord=null
    this.tracker.tracks.forEach(track=>{
      track.announcedLevel=null
      track.emergencyAlerted=false
      track.alertToken=null
    })
  },
  onToggleHaptics() {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const hapticsEnabled=!this.data.hapticsEnabled
    this.app.updateSettings({hapticsEnabled})
    this.setData({hapticsEnabled})
    if (hapticsEnabled) this.audio.triggerStateFeedback('start',true)
  },
  onTestPrompt() {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
    this.audio.playSequence(['dir_center','zone_head','obj_protruding_signboard',...distanceWords(1.7,lang),'level_slow'],{
      urgent:true, priority:2, audioEnabled:this.data.audioEnabled, language:lang, fallbackPrompt:'headHeightObstacle', dedupeKey:'test-dynamic'
    })
    this.audio.triggerHeadHazardVibration(this.data.hapticsEnabled)
    if (!this.data.audioEnabled && !this.data.hapticsEnabled) wx.showToast({title:'語音和震動均已關閉',icon:'none'})
  },
  onSpeakStatus() {
    if (this.trial && this.trial.window) this.finishWindow("手動播報或更改設定")
    const enabled=this.data.audioEnabled
    if (enabled && this.data.cameraMounted) this.audio.invalidateOutput()
    const haptics=this.data.hapticsEnabled
    const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
    if (this.expansionVisible && this.data.started) {
      this.audio.playSequence(['level_notice','dist_unknown'],{priority:1,audioEnabled:enabled,language:lang,dedupeKey:'upper-change'})
      return
    }
    if (!this.data.started) {
      this.audio.playSequence(['state_none'],{urgent:true,priority:2,audioEnabled:enabled,language:lang,fallbackPrompt:'detectionPaused',dedupeKey:'speak-idle'})
      this.audio.triggerStateFeedback('stop',haptics)
      return
    }
    if (this.lastFrameQuality && this.lastFrameQuality.state==='occluded') {
      this.audio.playSequence(['state_occluded'],{urgent:true,priority:3,audioEnabled:enabled,language:lang,dedupeKey:'speak-occluded'})
      this.audio.triggerStateFeedback('stop',haptics)
      return
    }
    if (this.lastMotion && this.lastMotion.level==='severe_shake') {
      this.audio.playSequence(['state_shaky'],{urgent:true,priority:2,audioEnabled:enabled,language:lang,dedupeKey:'speak-shaky'})
      this.audio.triggerStateFeedback('stop',haptics)
      return
    }
    const track=this.latest && this.latest.track
    if (track && track.confirmed) {
      const plan=buildCantoneseAlertPlan(track,getReliableThreatDistance(track),lang)
      if (plan) {
        this.audio.playSequence(plan.keys,{urgent:true,priority:3,audioEnabled:enabled,language:lang,fallbackPrompt:plan.fallbackPrompt,dedupeKey:'speak-status'})
        if (track.threatLevel==='emergency') this.audio.triggerEmergencyVibration(haptics)
        else if (plan.headRisk) this.audio.triggerHeadHazardVibration(haptics)
        else this.audio.triggerStateFeedback('start',haptics)
        return
      }
    }
    if (this.lastFrameQuality && this.lastFrameQuality.state==='low_light') {
      this.audio.playSequence(['state_low_light'],{urgent:true,priority:2,audioEnabled:enabled,language:lang,dedupeKey:'speak-lowlight'})
      this.audio.triggerStateFeedback('stop',haptics)
      return
    }
    if (this.motionSensorDegraded) {
      this.audio.playSequence(['level_notice','dist_unknown'],{urgent:true,priority:2,audioEnabled:enabled,language:lang,fallbackPrompt:'distanceUncertain',dedupeKey:'speak-degraded'})
      this.audio.triggerStateFeedback('stop',haptics)
      return
    }
    this.audio.playSequence(['state_none'],{urgent:true,priority:2,audioEnabled:enabled,language:lang,fallbackPrompt:'obstacleAhead',dedupeKey:'speak-none'})
    this.audio.triggerStateFeedback('stop',haptics)
  },
  openSettings() { wx.switchTab({url:'/pages/settings/settings'}) },
  onEnableFullScan() {
    this.app.updateSettings({algorithmMode:'full_fusion',lowPowerMode:false,headScanEnabled:true})
    const algo=ALGORITHM_MODES[0]
    this.setData({
      algorithmLabel:algo.short, lowPowerMode:false, headScanEnabled:true, fullScanReady:true,
      previewEnabled:this.getEffectivePreviewEnabled(false)
    })
    this.addLog('已切換至完整融合模式並啟用頭部補掃')
    wx.showToast({title:'已切換完整融合及補掃',icon:'success'})
  },
  openPermissions() { wx.openSetting({}) },
  onToggleDetection() {
    if (this.data.started) this.stopDetection(true)
    else return this.startDetection()
  },
  begin(demo) {
    const id=++this.epoch
    this.audio.stop()
    this.audio.resetStats()
    this.app.globalData.sample=null
    this.clearLatest()
    this.tracker.reset()
    this.frameQuality.reset()
    this.perf.reset()
    this.lastPrimary=null
    this.lastAlertRecord=null
    this.trial=null
    this.settlingTrials=new Map()
    this.trialSeq=0
    this.kimiPhotoActive=false
    this.kimiPhotoTimer=null
    this.frameSeq=0
    this.session=Date.now()+'-'+id
    this.pitchSamples=[]
    this.latencies=[]
    this.processedCount=0
    this.startNetworkType="unknown"
    this.enduranceBuckets=[]
    this.enduranceBucketFrames=0
    this.enduranceBucketLatencies=[]
    this.enduranceBucketStartedAt=Date.now()
    this.enduranceNetworkSeen=[]
    this.networkSamples=[]
    this.firstFrameShape=null
    this.headScan=new HeadScan()
    this.expansion=new ExpansionMonitor()
    this.lastPrimaryFromScan=false
    this.slowFrameStreak=0
    this.hasActiveHazard=false
    this.sessionStartedAt=Date.now()
    this.startBatteryLevel=null
    this.lastBatteryCheckAt=0
    if (!demo) {
      diagnostics.getBatteryStatus().then(b=>{
        if (this.active(id)) this.startBatteryLevel=b.level
      })
    }
    this.lastMotion={level:'stable',angularSpeedDegPerSec:0,shakeStdDevDeg:0,oscillating:false,available:false}
    this.lastFrameQuality={state:'ok',meanLuma:128}
    this.lastShakePromptAt=0
    this.lastQualityPromptAt=0
    this.pose={pitchDeg:0,rollDeg:0,orientationAvailable:false}
    this.lastPoseAt=0
    this.motionStartedAt=0
    this.poseGeneration=0
    this.gravity=null
    this.orientationPaused=false
    this.orientationPausedAt=0
    this.orientationInvalidSince=null
    this.lastMotionReconnectAt=0
    this.motionReconnectAttempts=0
    this.motionSensorDegraded=false
    this.lastTapTime=0
    this.lastInferenceAt=0
    this.nextFrameAfter=0
    this.stageTotals={frames:0,pre:0,infer:0,decode:0}
    this.frameTimes=[]
    this.lastSavedAt=0
    this.inferBusy=false
    this.recordFailed=false
    this.setData({recording:!!this.app.globalData.settings.recordEnabled})
    this.learnedHeights=demo?{}:storage.loadLearnedHeights()
    this.learnDirty=false
    this.lastLearnSave=0
    const lowPower=!!this.app.globalData.settings.lowPowerMode
    this.iosCamera=!demo && diagnostics.getDeviceSummary().platform.toLowerCase()==='ios'
    // Keep the 4.3.5 camera size on iOS, even if speech is toggled mid-session.
    const iosMedium=this.iosCamera
    const algo=ALGORITHM_MODES.find(m=>m.key===this.app.globalData.settings.algorithmMode)||ALGORITHM_MODES[0]
    if (!demo && typeof wx.setKeepScreenOn==='function') wx.setKeepScreenOn({keepScreenOn:true,fail(){}})
    this.setData(Object.assign({},idle,{started:true,demoMode:demo,iosMedium,lowPowerMode:lowPower,algorithmLabel:algo.short,
      previewEnabled:this.getEffectivePreviewEnabled(demo),
      engineStatusText:demo?'預設場景 · 不使用鏡頭':'正在檢查模型',statusText:demo?'模擬示範':'準備中',
      riskLevel:demo?'示範':'正在準備',warningText:demo?'以下為預設障礙物。':'尚未開始偵測，請稍候。'}))
    return id
  },
  async startDetection() {
    if (this.data.started) return
    const id=this.begin(false)
    const model=this.detector.store
    if (!this.yolo.isNativeSupported()) return this.fail(id,'此環境無法使用原生推論。請在真機開啟，或自行選擇示範。')
    const net=await diagnostics.getNetworkStatus()
    if (!this.active(id)) return
    this.startNetworkType=net.networkType
    this.setData({offlineMode:net.isOffline,networkText:net.isOffline?(model.hasLocalModel()?'離線就緒':'離線（未快取）'):(net.networkType==='unknown'?'網絡未明':'在線')})
    this.deadline=setTimeout(()=>this.fail(id,'載入逾時，請檢查網絡或在設定重新安裝模型。'),45000)
    try {
      if (!model.hasLocalModel()) {
        if (net.isOffline) return this.fail(id,'目前處於離線狀態。首次啟動需聯網下載模型分包，完成快取後即可完全離線使用。')
        this.setData({engineStatusText:'首次安裝模型 · 0%'})
        await model.installBundled(p=>{
          if (this.active(id)) this.setData({engineStatusText:'首次安裝模型 · '+p+'%'})
        })
      } else {
        await model.verifyModel()
        if (net.isOffline) this.addLog('離線模式：已通過本機模型 SHA-1 核對')
      }
      if (!this.active(id)) return
      this.setData({engineStatusText:'正在啟動 '+this.detector.name})
      await this.yolo.initNativeSession(()=>this.fail(id,'模型運行中斷，請重新啟動。'))
      if (!this.active(id)) return
      clearTimeout(this.deadline)
      this.deadline=setTimeout(()=>this.fail(id,'未收到鏡頭畫面，請檢查相機權限。',true),15000)
      this.setData({cameraMounted:true,cameraId:id,engineStatusText:'等待相機授權及首幀'})
    } catch(e) {
      const reason=e.message || e.errMsg || '無法啟動模型'
      if (diagnostics.isSimulatorLimit(reason)) {
        return this.fail(id,'微信模擬器不支援原生推論。請用手機掃描預覽碼測試，或在此使用「模擬示範」。')
      }
      this.fail(id,reason+' 可在「模型與設定」重新安裝。')
    }
  },
  onCameraReady(e) {
    const id=Number(e.currentTarget.dataset.run)
    if (!this.active(id) || !this.data.cameraMounted || this.frameListener) return
    try {
      storage.saveCameraAuthRecord({ authorized:true, verifiedAt:new Date().toISOString(), source:'camera_ready' })
      this.audio.beginCameraAudio(()=>{
        if (this.active(id) && this.data.audioEnabled) this.rearmCameraSpeech()
      },this.iosCamera)
      this.startDeviceMotion(id)
      this.cameraContext=wx.createCameraContext()
      let announced=false, firstFrame=true
      const streamReady=()=>{
        if (announced || !this.active(id)) return
        announced=true
        const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
        this.audio.playSequence(['state_start'],{urgent:false,priority:1,isSystemCue:true,audioEnabled:this.data.audioEnabled,language:lang,dedupeKey:'live-start'})
        this.audio.triggerStateFeedback('start',this.data.hapticsEnabled)
      }
      this.frameListener=this.cameraContext.onCameraFrame(frame=>{
        if (!this.active(id)) return
        if (firstFrame) {
          firstFrame=false
          if (!this.iosCamera) this.audio.invalidateOutput()
          streamReady()
        }
        return this.processFrame(id,frame)
      })
      this.frameListener.start({success:streamReady,fail:()=>this.fail(id,'無法讀取相機畫面。',true)})
    } catch (_) { this.fail(id,'無法啟動相機串流。',true) }
  },
  onCameraStop(e) {
    const id=Number(e.currentTarget.dataset.run)
    if (this.data.cameraMounted) this.fail(id,'鏡頭已暫停，偵測已停止。請先關閉系統提示，再按「開始偵測」。')
  },
  onCameraError(e) {
    const id=Number(e.currentTarget.dataset.run)
    const errMsg=(e && e.detail && e.detail.errMsg) || ''
    if (/auth|deny|denied|權限|权限/i.test(errMsg)) {
      storage.saveCameraAuthRecord({ authorized:false, verifiedAt:new Date().toISOString(), source:'camera_error' })
    }
    if (this.data.cameraMounted) this.fail(id,'鏡頭已中斷，請檢查相機權限後重試。',true)
  },
  async processFrame(id,frame) {
    const now=Date.now()
    const minInterval=this.perf.intervalMs || THRESHOLDS.PERF_MIN_INTERVAL_MS
    if (!this.active(id) || this.inferBusy || this.kimiPhotoActive ||
        now<this.nextFrameAfter || now-this.lastInferenceAt<minInterval) return
    this.audio.checkCameraInterruption(now)
    this.inferBusy=true
    this.lastInferenceAt=now
    const pose=Object.assign({},this.pose)
    if (!this.lastPoseAt || now-this.lastPoseAt>1500) pose.orientationAvailable=false
    if (!pose.orientationAvailable) { pose.pitchDeg=0; pose.rollDeg=0 }
    this.checkMotionSensorHealth(id,now,pose)
    if (this.orientationPaused) {
      // Orientation paused: keep stream alive but DO NOT run inference or pollute FPS/latency stats.
      if (!this.kimiPhotoActive) {
        clearTimeout(this.deadline)
        this.deadline=setTimeout(()=>this.fail(id,'鏡頭畫面或推論已中斷，請重新啟動。'),THRESHOLDS.STEADY_WATCHDOG_MS)
      }
      this.inferBusy=false
      return
    }
    const poseGeneration=this.poseGeneration

    // Items 17 & 18: Fast frame brightness & lens occlusion check
    const fq=this.frameQuality.update(frame.data,frame.width,frame.height)
    const wasOccluded=this.lastFrameQuality && this.lastFrameQuality.state==='occluded'
    this.lastFrameQuality=fq
    if (fq.state==='occluded') {
      if (!this.kimiPhotoActive) {
        clearTimeout(this.deadline)
        this.deadline=setTimeout(()=>this.fail(id,'鏡頭畫面或推論已中斷，請重新啟動。'),THRESHOLDS.STEADY_WATCHDOG_MS)
      }
      this.invalidateActiveTrial('鏡頭被遮擋',now)
      this.frameTimes=[]
      this.clearCanvas()
      this.clearLatest()
      this.tracker.reset()
      this.hasActiveHazard=false
      const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
      if (now-this.lastQualityPromptAt>=6000) {
        this.lastQualityPromptAt=now
        this.audio.playSequence(['state_occluded'],{urgent:true,priority:3,audioEnabled:this.data.audioEnabled,language:lang,dedupeKey:'lens-occluded'})
        this.audio.triggerStateFeedback('stop',this.data.hapticsEnabled)
        this.addLog('鏡頭偵測到遮擋（亮度均勻且無邊緣紋理）')
      }
      this.setData(Object.assign({},empty,{
        trialReady:false, statusText:'鏡頭遮擋', frameQualityText:'鏡頭被遮擋',
        riskLevel:'請檢查鏡頭', riskCardClass:'risk-warning', alertLiveMode:'assertive',
        warningText:'鏡頭可能被衣物或手指遮擋，移開後自動恢復偵測。'
      }))
      this.inferBusy=false
      return
    }
    if (wasOccluded && fq.state!=='occluded') {
      this.frameTimes=[]
    }
    if (fq.state==='low_light' && now-this.lastQualityPromptAt>=12000) {
      const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
      this.lastQualityPromptAt=now
      this.audio.playSequence(['state_low_light'],{urgent:false,priority:1,audioEnabled:this.data.audioEnabled,language:lang,dedupeKey:'low-light'})
      this.addLog(`環境光線不足（亮度 ${fq.meanLuma}），辨識能力下降`)
    }

    // Unified in-flight watchdog matches cold-start (4.8s) vs steady-state (2.5s) limit so a 3s cold start is never prematurely killed.
    const isColdStart=this.processedCount<2
    const slowLimit=isColdStart?THRESHOLDS.COLD_START_INFERENCE_LIMIT_MS:THRESHOLDS.STEADY_INFERENCE_LIMIT_MS
    const hardLimit=isColdStart?THRESHOLDS.COLD_START_HARD_LIMIT_MS:THRESHOLDS.STEADY_WATCHDOG_MS
    const inFlightWatchdogMs=isColdStart?THRESHOLDS.COLD_START_WATCHDOG_MS:THRESHOLDS.STEADY_WATCHDOG_MS
    clearTimeout(this.deadline)
    this.deadline=setTimeout(()=>this.fail(id,'鏡頭畫面或推論已中斷，請重新啟動。'),inFlightWatchdogMs)

    try {
      const scanner=this.headScan
      const settings=this.app.globalData.settings
      const motion=geometry.analyzeMotionStability(this.pitchSamples,now)
      const stable=motion.level==='stable' && !motion.oscillating
      const upper=this.expansion.observe(frame,now,settings.expansionEnabled && !settings.lowPowerMode &&
        settings.algorithmMode==='full_fusion' && !this.trial && !isColdStart &&
        fq.state==='ok' && fq.rawStatus==='ok' && stable && motion.available &&
        pose.orientationAvailable && Math.abs(pose.pitchDeg)<25 && Math.abs(pose.rollDeg)<25)
      const plan=this.detector.key==='coco'?{state:'off',text:''}:scanner.prepare(frame,pose,settings,now,{
        warming:isColdStart,busy:this.hasActiveHazard && !this.lastPrimaryFromScan && (!this.trial || now<this.trial.due),
        lowLight:fq.state!=='ok' || fq.rawStatus!=='ok',shaking:!stable,
        slow:this.latencies.length>0 && this.latencies[this.latencies.length-1]>180,
        sampling:!!this.trial && !this.trial.window && now>=this.trial.due
      })
      const full=await this.yolo.runNativeFrame(frame.data,frame.width,frame.height)
      const fullEnd=Date.now()
      if (!this.active(id) || this.orientationPaused || poseGeneration!==this.poseGeneration) return
      let scan=plan
      if (plan.state==='ready') {
        scan=this.kimiPhotoActive?{state:'photo',text:'照片分析中'}:await scanner.run(this.yolo,full,plan,now)
      }
      const results=scan.predictions || full
      if (!this.active(id)) return
      const end=Date.now()
      const scanTimedOutOrFailed=Boolean(scan && (scan.state==='timeout' || scan.state==='error'))
      const elapsed=scanTimedOutOrFailed ? Math.max(0,fullEnd-now) : Math.max(0,end-now)
      // Do NOT re-arm the 2.5s frame watchdog if Kimi takePhoto started while this inference was in flight!
      if (!this.kimiPhotoActive) {
        clearTimeout(this.deadline)
        this.deadline=setTimeout(()=>this.fail(id,'鏡頭畫面或推論已中斷，請重新啟動。'),THRESHOLDS.STEADY_WATCHDOG_MS)
      }
      // If orientation pause activated mid-inference, discard result without polluting perf stats.
      if (this.orientationPaused || poseGeneration!==this.poseGeneration) return
      if (elapsed>slowLimit) {
        this.slowFrameStreak++
        if (elapsed>hardLimit || this.slowFrameStreak>=2) return this.fail(id,'畫面處理延遲過高，已停止偵測。')
      } else {
        this.slowFrameStreak=0
      }
      this.processedCount++
      const tm=this.yolo.lastTiming
      if (this.detector.key==='yolo' && tm && [tm.preprocessMs,tm.inferMs,tm.decodeMs].every(Number.isFinite)) {
        this.stageTotals.frames++
        this.stageTotals.pre+=tm.preprocessMs
        this.stageTotals.infer+=tm.inferMs
        this.stageTotals.decode+=tm.decodeMs
      }
      this.frameTimes.push(end)
      if (this.frameTimes.length>20) this.frameTimes.shift()
      this.latencies.push(elapsed)
      if (this.latencies.length>30) this.latencies.shift()
      // Sample per-minute endurance bucket for 10+ min walking stress test (FPS curve, latency, battery, network, audio)
      if (!this.data.demoMode && Array.isArray(this.enduranceBuckets)) {
        this.enduranceBucketFrames++
        this.enduranceBucketLatencies.push(elapsed)
        const bucketMs=end-this.enduranceBucketStartedAt
        if (bucketMs>=60000 && this.enduranceBuckets.length<60) {
          const bFrames=this.enduranceBucketFrames
          const bLats=this.enduranceBucketLatencies.slice()
          const bFps=Math.round((bFrames*10000)/Math.max(1,bucketMs))/10
          const bAvg=Math.round(bLats.reduce((a,b)=>a+b,0)/Math.max(1,bLats.length))
          const bP95=diagnostics.percentile(bLats,0.95)
          const bMin=this.enduranceBuckets.length+1
          const bAudio=this.audio.getStats()
          this.enduranceBucketFrames=0
          this.enduranceBucketLatencies=[]
          this.enduranceBucketStartedAt=end
          const entry={
            minute:bMin, frames:bFrames, fps:bFps, avgMs:bAvg, p95Ms:bP95,
            battery:null, networkType:null,
            audioRequested:bAudio.sequencesRequested, audioDelivered:bAudio.sequencesDelivered,
            audioStalls:bAudio.stallsDetected
          }
          this.enduranceBuckets.push(entry)
          const seen=this.enduranceNetworkSeen
          this.networkSamples.push(Promise.all([diagnostics.getBatteryStatus(), diagnostics.getNetworkStatus()]).then(([b, net])=>{
            entry.battery=b.level
            entry.networkType=net.networkType
            if (seen.indexOf(net.networkType)<0) seen.push(net.networkType)
          }).catch(()=>{ seen.push('unknown') }))
        }
      }
      const avgMs=Math.round(this.latencies.reduce((a,b)=>a+b,0)/this.latencies.length)
      const p95Ms=diagnostics.percentile(this.latencies,0.95)
      const fps=this.frameTimes.length>1 ? (this.frameTimes.length-1)*1000/(end-this.frameTimes[0]) : null
      const lowPower=!!this.app.globalData.settings.lowPowerMode
      const perfState=this.perf.record(elapsed,this.hasActiveHazard,lowPower)
      this.handleResults(results,frame.width,frame.height,now,pose,{
        ms:elapsed, avgMs, p95Ms, fps, scan, upper, perfTier:perfState.tier, perfLabel:perfState.label, perfIntervalMs:perfState.intervalMs,
        algorithmMode:this.app.globalData.settings.algorithmMode||'full_fusion',
        batchId:this.app.globalData.settings.currentBatchId||'B1'
      },fq)
      if (this.processedCount===1 && this.active(id) && !this.data.demoMode) {
        this.firstFrameShape=frame.width+'x'+frame.height
        storage.saveCameraAuthRecord({ authorized:true, verifiedAt:new Date().toISOString(), source:'camera_frame', width:frame.width, height:frame.height })
        const log=APP_VERSION+' '+this.detector.name+' 鏡頭首幀推論完成 · '+frame.width+'×'+frame.height
        const before=this.startNetworkType
        if (Array.isArray(this.enduranceNetworkSeen) && this.enduranceNetworkSeen.indexOf(before)<0) this.enduranceNetworkSeen.push(before)
        this.addLog(log+' · 啟動網絡 '+before)
        const seen=this.enduranceNetworkSeen
        this.networkSamples.push(diagnostics.getNetworkStatus().then(net=>{
          if (seen.indexOf(net.networkType)<0) seen.push(net.networkType)
          if(this.active(id) && !this.data.demoMode) this.addLog('首幀後網絡 '+net.networkType+' · 啟動時 '+before)
        }).catch(()=>{ seen.push('unknown') }))
      }
    } catch(e) { this.fail(id,'影像處理失敗，已停止偵測。'+(e.message||'')) }
    finally {
      if (this.active(id)) {
        // A start-to-start throttle gives no break once a frame costs more
        // than the cap. Drop incoming frames briefly after a slow completion.
        const done=Date.now(), cost=done-now
        this.nextFrameAfter=cost>=220 ? done+Math.min(120,Math.round(cost/5)) : 0
        this.inferBusy=false
      }
    }
  },
  fail(id,reason,permissions=false) {
    if (!this.active(id)) return
    this.invalidateActiveTrial('鏡頭或推論中斷',Date.now())
    this.stopDetection(true)
    this.setData({statusText:'已中止',riskLevel:'偵測不可用',riskCardClass:'risk-danger',alertLiveMode:'assertive',
      warningText:reason,engineStatusText:'未在偵測',showPermissions:permissions})
    this.addLog(reason)
  },
  clearLatest() {
    this.expansionVisible=false
    Object.assign(this.app.globalData,{latestFrame:null,latestPredictions:[],latestTrack:null})
    this.latest=null
    this.lastPrimary=null
  },
  clearCanvas() {
    if (this.overlayCtx) this.overlayCtx.clearRect(0,0,this.canvasWidth,this.canvasHeight)
  },
  stopDetection(announce) {
    if (this.trial && this.trial.window) this.finishWindow('中斷取景')
    clearTimeout(this.modelRestart)
    this.modelRestart=null
    const wasStarted=this.data.started
    const wasLive=wasStarted && !this.data.demoMode
    const durationSec=wasLive && this.sessionStartedAt ? Math.max(1,Math.round((Date.now()-this.sessionStartedAt)/1000)) : 0
    const totalFrames=this.processedCount || 0
    const startBattery=this.startBatteryLevel
    const lowPower=!!(this.app && this.app.globalData.settings && this.app.globalData.settings.lowPowerMode)
    const modelMode=this.detector.key, modelVersion=this.detector.version
    const runMs=Date.now()-this.sessionStartedAt
    if (wasLive && totalFrames>0 && runMs>=5000) {
      const startNetworkType=this.startNetworkType
      const runFps=Math.round(10000*totalFrames/runMs)/10
      const firstFrameShape=this.firstFrameShape||'unknown'
      const audioStats=this.audio.getStats()
      const totals=this.stageTotals
      const stagesMs=totals && totals.frames ? {
        frames:totals.frames,pre:Math.round(totals.pre/totals.frames),
        infer:Math.round(totals.infer/totals.frames),decode:Math.round(totals.decode/totals.frames)
      } : null
      const buckets=Array.isArray(this.enduranceBuckets) ? this.enduranceBuckets.slice() : []
      const networkSeen=Array.isArray(this.enduranceNetworkSeen) ? this.enduranceNetworkSeen : []
      const fullBucketCount=buckets.length
      if (this.enduranceBucketFrames>0 && buckets.length<60) {
        const remMs=Math.max(1000, Date.now()-(this.enduranceBucketStartedAt||this.sessionStartedAt))
        const bLats=this.enduranceBucketLatencies || []
        buckets.push({
          minute:buckets.length+1, frames:this.enduranceBucketFrames,
          fps:Math.round((this.enduranceBucketFrames*10000)/remMs)/10,
          avgMs:bLats.length?Math.round(bLats.reduce((a,b)=>a+b,0)/bLats.length):null,
          p95Ms:bLats.length?diagnostics.percentile(bLats,0.95):null,
          battery:null, networkType:startNetworkType,
          audioRequested:audioStats.sequencesRequested, audioDelivered:audioStats.sequencesDelivered,
          audioStalls:audioStats.stallsDetected
        })
      }
      Promise.all([diagnostics.getBatteryStatus(), diagnostics.getNetworkStatus(), ...(this.networkSamples||[])]).then(([b, net])=>{
        const endBattery=b.level
        const endNetworkType=net.networkType
        if (networkSeen.indexOf(endNetworkType)<0) networkSeen.push(endNetworkType)
        if (buckets.length>fullBucketCount) {
          buckets[buckets.length-1].battery=endBattery
          buckets[buckets.length-1].networkType=endNetworkType
        }
        const drain=(Number.isFinite(startBattery) && Number.isFinite(endBattery)) ? Math.max(0,startBattery-endBattery) : null
        const drainPerHour=(drain!==null && durationSec>=600) ? Math.round((drain*3600/durationSec)*10)/10 : null
        const fpsVals=buckets.map(x=>x.fps).filter(Number.isFinite)
        const offlineContinuous=startNetworkType==='none' && endNetworkType==='none' && networkSeen.every(n=>n==='none')
        storage.saveEnduranceSummary({
          finishedAt:new Date().toISOString(), appVersion:APP_VERSION, recorder:'R2', firstFrameShape, modelMode, modelVersion, durationSec, totalFrames, runMs, runFps,
          minFps:fpsVals.length?Math.min(...fpsVals):runFps, maxFps:fpsVals.length?Math.max(...fpsVals):runFps,
          startNetworkType, endNetworkType, offlineContinuous,
          lowPowerMode:lowPower, startBattery, endBattery, drain, drainPerHour,
          audioStats, stagesMs, buckets
        })
      }).catch(()=>{})
    }
    this.trial=null
    if (this.settlingTrials) this.settlingTrials.clear()
    this.kimiPhotoActive=false
    clearTimeout(this.kimiPhotoTimer)
    this.kimiPhotoTimer=null
    ++this.epoch
    clearTimeout(this.deadline)
    clearInterval(this.demoTimer)
    if (this.frameListener) {
      try { this.frameListener.stop() } catch (_) {}
      this.frameListener=null
    }
    this.cameraContext=null
    if (this.headScan && typeof this.headScan.cancel==='function') this.headScan.cancel()
    this.headScan=null
    this.expansion=null
    this.yolo.destroy()
    this.stopDeviceMotion()
    this.clearCanvas()
    this.clearLatest()
    if (typeof wx.setKeepScreenOn==='function') wx.setKeepScreenOn({keepScreenOn:false,fail(){}})
    if (this.learnDirty) storage.saveLearnedHeights(this.learnedHeights)
    this.learnDirty=false
    this.audio.endCameraAudio()
    if (announce && wasStarted) {
      this.audio.playPrompt('detectionPaused',true,this.data.audioEnabled)
      this.audio.triggerStateFeedback('stop',this.data.hapticsEnabled)
    }
    const sNow=(this.app && this.app.globalData && this.app.globalData.settings) || storage.DEFAULT_SETTINGS
    const headScanEnabled=sNow.headScanEnabled===true
    const fullScanReady=(sNow.algorithmMode||'full_fusion')==='full_fusion' && !lowPower && headScanEnabled
    this.motionSensorDegraded=false
    this.setData(Object.assign({},idle,{engineStatusText:this.detector.store.hasLocalModel()?'模型已快取 · '+this.detector.name:'首次啟動會載入模型分包',
      previewEnabled:this.getEffectivePreviewEnabled(false),
      lowPowerMode:lowPower, headScanEnabled, fullScanReady}))
  },
  startDemo() {
    if (this.data.started) return
    const id=this.begin(true)
    let tick=0
    const advance=()=>{
      if (!this.active(id)) return
      const step=Math.floor(tick/10)
      if (step>=stages.length) {
        this.stopDetection(false)
        this.setData({riskLevel:'示範完成',warningText:'已展示提示、放慢及停步三個階段。沒有使用鏡頭或記錄實驗數據。'})
        return
      }
      this.setData({step,engineStatusText:'示範 '+(step+1)+' / 3 · '+stages[step].name})
      this.handleResults(demoFrame(step),480,360,Date.now(),this.pose,{ms:null,avgMs:null,p95Ms:null,fps:null},{state:'ok',meanLuma:128})
      tick++
    }
    advance()
    this.demoTimer=setInterval(advance,400)
  },
  startDeviceMotion(id) {
    // Keep the first attempt as the watchdog baseline, even if startup fails or is retried.
    if (!this.motionStartedAt) this.motionStartedAt=Date.now()
    if (typeof wx.startDeviceMotionListening!=='function' || typeof wx.onDeviceMotionChange!=='function') {
      this.addLog('裝置不支援姿態監聽，已停用地面測距。')
      return
    }
    const handler=res=>{
      if (!this.active(id) || this.motionHandler!==handler || !res || !Number.isFinite(res.beta) || !Number.isFinite(res.gamma)) return
      const now=Date.now()
      // A gap in readings cannot count as sustained tilt.
      if (now-this.lastPoseAt>800 || now<this.lastPoseAt) this.orientationInvalidSince=null
      const pitchDeg=Math.max(-85,Math.min(85,res.beta-90))
      const rollDeg=res.gamma
      this.pose={pitchDeg,rollDeg,orientationAvailable:true}
      this.lastPoseAt=now
      this.lastMotionReconnectAt=0
      this.motionReconnectAttempts=0
      if (this.motionSensorDegraded) {
        this.motionSensorDegraded=false
        this.setData({motionSensorDegraded:false})
        this.addLog('姿態感測器已恢復回傳，退出無姿態降級模式')
      }
      this.pitchSamples.push({time:now,pitchDeg,rollDeg})
      if (this.pitchSamples.length>25) this.pitchSamples.shift()
      // Near vertical, gamma can jump abruptly. Cross-check roll without changing the geometry input.
      const stable=this.gravity && this.gravity.samples>=2 && now>=this.gravity.time && now-this.gravity.time<=500
      const roll=stable?Math.min(Math.abs(rollDeg),this.gravity.tilt):Math.abs(rollDeg)
      const tilt=Math.max(roll,Math.abs(pitchDeg))
      const tilted=this.orientationPaused
        ? tilt>THRESHOLDS.ORIENTATION_WATCHDOG_RECOVERY_DEG
        : tilt>=THRESHOLDS.ORIENTATION_WATCHDOG_LIMIT_DEG
      if (!tilted) {
        this.orientationInvalidSince=null
        if (this.orientationPaused) {
          this.orientationPaused=false
          this.pitchSamples=[{time:now,pitchDeg,rollDeg}]
          this.setData({statusText:'已回正',riskLevel:'重新檢查',warningText:'正在等候新的偵測畫面。'})
          // Reset FPS window on resume so pause duration does not drag FPS down (e.g. 5 -> 1.9 FPS).
          this.frameTimes=[]
          this.lastInferenceAt=0
        }
      } else if (this.orientationInvalidSince==null) this.orientationInvalidSince=now
      else if (!this.orientationPaused && now-this.orientationInvalidSince>=THRESHOLDS.ORIENTATION_WATCHDOG_INVALID_MS) {
        this.orientationPaused=true
        this.orientationPausedAt=now
        this.lastMotionReconnectAt=0
        this.motionReconnectAttempts=0
        if(this.expansion) this.expansion.reset()
        this.poseGeneration++
        this.hasActiveHazard=false
        this.lastPrimary=null
        this.lastAlertRecord=null
        this.frameTimes=[]
        this.invalidateActiveTrial('姿態異常',now)
        this.clearCanvas()
        this.clearLatest()
        this.tracker.reset()
        this.audio.stop()
        this.audio.playPrompt('detectionPaused',true,this.data.audioEnabled)
        this.audio.triggerStateFeedback('stop',this.data.hapticsEnabled)
        this.setData(Object.assign({},empty,{trialReady:false,statusText:'已暫停',riskLevel:'請調正手機',warningText:'鏡頭角度異常，調正後自動恢復。',riskCardClass:'risk-warning',alertLiveMode:'assertive',fpsText:'—',engineStatusText:'姿態異常'}))
      }
    }
    this.motionHandler=handler
    const motionSeq=++this.motionStartSeq
    const motionInterval=this.app.globalData.settings.lowPowerMode?'normal':'ui'
    const current=()=>this.active(id) && this.motionHandler===handler && this.motionStartSeq===motionSeq
    const fail=()=>{
      if (current()) this.addLog('姿態資料不可用，已停用地面測距。')
    }
    const success=()=>{
      if (!current()) {
        // A late start must never stop a newer listener.
        if (!this.motionHandler && wx.stopDeviceMotionListening) {
          try {wx.stopDeviceMotionListening({fail(){}})} catch (_) {}
        }
        return
      }
      try {wx.onDeviceMotionChange(handler)} catch (_) {fail();return}
      this.startGravityCheck(id,motionInterval)
    }
    try {wx.startDeviceMotionListening({interval:motionInterval,success,fail})} catch (_) {fail()}
  },
  startGravityCheck(id,interval) {
    if (!wx.startAccelerometer || !wx.onAccelerometerChange || !wx.offAccelerometerChange || !wx.stopAccelerometer) return
    const handler=({x,y,z})=>{
      if (!this.active(id) || this.gravityHandler!==handler) return
      const magnitude=Math.hypot(x,y,z)
      if (!(magnitude>0.9 && magnitude<1.1)) {this.gravity=null;return}
      const time=Date.now(), tilt=Math.atan2(Math.hypot(x,z),Math.abs(y))*180/Math.PI
      const prior=this.gravity
      const consistent=prior && time>=prior.time && time-prior.time<=500 && Math.abs(tilt-prior.tilt)<10
      this.gravity={time,tilt,samples:consistent?prior.samples+1:1}
    }
    this.gravityHandler=handler
    try {
      wx.startAccelerometer({interval,success:()=>{
        try {
          if (this.active(id) && this.gravityHandler===handler) wx.onAccelerometerChange(handler)
          else if (!this.gravityHandler) wx.stopAccelerometer({fail(){}})
        } catch (_) {this.gravity=null}
      },fail:()=>{if (this.gravityHandler===handler) this.gravityHandler=null}})
    } catch (_) {this.gravityHandler=null}
  },
  checkMotionSensorHealth(id, now, pose) {
    const refTime=this.lastPoseAt || this.orientationPausedAt || this.motionStartedAt
    if (!refTime) return
    const silenceMs=Math.max(0,now-refTime)
    if (silenceMs>=THRESHOLDS.MOTION_SENSOR_GIVE_UP_MS) {
      if (this.orientationPaused) {
        this.orientationPaused=false
        this.orientationPausedAt=0
        this.orientationInvalidSince=null
        this.poseGeneration++
        this.frameTimes=[]
      }
      this.pose={pitchDeg:0,rollDeg:0,orientationAvailable:false}
      pose.pitchDeg=0; pose.rollDeg=0; pose.orientationAvailable=false
      this.pitchSamples=[]
      if (!this.motionSensorDegraded) {
        this.motionSensorDegraded=true
        const lang=this.app.globalData.settings.speechLanguage||'yue-HK'
        this.audio.playSequence(['level_notice','dist_unknown'],{
          urgent:false, priority:1, isSystemCue:true,
          audioEnabled:this.data.audioEnabled, language:lang,
          fallbackPrompt:'distanceUncertain', dedupeKey:'motion-degraded'
        })
        this.audio.triggerStateFeedback('stop',this.data.hapticsEnabled)
        this.addLog('姿態感測器逾時未回傳，已降級為無姿態模式')
        this.setData({
          motionSensorDegraded:true,
          statusText:'無姿態降級', riskLevel:'無姿態降級偵測', riskCardClass:'risk-warning',
          warningText:'姿態感測器逾時未回傳，已降級為無姿態偵測（停用地面測距），請小心慢行。',
          pitchText:'感測器逾時（降級）', stabilityText:'無法判斷穩定性',
          engineStatusText:'無姿態降級模式'
        })
      }
      return
    }
    if (
      this.motionHandler && silenceMs>=THRESHOLDS.MOTION_SENSOR_STALL_MS
      && now-this.lastMotionReconnectAt>=THRESHOLDS.MOTION_SENSOR_RECONNECT_COOLDOWN_MS
    ) {
      this.lastMotionReconnectAt=now
      this.motionReconnectAttempts++
      this.addLog('姿態感測器逾時未回傳，嘗試重新連接感測器')
      if (this.orientationPaused) {
        this.setData({
          statusText:'感測器逾時', riskLevel:'正在重連感測器',
          warningText:'姿態感測器逾時未回傳，正在嘗試重新連接…',
          engineStatusText:'姿態感測器重連中'
        })
      }
      this.reconnectDeviceMotion(id)
    }
  },
  reconnectDeviceMotion(id) {
    if (!this.active(id)) return
    this.stopDeviceMotion()
    this.startDeviceMotion(id)
  },
  stopDeviceMotion() {
    ++this.motionStartSeq
    if (this.gravityHandler) {
      const handler=this.gravityHandler
      this.gravityHandler=null
      this.gravity=null
      try {wx.offAccelerometerChange(handler)} catch (_) {}
      try {wx.stopAccelerometer({fail(){}})} catch (_) {}
    }
    if (!this.motionHandler) return
    const handler=this.motionHandler
    this.motionHandler=null
    try {if (wx.offDeviceMotionChange) wx.offDeviceMotionChange(handler)} catch (_) {}
    try {if (wx.stopDeviceMotionListening) wx.stopDeviceMotionListening({fail(){}})} catch (_) {}
  },
  handleResults(predictions,width,height,now,pose,stats,fq={state:'ok',meanLuma:128}) {
    const demo=this.data.demoMode
    const settings=demo ? Object.assign({},storage.DEFAULT_SETTINGS,{
      audioEnabled:this.data.audioEnabled,hapticsEnabled:this.data.hapticsEnabled,
      speechLanguage:this.app.globalData.settings.speechLanguage
    }) : this.app.globalData.settings
    const motion=demo
      ? {level:'stable',angularSpeedDegPerSec:0,shakeStdDevDeg:0,oscillating:false,available:false}
      : geometry.analyzeMotionStability(this.pitchSamples,now)
    this.lastMotion=motion
    const frame={modelMode:this.detector.key,testing:!!this.trial,mode:demo?'demo':'live',session:this.session,frameId:++this.frameSeq,capturedAt:now,width,height,pose,motion,frameQuality:fq}
    const directPairs=predictions.map(p=>this.tracker.updateTrack(p,frame,settings,this.learnedHeights,this.pitchSamples))
    const matchedKeys=new Set(directPairs.map(pair=>pair.track.key))
    const coastedPairs=(!demo && !frame.testing) ? this.tracker.coastUnmatchedTracks(frame,matchedKeys,settings) : []
    const pairs=directPairs.concat(coastedPairs)
    this.tracker.clean(now)

    if (!demo) {
      if (directPairs.some(pair=>pair.track.learnedEvent)) this.learnDirty=true
      if (this.learnDirty && now-this.lastLearnSave>=3000) {
        storage.saveLearnedHeights(this.learnedHeights)
        this.lastLearnSave=now
        this.learnDirty=false
      }
      if (motion.level==='severe_shake' && now-this.lastShakePromptAt>=6000) {
        this.lastShakePromptAt=now
        this.audio.playSequence(['state_shaky'],{urgent:false,priority:1,isSystemCue:true,audioEnabled:settings.audioEnabled,language:settings.speechLanguage,dedupeKey:'shake-warn'})
        this.audio.triggerStateFeedback('stop',settings.hapticsEnabled)
      }
    }
    const primary=this.tracker.selectPrimaryTrack(pairs)
    const upper=!demo && !primary && !predictions.length && !this.trial && !this.kimiPhotoActive && stats.upper
    if (this.expansion && (primary || predictions.length || this.trial || this.kimiPhotoActive)) this.expansion.reset()
    this.expansionVisible=!!upper
    frame.upperBox=upper && upper.bbox
    frame.scanRegion=stats.scan && stats.scan.roi
    if (this.data.previewEnabled) this.drawOverlay(frame,pairs,settings)
    this.lastPrimaryFromScan=!!(primary && primary.track.fromHeadScan)
    const livePrimary=this.tracker.selectPrimaryTrack(directPairs)
    const stabilityText=!motion.available ? '無法判斷穩定性'
      : motion.level==='severe_shake'?'劇烈晃動，請穩定手機'
      : motion.oscillating?'智能防抖中'
      : motion.level==='moderate_shake'?'輕微晃動':'穩定'
    const degraded=!demo && Boolean(this.motionSensorDegraded)
    const frameQualityText=fq.state==='low_light'?'環境偏暗（辨識下降）':fq.state==='occluded'?'鏡頭遮擋':'光線正常'
    const perfText=stats.perfLabel ? `${stats.perfLabel} · ${stats.perfIntervalMs}ms` : ''
    const latencySummary=Number.isFinite(stats.p95Ms) ? `均 ${stats.avgMs}ms / P95 ${stats.p95Ms}ms` : `${stats.ms} ms`
    const status=demo?{stabilityText:'示範（固定）',frameQualityText:'正常',perfText:'',motionSensorDegraded:false}:{
      trialReady:true,
      motionSensorDegraded:degraded,
      statusText:degraded ? (fq.state==='low_light'?'偏暗 · 無姿態降級':'無姿態降級') : (fq.state==='low_light'?'偏暗偵測':'實時偵測'),
      engineStatusText:(this.data.offlineMode?'離線推論':'本機推論')+' · '+(this.detector.key==='coco'?'COCO-SSD':'YOLO11')+(this.yolo.activePrecisionLevel?' (P'+this.yolo.activePrecisionLevel+')':'')+(degraded?' · 感測器降級':''),
      fpsText:(stats.fps?stats.fps.toFixed(1)+' FPS':'首幀')+' · '+latencySummary,
      pitchText:pose.orientationAvailable?pose.pitchDeg.toFixed(1)+'° / '+pose.rollDeg.toFixed(1)+'°':(degraded?'感測器逾時（降級）':'姿態不可用'),
      stabilityText, frameQualityText, perfText, scanText:stats.scan?stats.scan.text:''
    }
    // An inference started before the button tap may finish after it. Do not
    // associate this frame's warning with a different observation interval.
    if (!demo && this.trial && this.trial.window && now<this.trial.startedAt && predictions.length) {
      this.finishWindow('起點前的影像仍有目標')
    }
    // Fire alerts BEFORE trial evaluation so effectiveAlert accurately reflects whether confirmed track triggered audible warning.
    if (primary && primary.track.confirmed && !primary.track.coasted) {
      const {track,previous}=primary
      const primaryHistory=((this.lastPrimary===track.key && previous && previous.confirmed) || track.emergencyAlerted) ? previous : null
      this.triggerAlerts(track,primaryHistory,settings)
      this.lastPrimary=track.key
    }
    if (!demo && settings.audioEnabled && this.data.cameraMounted) {
      const a=this.audio.getStats()
      status.engineStatusText+=' · A2 警報請求 '+a.alertRequests+' 起播 '+a.alertStarted+' 關鍵回調 '+a.alertCompleted
      if (a.webAttempts) status.engineStatusText+=' · 備援 '+a.webEnded+'/'+a.webAttempts
      if (a.interruptions) status.engineStatusText+=' 中斷 '+a.interruptions
    }
    if (!demo && this.trial && this.trial.window) {
      this.sampleWindow(frame,stats,predictions,primary,status)
    } else if (!demo && this.trial) {
      const remaining=this.trial.due-now
      if (remaining>0) {
        status.trialText='固定鏡頭，'+Math.ceil(remaining/1000)+' 秒後取樣'
      } else {
        const sampledTrack=livePrimary && livePrimary.track
        const expectedClass=this.trial.expected
        const findDelivery=(list)=>(
          sampledTrack && sampledTrack.className===expectedClass
            ? list.find(item=>item.className===expectedClass && (
                sampledTrack.algorithmMode==='baseline' || item.trackKey===sampledTrack.key
              ))
            : null
        )
        const audioHit=findDelivery(this.trial.audioConfirmedTargets)
        const hapticHit=findDelivery(this.trial.hapticConfirmedTargets)
        const audioDelivered=Boolean(audioHit)
        const hapticDelivered=Boolean(hapticHit)
        const audioLatencyMs=audioHit && Number.isFinite(audioHit.latencyMs) ? audioHit.latencyMs : null
        const hapticLatencyMs=hapticHit && Number.isFinite(hapticHit.latencyMs) ? hapticHit.latencyMs : null
        const negative=expectedClass===experiment.EMPTY_SCENE
        const row=negative?experiment.emptySceneRecord(frame,stats,predictions):
          experiment.trialRecord(expectedClass,sampledTrack,frame,stats,{audioDelivered,hapticDelivered,audioLatencyMs,hapticLatencyMs})
        if(row && !negative) Object.assign(row,pairedResult(stats.scan,expectedClass))
        const saved=experiment.save(this.app,row)
        // Store per-trialId settlement entry in Map so starting the next round 0.4s later NEVER wipes this round's pending confirmation!
        const sampledWallTime=Date.now()
        if (saved && sampledTrack && row.outcome==='hit' && row.confirmed && (!audioDelivered || !hapticDelivered)) {
          this.settlingTrials.set(this.trial.id, {
            trialId:this.trial.id,
            recordId:row.id,
            expected:expectedClass,
            objectName:row.objectName,
            expectedLabel:row.expected,
            trackKey:sampledTrack.key,
            algorithmMode:sampledTrack.algorithmMode,
            sampledAt:sampledWallTime,
            expiresAt:sampledWallTime+THRESHOLDS.TRIAL_SETTLE_WINDOW_MS
          })
          // Prune expired older entries
          this.settlingTrials.forEach((entry,key)=>{ if (sampledWallTime>entry.expiresAt) this.settlingTrials.delete(key) })
        }
        const outcomes={hit:'命中',miss:'漏報',wrong:'錯認',true_negative:'無誤檢',false_positive:'有誤檢'}
        const alertTag=row.outcome==='hit'?(row.effectiveAlert?' · 有效預警':' · 未達有效預警'):''
        const message=saved
          ? row.expected+' · '+outcomes[row.outcome]+alertTag+'（'+row.objectName+'）'
          : '記錄未能寫入，請檢查空間或先匯出。'
        this.cancelTrial(message)
        this.addLog('受控測試 · '+message)
      }
    }
    if (!primary) {
      this.hasActiveHazard=false
      this.clearLatest()
      if(upper){
        this.expansionVisible=true
        if(upper.announce){
          this.audio.playSequence(['level_notice','dist_unknown'],{priority:1,audioEnabled:settings.audioEnabled,
            language:settings.speechLanguage,dedupeKey:'upper-change'})
          this.addLog('實驗提示 · 上方輪廓連續放大，類別與距離不確定')
        }
        this.setData(Object.assign({},status,empty,{riskLevel:'上方影像變化',riskCardClass:'risk-warning',
          warningText:'上方輪廓連續放大，類別和距離不確定。',alertLiveMode:'polite'}))
        return
      }
      this.setData(Object.assign({},status,empty,{
        riskLevel:degraded?'無姿態降級偵測':'未偵測到目標',
        riskCardClass:degraded?'risk-warning':'',
        alertLiveMode:'polite',
        warningText:degraded
          ? '姿態感測器逾時未回傳，已降級為無姿態偵測（停用地面測距），請小心慢行。'
          : fq.state==='low_light'
            ? '環境光線不足，辨識能力下降，請留意四周並放慢腳步。'
            : motion.level==='severe_shake'
              ? '手機晃動較大，請拿穩手機再偵測。'
              : '目前未辨識到目標，仍可能有其他障礙。'}))
      return
    }
    const {track}=primary
    this.hasActiveHazard=track.threatLevel==='emergency' || track.threatLevel==='warning'
    const dist=getReliableThreatDistance(track)
    const obj=getAlertLabel(track,settings.speechLanguage)
    const emergency=track.threatLevel==='emergency'
    const warning=track.threatLevel==='warning'
    if (!demo && !track.coasted) {
      const record=experiment.capture(track,frame,stats)
      this.latest={frame,track,record}
      Object.assign(this.app.globalData,{latestTrack:track,latestFrame:frame,latestPredictions:predictions})
      if (!frame.testing && settings.recordEnabled && !this.recordFailed && now-this.lastSavedAt>=1200) {
        this.lastSavedAt=now
        if (!experiment.save(this.app,record)) {
          this.recordFailed=true
          this.setData({recording:false})
          this.addLog('記錄未能寫入，請匯出並檢查剩餘空間。')
        }
      }
    } else if (demo) {
      this.latest={frame,track,record:null}
    }
    const confPct=Math.round((track.compositeConfidence||0)*100)
    const extraCount=pairs.length>1 ? ` · 共 ${pairs.length} 目標` : ''
    const confidenceText=track.confirmed
      ? `風險 ${track.riskScore}/100 · 可信度 ${confPct}% · ${track.seenCount} 幀${extraCount}`
      : `確認中 ${track.seenCount}/${track.requiredFrames} 幀 · 可信度 ${confPct}%`
    const headHazardText=track.headHazard ? track.headHazard.label : ''
    const pathText=track.walkingPath ? track.walkingPath.label : ''
    const inPath=Boolean(track.walkingPath && track.walkingPath.inPath)
    const hasMeasuredTtc=Boolean(
      inPath && track.ttc && (track.ttc.source==='velocity' || track.ttc.source==='expansion') && Number.isFinite(track.ttc.seconds)
    )
    let ttcText='—'
    if (hasMeasuredTtc) {
      ttcText=`估計碰撞約 ${track.ttc.seconds.toFixed(1)} 秒`
    } else if (!inPath) {
      ttcText=`路徑外 · ${track.motionTrendLabel || '未知'}`
    } else if (track.motionTrend==='receding') {
      ttcText='遠離中'
    } else if (track.motionTrend==='steady' && track.ttc && Number.isFinite(track.ttc.walkingEtaSeconds)) {
      ttcText=`穩定 · 步速估 ${track.ttc.walkingEtaSeconds.toFixed(1)} 秒`
    } else if (track.motionTrend==='approaching') {
      ttcText='接近中'
    } else {
      ttcText='動態未知'
    }
    this.setData(Object.assign(status,{
      riskLevel:emergency?'高風險 · 停步':warning?'中風險 · 放慢':'低風險 · 留意',
      riskCardClass:emergency?'risk-danger':warning?'risk-warning':'risk-notice',
      alertLiveMode:emergency?'assertive':'polite',
      detectObject:obj,directionText:getDirectionText(track.direction,settings.speechLanguage),
      distanceText:Number.isFinite(dist)?'約 '+dist.toFixed(1)+' 米':'不確定',
      distanceSourceText:(demo?'模擬估算':geometry.getDistanceSourceLabel(track.distanceSource))+' · '+(pathText||track.sceneZone.label)+(headHazardText?' · '+headHazardText:''),
      confidenceText, headHazardText, pathText, ttcText, riskScoreText:`${track.riskScore}/100`,
      warningText:getWarningMessage(track,settings.speechLanguage), canCapture:!demo && !track.coasted
    }))
  },
  onTrialTarget(e) {
    const index=Number(e.detail.value)
    if (!this.trial && !this.data.pendingWindow && Number.isInteger(index) && index>=0 && index<this.data.trialNames.length) {
      this.setData({trialIndex:index,trialText:''})
    }
  },
  changeBackground(e) {
    const n=Number(e.detail.value)
    if (!this.trial && !this.data.pendingWindow && this.data.backgrounds[n]) this.setData({backgroundIndex:n})
  },
  startWindow() {
    if (this.trial || this.data.pendingWindow || this.data.kimiBusy || this.data.trialIndex!==this.detector.classes.length) return
    if (this.awaitingConsent || this.kimiPhotoActive) return
    this.toggleTrial()
    if (!this.trial) return
    if (this.trial.priorAudio) return this.cancelTrial('上一輪關鍵語音未結束，請稍後再按記錄。')
    this.tracker.reset()
    this.lastPrimary=null
    this.hasActiveHazard=false
    const t=this.trial
    t.due=t.startedAt+10000
    t.window={background:this.data.backgrounds[this.data.backgroundIndex],last:t.startedAt,frames:0,boxFrames:0,
      fullFrames:0,warningFrames:0,scanFrames:0,maxGapMs:0,names:[]}
    this.setData({trialText:'空景記錄中，固定鏡頭 10 秒'+(this.data.audioEnabled?'':' · 語音關閉，僅檢查錯框')})
  },
  sampleWindow(frame,stats,predictions,primary,status) {
    const t=this.trial,w=t.window,at=frame.capturedAt
    if (at<t.startedAt || frame.mode!=='live') return
    if (at<w.last) return this.finishWindow('取景時間倒退')
    w.maxGapMs=Math.max(w.maxGapMs,Math.min(at,t.due)-w.last)
    if (w.maxGapMs>1500) return this.finishWindow('取景間隔超過 1.5 秒')
    if (at<=t.due) {
      w.last=at
      w.frames++
      const scanned=stats.scan && stats.scan.state==='ok'
      if (scanned) w.scanFrames++
      if ((scanned?stats.scan.full:predictions).length) w.fullFrames++
      if (predictions.length) w.boxFrames++
      for (const p of predictions) {
        const name=getClassLabel(p.class)
        if (!w.names.includes(name)) w.names.push(name)
      }
      if (primary && primary.track.confirmed && !primary.track.coasted) w.warningFrames++
    }
    if (at>=t.due) return this.finishWindow(w.frames<10?'有效幀少於 10':'')
    status.trialText='空景 · '+w.background+' · 餘 '+Math.ceil((t.due-at)/1000)+' 秒 · '+w.frames+' 幀'
  },
  finishWindow(reason) {
    const t=this.trial,w=t.window,s=this.app.globalData.settings
    const seen=arr=>arr.some(a=>a.at>=t.startedAt && a.at<=t.due)
    const row={mode:'live',kind:'empty_window',windowProtocol:2,id:t.id+'-window',timestamp:new Date(t.startedAt).toISOString(),
      _ts:t.startedAt,version:this.detector.version,appVersion:APP_VERSION,algorithmMode:s.algorithmMode||'full_fusion',
      batchId:s.currentBatchId||'B1',expected:'空景',background:w.background,windowMs:reason?Math.max(0,Math.min(Date.now(),t.due)-t.startedAt):10000,
      windowFrames:w.frames,boxFrames:w.boxFrames,confirmedFrames:w.warningFrames,maxGapMs:w.maxGapMs,scanFrames:w.scanFrames,
      objectName:w.names.join('、'),outcome:reason?'invalid':w.boxFrames?'false_positive':'true_negative',invalidReason:reason,
      fullFalsePositive:w.fullFrames>0,combinedFalsePositive:w.boxFrames>0,audioDelivered:seen(t.audioConfirmedTargets),
      hapticDelivered:seen(t.hapticConfirmedTargets),audioEnabled:!!s.audioEnabled,manualAudio:'unknown',scanEnabled:this.detector.key==='yolo' && s.headScanEnabled===true,
      lowPower:!!s.lowPowerMode,speechLanguage:s.speechLanguage,audioFault:!!this.data.audioFailed}
    const saved=experiment.save(this.app,row)
    this.trial=null
    const msg=!saved?'儲存失敗，請檢查紀錄容量。':reason?'無效段 · '+reason:
      w.background+' · '+w.frames+' 幀 · 有框 '+w.boxFrames+' 幀 · 語音回報 '+(row.audioDelivered?'有':'無')
    this.setData({trialActive:false,trialText:msg,pendingWindow:saved && !reason && row.audioEnabled?row.id:''})
    this.addLog('空景 · '+msg)
  },
  markWindow(e) {
    const value=e.currentTarget.dataset.answer
    const row=this.app.globalData.experimentRecords.find(r=>r.kind==='empty_window' && r.id===this.data.pendingWindow)
    if (!row || !row.audioEnabled || !['yes','no','unknown'].includes(value)) return
    if (!experiment.save(this.app,Object.assign({},row,{manualAudio:value}))) return this.setData({trialText:'聽覺記錄未能儲存，請重試。'})
    const n=this.app.globalData.experimentRecords.filter(r=>r.kind==='empty_window' && r.outcome!=='invalid' &&
      r.version===row.version && r.appVersion===row.appVersion && r.batchId===row.batchId && r.algorithmMode===row.algorithmMode &&
      r.buildId===row.buildId && r.windowProtocol===row.windowProtocol && r.lowPower===row.lowPower && r.speechLanguage===row.speechLanguage &&
      r.background===row.background && r.scanEnabled===row.scanEnabled && r.audioEnabled===row.audioEnabled).length
    this.setData({pendingWindow:'',trialText:row.background+' · 同設定有效 '+n+' 段 · 人耳記錄 '+({yes:'有',no:'沒有',unknown:'不確定'})[value]})
  },
  toggleTrial() {
    if (this.data.pendingWindow) return
    if (this.trial && this.trial.window) return this.finishWindow('手動取消')
    if (this.trial) return this.cancelTrial('本輪已取消，沒有記錄。')
    if (!this.data.cameraMounted || !this.data.trialReady || this.orientationPaused || this.data.demoMode) return
    const now=Date.now()
    // Reset per-trial alert state for the NEW round; trim trailing non-critical audio so multi-round queue never accumulates!
    this.lastAlertRecord=null
    const audioPrep=this.audio.prepareForNewTrial()
    this.tracker.tracks.forEach(t=>{
      t.announcedLevel=null
      t.audioDelivered=false
      t.hapticDelivered=false
      t.alertDelivered=false
      t.emergencyAlerted=false
    })
    this.trial={
      id:`trial-${now}-${++this.trialSeq}`,
      expected:this.data.trialIndex===this.detector.classes.length?experiment.EMPTY_SCENE:this.detector.classes[this.data.trialIndex],
      startedAt:now,priorAudio:audioPrep.waitingPriorCritical,
      due:now+3000,
      audioConfirmedTargets:[],
      hapticConfirmedTargets:[]
    }
    this.setData({
      trialActive:true,
      trialText:audioPrep.waitingPriorCritical ? '等待上一輪關鍵語音完成…，3 秒後取樣' : '固定鏡頭，3 秒後取樣'
    })
  },
  recordTargetAlertDelivery(channel, className, trackKey, activeTrial, dispatchedAt) {
    const now=Date.now()
    const latencyMs=Number.isFinite(dispatchedAt)?Math.max(0,now-dispatchedAt):null
    if (activeTrial && this.trial===activeTrial) {
      const targetList=channel==='audio'?activeTrial.audioConfirmedTargets:activeTrial.hapticConfirmedTargets
      targetList.push({className,trackKey,at:now,latencyMs})
    }
    const settle=activeTrial && this.settlingTrials ? this.settlingTrials.get(activeTrial.id) : null
    if (
      settle
      && Number.isFinite(dispatchedAt)
      && dispatchedAt<=settle.sampledAt
      && now<=settle.expiresAt
      && settle.expected===className
      && (settle.algorithmMode==='baseline' || settle.trackKey===trackKey)
    ) {
      const patch=channel==='audio'
        ? {audioDelivered:true, audioLatencyMs:latencyMs}
        : {hapticDelivered:true, hapticLatencyMs:latencyMs}
      if (experiment.updateTrialDelivery(this.app,settle.recordId,patch)) {
        // Only overwrite visible trialText if user has not already started a newer trial countdown.
        if (!this.trial) {
          const message=`${settle.expectedLabel} · 命中 · 有效預警（${settle.objectName}）`
          this.setData({trialText:message})
        }
        this.addLog(`受控測試 · 預警確認已同步（${channel==='audio'?'語音':'震動'}${Number.isFinite(latencyMs)?' '+latencyMs+'ms':''}）`)
      }
    }
  },
  invalidateActiveTrial(reason, now=Date.now()) {
    if (!this.trial) return
    if (this.trial.window) return this.finishWindow(reason)
    const expected=this.trial.expected
    const settings=this.app.globalData.settings || {}
    const invalidRow=experiment.invalidTrialRecord(
      expected,
      {modelMode:this.detector.key,mode:'live',session:this.session,frameId:++this.frameSeq,capturedAt:now},
      {ms:null,fps:null,algorithmMode:settings.algorithmMode||'full_fusion',batchId:settings.currentBatchId||'B1'},
      reason
    )
    if (invalidRow) experiment.save(this.app,invalidRow)
    this.cancelTrial(`${reason}，本輪實驗已取消並標記無效樣本。`)
    this.addLog(`受控測試 · ${reason}，已標記無效樣本`)
  },
  cancelTrial(message) {
    if (!this.trial) return
    this.trial=null
    this.setData({trialText:message,trialActive:false})
  },
  captureSample() {
    if (this.trial) return
    const sample=this.latest
    if (!this.data.started || this.data.demoMode || !sample || !sample.record ||
        Date.now()-sample.frame.capturedAt>1500) {
      wx.showToast({title:'請先對準實測目標',icon:'none'})
      return
    }
    this.app.globalData.sample=sample
    this.stopDetection(false)
    wx.switchTab({url:'/pages/calibration/calibration'})
  },
  onCameraTap() {
    if (!this.data.cameraMounted || this.data.demoMode) return
    const now=Date.now()
    if (now-this.lastTapTime<360) { this.lastTapTime=0; this.onAskKimi() }
    else this.lastTapTime=now
  },
  onAskKimi() {
    const id=this.epoch
    if (!this.cameraContext || this.data.demoMode || this.trial || this.data.kimiBusy || this.awaitingConsent) return
    if (this.data.offlineMode) {
      wx.showToast({title:'離線狀態無法使用 Kimi 照片分析',icon:'none'})
      return
    }
    this.awaitingConsent=true
    wx.showModal({title:'傳送一張照片？',content:'照片及 API Key 會送往你設定的代理伺服器，由 Kimi 分析。請避開人臉及私人資料。結果僅供參考。',
      confirmText:'同意傳送',success:res=>{if (res.confirm && this.active(id)) this.analyzePhoto(id)},
      complete:()=>{this.awaitingConsent=false}})
  },
  initOverlayCanvas() {
    const query = wx.createSelectorQuery();
    query.select('#overlayCanvas')
      .fields({ node: true, size: true })
      .exec(res => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const width = res[0].width || 320;
        const height = res[0].height || 240;
        const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this.overlayCanvas = canvas;
        this.overlayCtx = ctx;
        this.canvasWidth = width;
        this.canvasHeight = height;
      });
  },

  triggerAlerts(track, previous, settings) {
    const now = Date.now();
    const dist = getReliableThreatDistance(track);
    const language = (settings && settings.speechLanguage) || 'yue-HK';
    const plan = buildCantoneseAlertPlan(track, dist, language);
    const activeTrial = this.trial && this.trial.window &&
      (track.capturedAt<this.trial.startedAt || track.capturedAt>this.trial.due) ? null : this.trial;
    const alertSig = `${track.threatLevel}:${track.className}:${track.direction}`;
    const cooldownMs = track.threatLevel === 'emergency'
      ? THRESHOLDS.EMERGENCY_ALERT_COOLDOWN_MS
      : THRESHOLDS.DYNAMIC_ALERT_COOLDOWN_MS;
    // Tracker-independent cooldown prevents stateless baseline mode from spamming 25 alerts in 5s.
    const withinGlobalCooldown = Boolean(
      this.lastAlertRecord
      && this.lastAlertRecord.key === alertSig
      && (now - this.lastAlertRecord.at) < cooldownMs
    );

    const announced = track.announcedLevel;
    const becameEmergency = !withinGlobalCooldown && track.threatLevel === 'emergency'
      && (announced !== 'emergency' || !track.emergencyAlerted);
    const becameWarning = !withinGlobalCooldown && track.threatLevel === 'warning'
      && (!announced || announced === 'ambient' || (!previous && announced !== 'warning'));
    const becameAmbient = !withinGlobalCooldown && track.threatLevel === 'ambient'
      && !announced;
    const headHeightThreat = isTrackHeadRisk(track);

    const targetClass = track.className;
    const targetKey = track.key;
    const dispatchedAt = now;

    const makeAudioCallback = level => {
      // Track snapshots are replaced on every frame. A token follows only this
      // alert episode, even if a later session reuses the same track key.
      const token = {};
      track.alertToken = token;
      let settled = false;
      return ok => {
        if (settled) return;
        settled = true;
        const current = this.tracker.tracks.get(targetKey);
        for (const snapshot of [track, current]) {
          if (!snapshot || snapshot.alertToken !== token) continue;
          snapshot.announcedLevel = ok ? level : null;
          snapshot.emergencyAlerted = ok && level === 'emergency';
          snapshot.alertToken = null;
        }
        track.audioDelivered = Boolean(ok);
        track.alertDelivered = Boolean(ok || track.hapticDelivered);
        if (ok) this.recordTargetAlertDelivery('audio', targetClass, targetKey, activeTrial, dispatchedAt);
      };
    };

    const makeHapticCallback = () => ok => {
      if (ok) {
        track.hapticDelivered = true;
        track.alertDelivered = true;
        this.recordTargetAlertDelivery('haptic', targetClass, targetKey, activeTrial, dispatchedAt);
      }
    };

    if (becameEmergency) {
      this.lastAlertRecord = { key: alertSig, at: now };
      const accepted = this.audio.playSequence(plan.keys, {
        urgent: true,
        priority: 3,
        audioEnabled: settings.audioEnabled,
        language,
        fallbackPrompt: plan.fallbackPrompt,
        dedupeKey: plan.dedupeKey,
        emergencyKey: plan.emergencyKey,
        automaticObstacle: true,
        onResult: makeAudioCallback('emergency')
      });
      if (!settings.audioEnabled) {
        track.emergencyAlerted = true;
        track.announcedLevel = 'emergency';
      } else if (accepted && !track.audioDelivered) {
        track.announcedLevel = 'emergency';
      }
      this.audio.triggerEmergencyVibration(settings.hapticsEnabled, makeHapticCallback());
      this.addLog(`緊急警報：${getThreatDetailText(track)}`);
    } else if (becameWarning) {
      this.lastAlertRecord = { key: alertSig, at: now };
      const accepted = this.audio.playSequence(plan.keys, {
        urgent: false,
        priority: 2,
        audioEnabled: settings.audioEnabled,
        language,
        fallbackPrompt: plan.fallbackPrompt,
        dedupeKey: plan.dedupeKey,
        automaticObstacle: true,
        onResult: makeAudioCallback('warning')
      });
      if (!settings.audioEnabled || accepted) {
        track.announcedLevel = 'warning';
      }
      if (headHeightThreat) {
        this.audio.triggerHeadHazardVibration(settings.hapticsEnabled, makeHapticCallback());
      }
      this.addLog(Number.isFinite(dist)
        ? `距離警示：${getWarningMessage(track, settings.speechLanguage)}`
        : '距離警示：偵測到障礙物，但距離不確定');
    } else if (becameAmbient) {
      this.lastAlertRecord = { key: alertSig, at: now };
      const accepted = this.audio.playSequence(plan.keys, {
        urgent: false,
        priority: 1,
        audioEnabled: settings.audioEnabled,
        language,
        fallbackPrompt: plan.fallbackPrompt,
        dedupeKey: plan.dedupeKey,
        automaticObstacle: true,
        onResult: makeAudioCallback('ambient')
      });
      if (!settings.audioEnabled || accepted) {
        track.announcedLevel = 'ambient';
      }
    }

    if (!becameEmergency && track.threatLevel !== 'ambient' && Number.isFinite(track.distance)) {
      if (headHeightThreat && !becameWarning) {
        this.audio.triggerHeadHazardVibration(settings.hapticsEnabled, makeHapticCallback());
      } else if (!headHeightThreat) {
        this.audio.triggerDistancePulse(track.distance, settings.hapticsEnabled, makeHapticCallback());
      }
    }
  },

  drawOverlay(frame, trackPairs, settings) {
    if (!this.overlayCtx) return;
    const ctx = this.overlayCtx;
    const cw = this.canvasWidth;
    const ch = this.canvasHeight;
    ctx.clearRect(0, 0, cw, ch);

    const scaleX = cw / frame.width;
    const scaleY = ch / frame.height;
    if(frame.upperBox){
      const [x,y,w,h]=frame.upperBox
      ctx.save()
      ctx.strokeStyle='#fde68a'
      ctx.lineWidth=2
      ctx.setLineDash([4,4])
      ctx.strokeRect(x*scaleX,y*scaleY,w*scaleX,h*scaleY)
      ctx.restore()
    }
    if(frame.scanRegion){
      const r=frame.scanRegion
      ctx.save()
      ctx.strokeStyle='rgba(116,239,207,0.8)'
      ctx.setLineDash([5,5])
      ctx.lineWidth=1.5
      ctx.strokeRect(r.x*scaleX,r.y*scaleY,r.width*scaleX,r.height*scaleY)
      ctx.restore()
    }
    if (frame.mode === 'demo') {
      ctx.save()
      ctx.scale(scaleX,scaleY)
      drawStreet(ctx,this.data.step)
      ctx.restore()
    }
    const partition = geometry.getScenePartition(frame.width, frame.height, frame.pose, settings);

    // Item 10: Projected walking corridor trapezoid
    ctx.save();
    const horizonY = Math.max(ch * 0.25, Math.min(ch * 0.72, partition.horizonY * scaleY));
    ctx.fillStyle = 'rgba(116, 239, 207, 0.08)';
    ctx.strokeStyle = 'rgba(116, 239, 207, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cw * 0.18, ch);
    ctx.lineTo(cw * 0.36, horizonY);
    ctx.lineTo(cw * 0.64, horizonY);
    ctx.lineTo(cw * 0.82, ch);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
    ctx.beginPath();
    ctx.moveTo(0, partition.headChestBoundaryY * scaleY);
    ctx.lineTo(cw, partition.headChestBoundaryY * scaleY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.beginPath();
    ctx.moveTo(0, partition.groundBoundaryY * scaleY);
    ctx.lineTo(cw, partition.groundBoundaryY * scaleY);
    ctx.stroke();
    ctx.restore();

    trackPairs.forEach(({ track }) => {
      const [bx, by, bw, bh] = track.bbox;
      const x = bx * scaleX;
      const y = by * scaleY;
      const w = bw * scaleX;
      const h = bh * scaleY;

      const color = !track.confirmed
        ? '#94a3b8'
        : track.threatLevel === 'emergency'
          ? '#ef4444'
          : track.threatLevel === 'warning'
            ? '#f59e0b'
            : '#22c55e';

      ctx.strokeStyle = color;
      ctx.lineWidth = track.confirmed ? 3 : 2;
      ctx.strokeRect(x, y, w, h);

      const dist = getReliableThreatDistance(track);
      const objLabel = (track.fromHeadScan?'補掃 · ':'')+getAlertLabel(track, settings.speechLanguage);
      const ttcPart = (track.walkingPath && track.walkingPath.inPath && track.ttc && (track.ttc.source === 'velocity' || track.ttc.source === 'expansion') && Number.isFinite(track.ttc.seconds))
        ? ` TTC ${track.ttc.seconds.toFixed(1)}s`
        : '';
      const hh = track.headHazard;
      const headSuffix = (hh && Number.isFinite(hh.bottomHeightMeters))
        ? ((hh.status === 'overhead_clear' || (hh.status === 'head_collision' && hh.bottomHeightMeters >= 0.95))
            ? ` 底${hh.bottomHeightMeters.toFixed(1)}m`
            : ((hh.status === 'upper_body' || hh.status === 'head_collision') && Number.isFinite(hh.topHeightMeters))
              ? ` 高${hh.bottomHeightMeters.toFixed(1)}-${hh.topHeightMeters.toFixed(1)}m`
              : '')
        : '';
      const tag = Number.isFinite(dist)
        ? `${objLabel} ${dist.toFixed(1)}m · R${track.riskScore}${ttcPart}${headSuffix}`
        : `${objLabel} · R${track.riskScore}`;

      ctx.font = 'bold 12px sans-serif';
      const textWidth = ctx.measureText(tag).width + 12;
      const tagY = Math.max(0, y - 22);
      const tagX = Math.max(0,Math.min(x,cw-textWidth));
      ctx.fillStyle = color;
      ctx.fillRect(tagX, tagY, textWidth, 20);
      ctx.fillStyle = '#041a2b';
      ctx.fillText(tag, tagX + 6, tagY + 14);
    });
  },

  async analyzePhoto(id) {
    const settings = storage.loadSettings();
    const now = Date.now();
    if (this.data.kimiBusy) return;
    if (now - this.kimiLastRequest < THRESHOLDS.KIMI_COOLDOWN_MS) {
      wx.showToast({ title: '請稍候 2 秒再分析', icon: 'none' });
      return;
    }
    if (!/^https:\/\//i.test(settings.kimiProxyUrl)) {
      wx.showModal({title:'尚未設定 HTTPS 代理',content:'照片及 API Key 只會透過 HTTPS 傳送。請先到設定更新網址。',showCancel:false})
      return
    }
    if (!settings.kimiApiKey) {
      wx.showModal({
        title: '尚未設定 Kimi API Key',
        content: '請先前往「模型與設定」頁面輸入 Kimi API Key 與代理網址。',
        showCancel: false
      });
      return;
    }

    this.kimiLastRequest = now;
    this.setData({ kimiBusy: true, kimiResult: 'Kimi 正在分析鏡頭畫面...' });

    try {
      let tempPath = '';
      if (!this.data.demoMode && this.data.cameraMounted) {
        const cam = this.cameraContext || wx.createCameraContext();
        // Suspend frame watchdog during takePhoto and guard takePhoto with its own independent timeout.
        this.kimiPhotoActive = true;
        clearTimeout(this.deadline);
        try {
          tempPath = await new Promise((resolve, reject) => {
            let settled = false;
            this.kimiPhotoTimer = setTimeout(() => {
              if (settled) return;
              settled = true;
              reject(new Error('拍照逾時，請重試'));
            }, THRESHOLDS.KIMI_PHOTO_TIMEOUT_MS);
            cam.takePhoto({
              quality: 'low',
              success: res => {
                if (settled) return;
                settled = true;
                clearTimeout(this.kimiPhotoTimer);
                this.kimiPhotoTimer = null;
                resolve(res.tempImagePath);
              },
              fail: err => {
                if (settled) return;
                settled = true;
                clearTimeout(this.kimiPhotoTimer);
                this.kimiPhotoTimer = null;
                reject(new Error((err && err.errMsg) || '拍照失敗'));
              }
            });
          });
        } finally {
          clearTimeout(this.kimiPhotoTimer);
          this.kimiPhotoTimer = null;
          this.kimiPhotoActive = false;
          if (this.active(id)) {
            this.frameTimes = [];
            clearTimeout(this.deadline);
            this.deadline = setTimeout(() => this.fail(id, '鏡頭畫面或推論已中斷，請重新啟動。'), THRESHOLDS.STEADY_WATCHDOG_MS);
          }
        }
      } else {
        throw new Error('模擬模式下無法拍攝真實鏡頭影像，請於真機或關閉模擬模式後使用 Kimi 分析');
      }

      const dataUrl = await kimi.fileToBase64DataUrl(tempPath);
      if (!this.active(id)) return
      const text = await kimi.analyzeSceneWithKimi({
        proxyUrl: settings.kimiProxyUrl,
        apiKey: settings.kimiApiKey,
        imageDataUrl: dataUrl,
        language: settings.speechLanguage
      });
      if (!this.active(id)) return
      this.setData({ kimiResult: text });
      this.addLog(`Kimi AI 判讀：${text}`);
    } catch (err) {
      if (!this.active(id)) return
      const msg = err.message || 'Kimi 連線失敗';
      this.setData({ kimiResult: `分析失敗：${msg}` });
      this.addLog(`Kimi 分析失敗：${msg}`);
    } finally {
      if (this.active(id)) this.setData({ kimiBusy: false });
    }
  },

  onShareAppMessage() {
    return {
      title: 'UrbanEye · 澳門視障出行安全助手（離線 AI + 三語動態警報）',
      path: '/pages/index/index'
    };
  },

  onShareTimeline() {
    return {
      title: 'UrbanEye · 澳門街道視障障礙偵測與碰撞預警小程序'
    };
  }
});
