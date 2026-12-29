const { APP_VERSION, LANGUAGES, ALGORITHM_MODES, getClassLabel } = require('../../utils/constants');
const storage = require('../../utils/storage');
const { getDetector, detectors } = require('../../utils/detectors');
const kimi = require('../../utils/kimi');
const diagnostics = require('../../utils/diagnostics');
const { ensureLanguagePack, getObjectPhraseKey } = require('../../utils/phrases');
const { AlertAudioManager } = require('../../utils/audio');
const { runExpansionCheck } = require('../../utils/expansion');

const DYNAMIC_SAMPLES = [
  { key: 'emergency', label: '緊急：正前方電單車停步', keys: ['level_stop', 'dir_center', 'obj_motorcycle', 'dist_1'] },
  { key: 'head', label: '頭部：左前方招牌約兩米', keys: ['dir_left', 'zone_head', 'obj_protruding_signboard', 'dist_2', 'level_slow'] },
  { key: 'ttc', label: '碰撞預警：電單車即將碰撞', keys: ['level_stop', 'dir_center', 'obj_motorcycle', 'ttc_soon'] }
];

const PROMPT_LIST = [
  { key: 'emergencyStop', label: '緊急停步' },
  { key: 'approaching', label: '快速接近' },
  { key: 'headHeightObstacle', label: '頭部高度障礙' },
  { key: 'obstacleAhead', label: '前方障礙物' },
  { key: 'distanceUncertain', label: '距離不確定' },
  { key: 'engineSwitching', label: '引擎切換' },
  { key: 'detectionPaused', label: '偵測已暫停' }
];

Page({
  data: {
    headScanEnabled: false,
    expansionEnabled: false,
    checkRows: [],
    appVersion: APP_VERSION,
    recordEnabled: false,
    audioEnabled: true,
    hapticsEnabled: true,
    lowPowerMode: false,
    languageNames: LANGUAGES.map(l => l.name),
    languageIndex: 0,
    algorithmNames: ALGORITHM_MODES.map(m => m.name),
    algorithmIndex: 0,
    algorithmSummary: ALGORITHM_MODES[0].summary,
    modelCached: false,
    modelStatusText: '檢查中...',
    modelDownloadUrl: '',
    downloading: false,
    downloadProgress: 0,
    kimiProxyUrl: '',
    kimiApiKey: '',
    promptList: PROMPT_LIST,
    dynamicSamples: DYNAMIC_SAMPLES,
    selfCheckBusy: false,
    selfCheckPassed: false,
    selfCheckItems: [],
    selfCheckReportText: '',
    networkStatusText: '檢查中…',
    enduranceText: '尚無長時間運行紀錄（真機偵測滿 5 秒後自動紀錄時長、幀數與耗電）。',
    hasEnduranceCsv: false,
    privacyStorageText: ''
  },

  onLoad() {
    this.app = getApp();
    this.audio = new AlertAudioManager();
  },

  onShow() {
    this.refreshState();
  },

  onUnload() {
    this.cancelSelfCheck();
    if (this.audio) this.audio.destroy();
  },

  onHide() {
    this.voicePreviewId = (this.voicePreviewId || 0) + 1;
    this.cancelSelfCheck();
    this.audio.stop();
  },

  cancelSelfCheck() {
    if (!this.selfCheckTask) return;
    this.selfCheckTask.cancel();
    this.selfCheckTask = null;
    this.setData({ selfCheckBusy: false, selfCheckReportText: '' });
  },

  refreshState() {
    const settings = storage.loadSettings();
    const detector = getDetector(settings.modelMode);
    if (this.detector !== detector) {
      this.setData({modelName:detector.name, expectedSizeMB:detector.store.expectedSizeMB, isCoco:detector.key==='coco',
        objectNames:detector.classes.map(name => getClassLabel(name)), objectIndex:0,
        selfCheckPassed:false, selfCheckItems:[], selfCheckReportText:''});
      this.detector = detector;
    }
    const cached = detector.store.hasLocalModel();
    const sizeMB = this.detector.store.getLocalModelSizeMB();
    const nativeSupported = typeof wx.createInferenceSession === 'function';
    const statusText = cached
      ? `模型已快取於本機（${sizeMB || '?'} MB）${nativeSupported ? ' · 推論狀態請見系統檢查' : ' · 環境不支援原生推論'}`
      : '尚未快取 ' + detector.name + '，可按下方安裝';

    const langIdx = Math.max(0, LANGUAGES.findIndex(l => l.key === settings.speechLanguage));
    const algoIdx = Math.max(0, ALGORITHM_MODES.findIndex(m => m.key === (settings.algorithmMode || 'full_fusion')));
    const endur = storage.loadEnduranceSummary();
    let enduranceText = '尚無長時間運行紀錄（真機偵測滿 5 秒後自動紀錄時長、幀數與耗電）。';
    if (endur) {
      const mins = Math.floor(endur.durationSec / 60);
      const secs = endur.durationSec % 60;
      const durStr = mins > 0 ? `${mins} 分 ${secs} 秒` : `${secs} 秒`;
      const batStr = Number.isFinite(endur.drain)
        ? ` · 耗電 ${endur.drain}%${endur.durationSec>=600 && Number.isFinite(endur.drainPerHour) ? `（估 ${endur.drainPerHour}%/小時）` : ''}`
        : '';
      const lastModel = endur.modelMode === 'coco' && endur.modelVersion !== getDetector('coco').version
        ? '舊版 COCO-SSD' : getDetector(endur.modelMode).name;
      const measured = Number.isFinite(endur.runFps)
        ? ` · 全程 ${endur.runFps.toFixed(1)} FPS${endur.offlineContinuous ? ' · 各次取樣均離線(none)' : ' · 啟動網絡 ' + endur.startNetworkType}`
        : '';
      const audioS = endur.audioStats;
      const audioStr = audioS && audioS.sequencesRequested > 0
        ? ` · 語音回調完成 ${audioS.sequencesDelivered}/${audioS.sequencesRequested} (${audioS.deliveryRatePct}%${endur.recorder && audioS.stallsRecovered ? '，恢復 ' + audioS.stallsRecovered : ''})`
        : '';
      enduranceText = `上次運行 ${endur.appVersion || "版本未記錄"} ${lastModel}${measured} · ${durStr} · 共 ${endur.totalFrames} 幀 · ${endur.lowPowerMode ? '低耗電' : '標準'}${batStr}${audioStr}`;
      if (audioS && Number.isFinite(audioS.alertRequests)) {
        enduranceText += `\nA2 自動警報 · 請求 ${audioS.alertRequests} · 起播 ${audioS.alertStarted} · 關鍵回調 ${audioS.alertCompleted}` +
          `\n全部語音 · 中斷 ${audioS.interruptions} · 取消 ${audioS.cancelledBeforeDelivery} · 逾時 ${audioS.stallsDetected} · 出錯 ${audioS.clipsErrored} · 備援片段 ${audioS.webEnded}/${audioS.webAttempts}`;
      }
      const tm = endur.stagesMs;
      if (tm && tm.frames) {
        enduranceText += `\n${endur.firstFrameShape} · 平均每幀（毫秒）縮圖 ${tm.pre} · 推論 ${tm.infer} · 解碼 ${tm.decode}`;
      }
    }

    const recCount = storage.loadExperimentRecords().length;
    const learnedCount = Object.keys(storage.loadLearnedHeights()).length;
    const modelMB = detectors.reduce((sum,d)=>sum + Number(d.store.getLocalModelSizeMB()),0);
    const privacyStorageText = `本機儲存：模型合計 ${modelMB.toFixed(2)} MB · 實驗數值 ${recCount} 筆 · 學習高度 ${learnedCount} 類 · 照片 0 張`;

    this.setData({
      recordEnabled: !!settings.recordEnabled,
      audioEnabled: settings.audioEnabled,
      hapticsEnabled: settings.hapticsEnabled,
      lowPowerMode: !!settings.lowPowerMode,
      headScanEnabled: settings.headScanEnabled === true,
      expansionEnabled: !!settings.expansionEnabled,
      languageIndex: langIdx,
      algorithmIndex: algoIdx,
      algorithmSummary: ALGORITHM_MODES[algoIdx].summary,
      modelCached: cached,
      modelStatusText: statusText,
      modelDownloadUrl: settings.modelDownloadUrl,
      kimiProxyUrl: settings.kimiProxyUrl,
      kimiApiKey: settings.kimiApiKey,
      enduranceText,
      hasEnduranceCsv: Boolean(endur && endur.totalFrames > 0),
      privacyStorageText
    });

    diagnostics.getNetworkStatus().then(net => {
      const text = net.isOffline
        ? (cached ? '目前離線（模型已快取）' : '目前離線（尚未快取模型）')
        : `目前在線（${net.networkType}）`;
      this.setData({ networkStatusText: text });
    });
  },

  onRecordChange(e) {
    const recordEnabled = !!e.detail.value;
    this.app.updateSettings({ recordEnabled });
    this.setData({ recordEnabled });
  },

  onExpansionChange(e) {
    const expansionEnabled=!!e.detail.value;
    this.app.updateSettings({expansionEnabled});
    this.setData({expansionEnabled});
  },
  onRunExpansionCheck() {
    this.setData({checkRows:runExpansionCheck()});
  },
  onHeadScanChange(e) {
    const headScanEnabled=!!e.detail.value;
    this.app.updateSettings({headScanEnabled});
    this.setData({headScanEnabled});
  },
  onEnableFullScan() {
    this.app.updateSettings({algorithmMode:'full_fusion',lowPowerMode:false,headScanEnabled:true});
    this.refreshState();
    wx.showToast({title:'已啟用完整融合及補掃',icon:'none'});
  },
  onLowPowerChange(e) {
    const lowPowerMode = !!e.detail.value;
    this.app.updateSettings({ lowPowerMode });
    this.setData({ lowPowerMode });
    this.app.addLog(lowPowerMode ? '已開啟低耗電模式（關閉預覽繪製並調降推論頻率）' : '已關閉低耗電模式');
  },

  onLanguageChange(e) {
    this.voicePreviewId = (this.voicePreviewId || 0) + 1;
    const idx = Number(e.detail.value) || 0;
    const lang = (LANGUAGES[idx] || LANGUAGES[0]).key;
    this.app.updateSettings({ speechLanguage: lang });
    this.setData({ languageIndex: idx });
    ensureLanguagePack(lang).then(ok => {
      wx.showToast({ title: ok ? `語音已切換：${LANGUAGES[idx].name}` : '多語言分包載入中，暫用廣東話', icon: 'none' });
      if (ok && this.data.audioEnabled) {
        this.audio.playSequence(['state_start'], { urgent: true, priority: 2, audioEnabled: true, language: lang, dedupeKey: 'set-lang-' + lang });
      }
    });
  },

  onAlgorithmModeChange(e) {
    const idx = Number(e.detail.value) || 0;
    const mode = ALGORITHM_MODES[idx] || ALGORITHM_MODES[0];
    this.app.updateSettings({ algorithmMode: mode.key });
    this.setData({ algorithmIndex: idx, algorithmSummary: mode.summary });
    this.app.addLog(`演算法模式已切換為：${mode.short}`);
    wx.showToast({ title: `已切換：${mode.short}`, icon: 'success' });
  },

  async onInstall() {
    if (this.data.downloading) return;
    this.setData({ downloading: true, downloadProgress: 0 });
    try {
      await this.detector.store.installBundled(p => this.setData({ downloadProgress: p }));
      this.refreshState();
      wx.showToast({ title: '模型已核對', icon: 'success' });
    } catch (e) {
      wx.showModal({ title: '安裝失敗', content: e.message, showCancel: false });
    } finally {
      this.setData({ downloading: false, downloadProgress: 0 });
    }
  },

  onAudioEnabledChange(e) {
    const val = Boolean(e.detail.value);
    this.app.updateSettings({ audioEnabled: val });
    this.setData({ audioEnabled: val });
  },

  onHapticsEnabledChange(e) {
    const val = Boolean(e.detail.value);
    this.app.updateSettings({ hapticsEnabled: val });
    this.setData({ hapticsEnabled: val });
  },

  onModelUrlInput(e) {
    this.setData({ modelDownloadUrl: e.detail.value });
  },

  async onDownloadModel() {
    const url = (this.data.modelDownloadUrl || '').trim();
    if (!url) {
      wx.showToast({ title: '請輸入模型網址', icon: 'none' });
      return;
    }
    this.app.updateSettings({ modelDownloadUrl: url });
    this.setData({ downloading: true, downloadProgress: 0 });

    try {
      await this.detector.store.downloadModelToLocal(url, progress => {
        this.setData({ downloadProgress: progress });
      });
      this.app.addLog('已核對並快取 v41-11cls-480 模型');
      wx.showToast({ title: '模型下載完成', icon: 'success' });
      this.refreshState();
    } catch (err) {
      wx.showModal({
        title: '下載失敗',
        content: err.message + ' 可改用內建模型或匯入 v41-11cls-480。',
        showCancel: false
      });
    } finally {
      this.setData({ downloading: false });
    }
  },

  onImportModel() {
    if (typeof wx.chooseMessageFile !== 'function') {
      wx.showToast({ title: '此環境不支援從聊天匯入', icon: 'none' });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['onnx'],
      success: async res => {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file) return;
        try {
          await this.detector.store.importModelFromFile(file.path);
          this.app.addLog('已從聊天匯入 yolov11best.onnx');
          wx.showToast({ title: '匯入成功', icon: 'success' });
          this.refreshState();
        } catch (err) {
          wx.showToast({ title: err.message || '匯入失敗', icon: 'none' });
        }
      }
    });
  },

  onDeleteModel() {
    if (!this.detector.store.removeLocalModel()) return wx.showToast({ title: '未能刪除模型', icon: 'none' });
    this.app.addLog('已刪除本機 ONNX 模型快取');
    this.refreshState();
    wx.showToast({ title: '已刪除快取', icon: 'success' });
  },

  async onTestServer() {
    const url = (this.data.modelDownloadUrl || this.data.kimiProxyUrl || '').trim();
    try {
      const info = await kimi.checkHelperHealth(url);
      wx.showModal({
        title: '伺服器連線正常',
        content: `服務：${info.service}\nONNX 模型檔案：${info.modelReady ? '已找到' : '未找到'}`,
        showCancel: false
      });
    } catch (err) {
      wx.showModal({
        title: '無法連線至本地伺服器',
        content: `錯誤：${err.message}\n請在專案目錄執行：node server/local-helper.js`,
        showCancel: false
      });
    }
  },

  onKimiUrlInput(e) {
    this.setData({ kimiProxyUrl: e.detail.value });
  },

  onKimiKeyInput(e) {
    this.setData({ kimiApiKey: e.detail.value });
  },

  onSaveKimiConfig() {
    this.app.updateSettings({
      kimiProxyUrl: (this.data.kimiProxyUrl || '').trim(),
      kimiApiKey: (this.data.kimiApiKey || '').trim(),
      modelDownloadUrl: (this.data.modelDownloadUrl || '').trim()
    });
    this.app.addLog('已更新 Kimi AI 設定');
    wx.showToast({ title: '設定已儲存', icon: 'success' });
  },

  onPlaySamplePrompt(e) {
    const key = e.currentTarget.dataset.key;
    this.audio.stop();
    this.audio.playPrompt(key, true, true);
  },

  onObjectChoice(e) {
    const index = Number(e.detail.value);
    if (Number.isInteger(index) && this.detector.classes[index]) this.setData({objectIndex:index});
  },

  async onPlayObject() {
    const id = this.voicePreviewId = (this.voicePreviewId || 0) + 1;
    const name = this.detector.classes[this.data.objectIndex];
    const key = getObjectPhraseKey(name);
    const lang = (LANGUAGES[this.data.languageIndex] || LANGUAGES[0]).key;
    const ready = await ensureLanguagePack(lang);
    if (this.voicePreviewId !== id) return;
    if (!ready || !key) return wx.showToast({title:'未能載入語音，請聯網重試',icon:'none'});
    this.audio.stop();
    this.audio.playSequence([key], {urgent:true,priority:3,audioEnabled:true,language:lang,
      dedupeKey:'preview-'+key+'-'+id, onResult:ok=>{
        if (!ok && this.voicePreviewId===id) wx.showToast({title:'未能播放物件名稱',icon:'none'});
      }});
  },

  onPlayDynamicSample(e) {
    const key = e.currentTarget.dataset.key;
    const sample = DYNAMIC_SAMPLES.find(item => item.key === key);
    if (!sample) return;
    const lang = (LANGUAGES[this.data.languageIndex] || LANGUAGES[0]).key;
    this.audio.stop();
    ensureLanguagePack(lang).then(() => {
      this.audio.playSequence(sample.keys, { urgent: true, priority: 3, audioEnabled: true, language: lang, dedupeKey: 'sample-' + key });
      if (key === 'emergency' || key === 'ttc') this.audio.triggerEmergencyVibration(this.data.hapticsEnabled);
      else if (key === 'head') this.audio.triggerHeadHazardVibration(this.data.hapticsEnabled);
    });
  },

  async onRunSelfCheck() {
    if (this.data.selfCheckBusy) return;
    const lang = (LANGUAGES[this.data.languageIndex] || LANGUAGES[0]).key;
    this.setData({ selfCheckBusy: true, selfCheckPassed: false, selfCheckItems: [], selfCheckReportText: '正在自動檢查鏡頭、模型、感測器、提示音與離線狀態…' });
    const task = diagnostics.startSelfCheck({
      modelMode: (this.detector || getDetector(storage.loadSettings().modelMode)).key,
      frames: 5,
      language: lang,
      playAudioTest: this.data.audioEnabled,
      hapticsEnabled: this.data.hapticsEnabled,
      audioManager: this.audio
    });
    this.selfCheckTask = task;
    try {
      const report = await task.promise;
      if (this.selfCheckTask !== task) return;
      const text = diagnostics.formatSelfCheckReport(report);
      this.setData({
        selfCheckPassed: report.passed,
        selfCheckItems: report.items || [],
        selfCheckReportText: text
      });
      this.app.addLog(report.passed
        ? `自動系統檢查通過（${report.device.platform} · 均 ${report.metrics.avgMs}ms · 最慢 ${report.metrics.maxMs}ms）`
        : report.cameraPending ? '推論通過，鏡頭權限待確認。'
        : `系統檢查發現待處理項目：${report.error || '請查看清單'}`);
      this.refreshState();
    } catch (err) {
      if (this.selfCheckTask !== task) return;
      this.setData({
        selfCheckPassed: false,
        selfCheckReportText: err.message || '系統檢查未完成，請重試。'
      });
    } finally {
      if (this.selfCheckTask === task) {
        this.selfCheckTask = null;
        this.setData({ selfCheckBusy: false });
      }
    }
  },

  onCopyEnduranceCsv() {
    const endur = storage.loadEnduranceSummary();
    if (!endur) return;
    const lines = [
      `# UrbanEye ${endur.appVersion || APP_VERSION} 壓測摘要,model=${endur.modelMode}/${endur.modelVersion},durSec=${endur.durationSec},frames=${endur.totalFrames},runFps=${endur.runFps},startNet=${endur.startNetworkType},endNet=${endur.endNetworkType || endur.startNetworkType},offlineContinuous=${Boolean(endur.offlineContinuous)},startBat=${endur.startBattery},endBat=${endur.endBattery},drain=${endur.drain},audioReq=${endur.audioStats ? endur.audioStats.sequencesRequested : 0},audioDeliv=${endur.audioStats ? endur.audioStats.sequencesDelivered : 0},audioRate=${endur.audioStats ? endur.audioStats.deliveryRatePct : ''},audioStalls=${endur.audioStats ? (endur.audioStats.stallsDetected ?? endur.audioStats.stallsRecovered) : 0},recorder=${endur.recorder || 'original'},audioCounts=cumulative_callbacks,firstFrame=${endur.firstFrameShape || 'unknown'},elapsedMs=${endur.runMs ?? ''},finishedAt=${endur.finishedAt || ''}`,
      'minute,frames,fps,avgMs,p95Ms,battery,networkType,audioRequested,audioDelivered,audioStalls'
    ];
    const audio = endur.audioStats;
    const tm = endur.stagesMs;
    if (tm && tm.frames) lines[0] += `,stageFrames=${tm.frames},preMs=${tm.pre},inferMs=${tm.infer},decodeMs=${tm.decode}`;
    if (audio && Number.isFinite(audio.alertRequests)) {
      lines[0] += ',voiceBuild=A2,' + ['alertRequests','alertStarted','alertCompleted','interruptions',
        'cancelledBeforeDelivery','clipsAttempted','clipsPlayed','clipsEnded','clipsErrored','webAttempts','webEnded']
        .map(k => k + '=' + audio[k]).join(',');
    }
    (endur.buckets || []).forEach(b => {
      lines.push([b.minute, b.frames, b.fps, b.avgMs ?? '', b.p95Ms ?? '', b.battery ?? '', b.networkType ?? '', b.audioRequested ?? '', b.audioDelivered ?? '', b.audioStalls ?? ''].join(','));
    });
    wx.setClipboardData({
      data: lines.join('\n'),
      success() {
        wx.showToast({ title: '已複製壓測曲線 CSV', icon: 'success' });
      }
    });
  },

  onCopySelfCheckReport() {
    if (this.data.selfCheckBusy || !this.data.selfCheckReportText) return;
    wx.setClipboardData({
      data: this.data.selfCheckReportText,
      success() {
        wx.showToast({ title: '已複製系統檢查報告', icon: 'success' });
      }
    });
  },

  onResetAllPrivacyData() {
    wx.showModal({
      title: '清除全部本機資料？',
      content: '將清除設定、身高步速校準、實驗數據、自動學習高度與 Kimi API Key（保留已下載的模型檔案以免重下）。',
      confirmText: '確認清除',
      success: res => {
        if (!res.confirm) return;
        const fresh = storage.resetAllUserData();
        this.app.globalData.settings = fresh;
        this.app.globalData.experimentRecords = [];
        this.app.addLog('已清除全部本機私隱與設定資料');
        this.refreshState();
        wx.showToast({ title: '已清除本機資料', icon: 'success' });
      }
    });
  },

  onShareAppMessage() {
    return {
      title: 'UrbanEye · 澳門視障出行安全助手（離線物件偵測 + 三語動態語音 + TTC 預警）',
      path: '/pages/index/index'
    };
  },

  onShareTimeline() {
    return {
      title: 'UrbanEye · 微信小程序全球創新挑戰賽作品（離線端側 AI 導盲系統）'
    };
  }
});
