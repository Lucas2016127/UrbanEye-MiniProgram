const { getDetector } = require('../../utils/detectors');
function matchModel(record,mode) {
  // Records predating the picker all used YOLO.
  if (mode === 'coco') return record.version === getDetector('coco').version;
  return !String(record.version || '').startsWith('coco-ssd-');
}
function archivedSsdRecords() {
  return storage.loadExperimentRecords().filter(r =>
    String(r.version || '').startsWith('coco-ssd-') && !matchModel(r,'coco'));
}
function selectedRecords() {
  const mode=storage.loadSettings().modelMode;
  return storage.loadExperimentRecords().filter(r=>matchModel(r,mode));
}
const { APP_VERSION, CAMERA_PRESETS, ALGORITHM_MODES, getClassLabel } = require('../../utils/constants');
const storage = require('../../utils/storage');
const geometry = require('../../utils/geometry');
const experiment = require('../../utils/experiment');
const csvUtil = require('../../utils/csv');

function currentRecord(r) {
  return r.appVersion === APP_VERSION && r.buildId === 'R3' && (r.kind!=='empty_window' || r.windowProtocol===2);
}
const SCOPE_FILTERS = [
  { key: 'all_new', name: '本版全部' },
  { key: 'full_fusion', name: '本版完整融合' },
  { key: 'standard', name: '本版標準多幀' },
  { key: 'baseline', name: '本版基線單幀' },
  { key: 'legacy', name: '未標記演算法' },
  { key: 'all', name: '全部版本（含舊版）' }
];

const SAMPLE_ANALYTICS = experiment.buildSampleAnalytics();

Page({
  data: {
    appVersion: APP_VERSION,
    userHeightInput: '1.70',
    walkingSpeedInput: '1.10',
    headBandText: '頭部撞擊高度帶：1.16m ~ 1.82m（高過 1.97m 視為高過頭頂）',
    dynamicThresholdText: '依步速 1.1 m/s：急停 < 1.41m · 放慢 < 2.94m',
    cameraHeightInput: '1.30',
    presetNames: CAMERA_PRESETS.map(p => p.name),
    presetIndex: 0,
    algorithmNames: ALGORITHM_MODES.map(m => m.name),
    algorithmIndex: 0,
    algorithmSummary: ALGORITHM_MODES[0].summary,
    scopeFilterNames: SCOPE_FILTERS.map(s => s.name),
    scopeFilterIndex: 0,
    batchFilterNames: ['全部批次'],
    batchFilterValues: ['all'],
    batchFilterIndex: 0,
    currentBatchId: 'B1',
    legacyFilterNote: '',
    calibrationStatus: '目前使用預設視角 60°',
    knownHeightInput: '1.7',
    knownDistanceInput: '2.0',
    learnedList: [],
    groundTruthInput: '',
    groundTruthStatus: '尚無標記真值。請在偵測後輸入捲尺實測距離。',
    sampleText: '',
    summary: { count: 0, mae: '未有配對', trials: 0, hits: 0, wrong: 0, missed: 0 },
    analytics: experiment.analytics([]),
    showingSampleChart: false,
    recordCount: 0
  },

  onReady() {
    this.initChartCanvas();
  },

  onShow() {
    this.app = getApp();
    this.setData({ groundTruthInput: '', groundTruthStatus: '每個鎖定目標只可標記一次。' });
    this.refreshState();
  },

  lockedSample() {
    const s = this.app.globalData.sample;
    return s && getDetector(s.frame.modelMode) === getDetector(storage.loadSettings().modelMode) && s.frame.mode === 'live' && Date.now() - s.frame.capturedAt < 120000 ? s : null;
  },

  initChartCanvas() {
    if (typeof wx.createSelectorQuery !== 'function') return;
    const query = wx.createSelectorQuery().in(this);
    query.select('#experimentChart')
      .fields({ node: true, size: true })
      .exec(res => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const width = res[0].width || 320;
        const height = res[0].height || 230;
        const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this.chartCtx = ctx;
        this.chartWidth = width;
        this.chartHeight = height;
        this.drawCharts(this.data.showingSampleChart ? SAMPLE_ANALYTICS : this.data.analytics);
      });
  },

  drawCharts(stats) {
    if (!this.chartCtx || !stats) return;
    const ctx = this.chartCtx;
    const w = this.chartWidth;
    const h = this.chartHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#091426';
    ctx.fillRect(0, 0, w, h);

    // 1. Recognition Rate Stacked Bar
    const pad = 12;
    const barW = w - pad * 2;
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(`1. 辨識率（命中 ${stats.hits} / 錯認 ${stats.wrong} / 漏報 ${stats.missed}）`, pad, 16);
    const totalTrials = Math.max(0, stats.trials || 0);
    const barY = 24;
    const barH = 16;
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(pad, barY, barW, barH);
    if (totalTrials > 0) {
      const hitW = (stats.hits / totalTrials) * barW;
      const wrongW = (stats.wrong / totalTrials) * barW;
      const missW = (stats.missed / totalTrials) * barW;
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(pad, barY, hitW, barH);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(pad + hitW, barY, wrongW, barH);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(pad + hitW + wrongW, barY, missW, barH);
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px sans-serif';
      ctx.fillText('尚無受控測試取樣', pad + 8, barY + 12);
    }

    // 2. Distance Error Bar Chart
    const errTop = 64;
    const errH = 56;
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(`2. 測距誤差（MAE ${stats.mae} · 均相對誤差 ${stats.meanAbsPctText}）`, pad, errTop - 6);
    ctx.fillStyle = '#111f35';
    ctx.fillRect(pad, errTop, barW, errH);
    const errors = stats.errorSeries || [];
    if (errors.length) {
      const maxErr = Math.max(0.5, ...errors.map(e => e.absErr));
      const slot = barW / errors.length;
      errors.forEach((item, i) => {
        const bh = Math.max(4, (item.absErr / maxErr) * (errH - 14));
        const bx = pad + i * slot + slot * 0.2;
        const bw = Math.max(6, slot * 0.6);
        ctx.fillStyle = item.absErr <= 0.25 ? '#74efcf' : item.absErr <= 0.5 ? '#f59e0b' : '#ef4444';
        ctx.fillRect(bx, errTop + errH - bh - 4, bw, bh);
      });
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px sans-serif';
      ctx.fillText('標記捲尺實測真值後自動繪製誤差分布', pad + 8, errTop + 32);
    }

    // 3. Latency Sparkline
    const latTop = 144;
    const latH = Math.max(52, h - latTop - 12);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(`3. 推論延遲趨勢（${stats.latencyText}）`, pad, latTop - 6);
    ctx.fillStyle = '#111f35';
    ctx.fillRect(pad, latTop, barW, latH);
    const lats = stats.latencySeries || [];
    if (lats.length >= 2) {
      const maxLat = Math.max(120, stats.p95Ms || 0, ...lats);
      if (Number.isFinite(stats.p95Ms)) {
        const p95Y = latTop + latH - 6 - (stats.p95Ms / maxLat) * (latH - 14);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.8)';
        ctx.beginPath();
        ctx.moveTo(pad, p95Y);
        ctx.lineTo(pad + barW, p95Y);
        ctx.stroke();
        ctx.restore();
      }
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      lats.forEach((ms, idx) => {
        const x = pad + 6 + (idx / (lats.length - 1)) * (barW - 12);
        const y = latTop + latH - 6 - (ms / maxLat) * (latH - 14);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '10px sans-serif';
      ctx.fillText('累計 2 筆以上實測幀後自動繪製延遲曲線', pad + 8, latTop + 30);
    }
  },

  refreshState() {
    const sample = this.lockedSample();
    const r = sample && sample.record;
    const sampleText = r
      ? r.objectName + ' · ' + (Number.isFinite(r.distanceMeters) ? r.distanceMeters.toFixed(2) + ' 米' : '距離不確定') + ' · ' + new Date(sample.frame.capturedAt).toTimeString().slice(0, 8)
      : '未鎖定目標或已過期';
    const settings = storage.loadSettings();
    const presetIdx = Math.max(0, CAMERA_PRESETS.findIndex(p => p.key === settings.cameraPreset));
    const algoIdx = Math.max(0, ALGORITHM_MODES.findIndex(m => m.key === (settings.algorithmMode || 'full_fusion')));
    const learned = storage.loadLearnedHeights();
    const learnedList = Object.keys(learned).map(className => ({
      className,
      label: getClassLabel(className, settings.speechLanguage),
      height: Number(learned[className]).toFixed(2)
    }));
    const allRecords = selectedRecords();
    const scopeKey = (SCOPE_FILTERS[this.data.scopeFilterIndex] || SCOPE_FILTERS[0]).key;
    const history=scopeKey==='all' || scopeKey==='legacy';
    const records=history?allRecords:allRecords.filter(currentRecord);
    const rawBatches = experiment.analytics(records, { scope: 'all', batchId: 'all' }).availableBatches;
    const batchFilterValues = rawBatches;
    const batchFilterNames = rawBatches.map(b => (b === 'all' ? '全部批次' : '批次 ' + b));
    const previousBatch=(this.data.batchFilterValues || [])[this.data.batchFilterIndex];
    const safeBatchIdx = Math.max(0,batchFilterValues.indexOf(previousBatch));
    const batchId = batchFilterValues[safeBatchIdx] || 'all';
    const analytics = experiment.analytics(records, { scope: scopeKey, batchId });
    const filteredSummary = experiment.summary(experiment.filterRecords(records, { scope: scopeKey, batchId }));
    const excluded=allRecords.length-records.length+(scopeKey==='all_new'?analytics.legacyCount:0);
    const legacyFilterNote=history?'跨版本查閱，統計可能混合不同版本。':
      excluded>0?'本頁已排除 '+excluded+' 筆舊版、舊空景流程或未標記紀錄。選「全部版本」可查看。':'';
    const showingSampleChart = records.length > 0 ? false : this.data.showingSampleChart;
    const statusText = settings.cameraFocalLengthPixels
      ? `已載入手動校準：視角約 ${Number(settings.cameraHorizontalFovDeg).toFixed(1)}°（焦距 ${Math.round(settings.cameraFocalLengthPixels)} px）`
      : `目前使用 ${CAMERA_PRESETS[presetIdx].name}，可直接測距。`;

    const userHeight = Number(settings.userHeightMeters || 1.7);
    const walkingSpeed = Number(settings.walkingSpeedMps || 1.1);
    const dyn = geometry.computeDynamicThresholds(walkingSpeed, 0);
    const chestH = (userHeight * 0.68).toFixed(2);
    const headTopH = (userHeight + 0.12).toFixed(2);
    const clearH = (userHeight + 0.27).toFixed(2);

    this.setData({
      modelName: getDetector(settings.modelMode).name,
      archivedCount: settings.modelMode === 'coco' ? archivedSsdRecords().length : 0,
      userHeightInput: userHeight.toFixed(2),
      walkingSpeedInput: walkingSpeed.toFixed(2),
      headBandText: `頭部撞擊高度帶：${chestH}m ~ ${headTopH}m（底高大於 ${clearH}m 視為高過頭頂）`,
      dynamicThresholdText: `依步速 ${walkingSpeed.toFixed(1)} m/s：急停 < ${dyn.emergencyMeters.toFixed(2)}m · 放慢 < ${dyn.warningMeters.toFixed(2)}m`,
      cameraHeightInput: Number(settings.cameraHeightMeters || 1.3).toFixed(2),
      presetIndex: presetIdx,
      algorithmIndex: algoIdx,
      algorithmSummary: ALGORITHM_MODES[algoIdx].summary,
      batchFilterNames,
      batchFilterValues,
      batchFilterIndex: safeBatchIdx,
      currentBatchId: settings.currentBatchId || 'B1',
      legacyFilterNote,
      calibrationStatus: statusText,
      learnedList,
      sampleText,
      summary: filteredSummary,
      analytics: showingSampleChart ? SAMPLE_ANALYTICS : analytics,
      showingSampleChart,
      recordCount: allRecords.length
    });
    this.drawCharts(showingSampleChart ? SAMPLE_ANALYTICS : analytics);
  },

  onScopeFilterChange(e) {
    this.setData({ scopeFilterIndex: Number(e.detail.value) || 0 });
    this.refreshState();
  },

  onBatchFilterChange(e) {
    this.setData({ batchFilterIndex: Number(e.detail.value) || 0 });
    this.refreshState();
  },

  onStartNewBatch() {
    const cur = (this.app.globalData.settings && this.app.globalData.settings.currentBatchId) || 'B1';
    const num = Number((cur.match(/\d+/) || [1])[0]) || 1;
    const next = 'B' + (num + 1);
    this.app.updateSettings({ currentBatchId: next });
    this.app.addLog(`已開啟新實驗批次：${next}`);
    this.refreshState();
    wx.showToast({ title: `新批次 ${next}`, icon: 'success' });
  },

  onToggleSampleChart() {
    const next = !this.data.showingSampleChart;
    this.setData({showingSampleChart:next});
    if (!next) return this.refreshState();
    this.setData({analytics:SAMPLE_ANALYTICS});
    this.drawCharts(SAMPLE_ANALYTICS);
  },

  onAlgorithmModeChange(e) {
    const idx = Number(e.detail.value) || 0;
    const mode = ALGORITHM_MODES[idx] || ALGORITHM_MODES[0];
    this.app.updateSettings({ algorithmMode: mode.key });
    this.app.addLog(`演算法對照模式切換為：${mode.short}`);
    this.setData({ algorithmIndex: idx, algorithmSummary: mode.summary });
    wx.showToast({ title: `已切換至${mode.short}`, icon: 'success' });
  },

  onUserHeightInput(e) {
    this.setData({ userHeightInput: e.detail.value });
  },

  onSaveUserHeight() {
    const val = Number(this.data.userHeightInput);
    if (!Number.isFinite(val) || val < 1.0 || val > 2.3) {
      wx.showToast({ title: '請輸入 1.0 ~ 2.3 米', icon: 'none' });
      return;
    }
    this.app.updateSettings({ userHeightMeters: val });
    this.app.addLog(`使用者身高設為 ${val.toFixed(2)} 米`);
    this.refreshState();
    wx.showToast({ title: '已儲存身高設定', icon: 'success' });
  },

  onEstimateCameraFromHeight() {
    const val = Number(this.data.userHeightInput);
    if (!Number.isFinite(val) || val < 1.0 || val > 2.3) {
      wx.showToast({ title: '請先輸入有效身高', icon: 'none' });
      return;
    }
    const cam = Math.round(val * 0.76 * 100) / 100;
    this.app.updateSettings({ userHeightMeters: val, cameraHeightMeters: cam });
    this.app.addLog(`按身高 ${val.toFixed(2)}m 推算胸前相機高度為 ${cam.toFixed(2)}m`);
    this.refreshState();
    wx.showToast({ title: `相機高度設為 ${cam.toFixed(2)}m`, icon: 'success' });
  },

  onWalkingSpeedInput(e) {
    this.setData({ walkingSpeedInput: e.detail.value });
  },

  onSaveWalkingSpeed() {
    const val = Number(this.data.walkingSpeedInput);
    if (!Number.isFinite(val) || val < 0.4 || val > 2.2) {
      wx.showToast({ title: '請輸入 0.4 ~ 2.2 米/秒', icon: 'none' });
      return;
    }
    this.app.updateSettings({ walkingSpeedMps: val });
    this.app.addLog(`步行速度設為 ${val.toFixed(2)} m/s`);
    this.refreshState();
    wx.showToast({ title: '已儲存步行速度', icon: 'success' });
  },

  onSelectSpeedPreset(e) {
    const val = Number(e.currentTarget.dataset.speed);
    if (!Number.isFinite(val)) return;
    this.app.updateSettings({ walkingSpeedMps: val });
    this.app.addLog(`步行速度設為 ${val.toFixed(1)} m/s`);
    this.refreshState();
    wx.showToast({ title: `步速設為 ${val.toFixed(1)} m/s`, icon: 'success' });
  },

  onHeightInput(e) {
    this.setData({ cameraHeightInput: e.detail.value });
  },

  onSaveCameraHeight() {
    const val = Number(this.data.cameraHeightInput);
    if (!Number.isFinite(val) || val < 0.3 || val > 3.0) {
      wx.showToast({ title: '請輸入 0.3 ~ 3.0 米', icon: 'none' });
      return;
    }
    this.app.updateSettings({ cameraHeightMeters: val });
    this.app.addLog(`相機高度設為 ${val.toFixed(2)} 米`);
    wx.showToast({ title: '已儲存相機高度', icon: 'success' });
  },

  onPresetChange(e) {
    const idx = Number(e.detail.value) || 0;
    const preset = CAMERA_PRESETS[idx] || CAMERA_PRESETS[0];
    this.app.updateSettings({
      cameraPreset: preset.key,
      cameraHorizontalFovDeg: preset.horizontalFovDeg,
      calibratedClassName: '', calibratedTargetHeight: null, cameraFocalLengthPixels: null
    });
    this.app.addLog(`套用相機預設：${preset.name}`);
    this.refreshState();
  },

  onKnownHeightInput(e) {
    this.setData({ knownHeightInput: e.detail.value });
  },

  onKnownDistanceInput(e) {
    this.setData({ knownDistanceInput: e.detail.value });
  },

  onCalibrateFromLatest() {
    const knownHeight = Number(this.data.knownHeightInput);
    const knownDistance = Number(this.data.knownDistanceInput);
    if (!Number.isFinite(knownHeight) || knownHeight <= 0 || !Number.isFinite(knownDistance) || knownDistance <= 0) {
      wx.showToast({ title: '請輸入有效的高度與距離', icon: 'none' });
      return;
    }

    const sample = this.lockedSample();
    const track = sample && sample.track;
    const frame = sample && sample.frame;
    const box = (track && (track.rawBbox || track.bbox)) || null;
    if (!track || !frame || !box || box[3] <= 0) {
      wx.showModal({
        title: '尚未偵測到目標物',
        content: '請先在「障礙提示」頁面啟動偵測，鎖定完整物件，兩分鐘內完成校準。',
        showCancel: false
      });
      return;
    }

    const [x, y, w, h] = box;
    if (x <= 6 || y <= 6 || x + w >= frame.width - 6 || y + h >= frame.height - 6) {
      return wx.showToast({ title: '物件靠近邊緣，請重新鎖定', icon: 'none' });
    }
    const boxHeight = box[3];
    const focalPx = (boxHeight * knownDistance) / knownHeight;
    const fovDeg = 2 * Math.atan(frame.width / (2 * focalPx)) * 180 / Math.PI;
    if (!Number.isFinite(fovDeg) || fovDeg < 20 || fovDeg > 130) {
      wx.showToast({ title: '校準結果超出合理視角範圍', icon: 'none' });
      return;
    }

    const learned = storage.loadLearnedHeights();
    learned[track.className] = Math.round(knownHeight * 100) / 100;
    storage.saveLearnedHeights(learned);

    this.app.updateSettings({
      calibrationVersion: 2, calibrationFrameWidth: frame.width, cameraPreset: 'custom',
      cameraFocalLengthPixels: focalPx,
      cameraHorizontalFovDeg: fovDeg,
      calibratedTargetHeight: knownHeight,
      calibratedClassName: track.className
    });
    this.app.globalData.sample = null;
    this.app.addLog(`手動校準完成：視角約 ${fovDeg.toFixed(1)}°`);
    wx.showToast({ title: '校準完成', icon: 'success' });
    this.refreshState();
  },

  onClearLearned() {
    storage.clearLearnedHeights();
    this.app.addLog('已清除自動學習類別高度');
    this.refreshState();
    wx.showToast({ title: '已重設', icon: 'success' });
  },

  onGroundTruthInput(e) {
    this.setData({ groundTruthInput: e.detail.value });
  },

  onMarkGroundTruth() {
    const gt = Number(this.data.groundTruthInput);
    if (!Number.isFinite(gt) || gt <= 0) {
      wx.showToast({ title: '請輸入有效的實測距離', icon: 'none' });
      return;
    }

    const sample = this.lockedSample();
    if (!sample) return wx.showToast({ title: '請重新鎖定真機目標', icon: 'none' });
    const estimated = sample.record.distanceMeters;
    const errorPct = Number.isFinite(estimated) ? ((estimated - gt) / gt) * 100 : null;
    const record = Object.assign({}, sample.record, { groundTruth: gt, errorPct, kind: 'label' });
    if (!experiment.save(this.app, record)) {
      return wx.showModal({ title: '未能儲存', content: '請檢查空間或匯出已滿的記錄。', showCancel: false });
    }
    this.app.globalData.sample = null;
    this.refreshState();
    const statusMsg = Number.isFinite(errorPct)
      ? `已標記真值 ${gt.toFixed(2)}m（估算 ${estimated.toFixed(2)}m，誤差 ${errorPct >= 0 ? '+' : ''}${errorPct.toFixed(1)}%）`
      : `已標記真值 ${gt.toFixed(2)}m（目前無有效估算距離）`;

    this.app.addLog(statusMsg);
    this.setData({
      groundTruthStatus: statusMsg
    });
  },

  onExportCsv() {
    return this.exportRows(selectedRecords());
  },

  onExportArchivedSsd() {
    return this.exportRows(archivedSsdRecords());
  },

  onClearArchivedSsd() {
    this.confirmClear('舊版 SSD', r => String(r.version || '').startsWith('coco-ssd-') && !matchModel(r,'coco'));
  },

  async exportRows(records) {
    if (!records.length) {
      wx.showToast({ title: '目前沒有實驗數據', icon: 'none' });
      return;
    }
    try {
      const { filePath, filename } = await csvUtil.exportCsvToFile(records);
      if (typeof wx.shareFileMessage === 'function') {
        wx.shareFileMessage({
          filePath,
          fileName: filename,
          fail: () => {
            wx.showModal({
              title: 'CSV 已儲存至本機快取',
              content: `檔案路徑：${filePath}\n（開發者工具可直接使用「複製 CSV」貼上至電腦）`,
              showCancel: false
            });
          }
        });
      } else {
        wx.showModal({
          title: 'CSV 已儲存',
          content: `檔案路徑：${filePath}`,
          showCancel: false
        });
      }
    } catch (err) {
      wx.showToast({ title: err.message || '匯出失敗', icon: 'none' });
    }
  },

  onCopyCsv() {
    const records = selectedRecords();
    if (!records.length) {
      wx.showToast({ title: '目前沒有實驗數據', icon: 'none' });
      return;
    }
    const csv = csvUtil.buildCsvContent(records);
    wx.setClipboardData({
      data: csv,
      success() {
        wx.showToast({ title: '已複製 CSV 到剪貼簿', icon: 'success' });
      }
    });
  },

  onClearRecords() {
    const detector = getDetector(storage.loadSettings().modelMode);
    this.confirmClear(detector.name, r => matchModel(r,detector.key));
  },

  confirmClear(name, matches) {
    wx.showModal({
      title: '清除' + name + '記錄？',
      content: '包括已配對的實測數據。需要保留時請先匯出。',
      confirmText: '清除',
      success: res => {
        if (!res.confirm) return;
        const keep=storage.loadExperimentRecords().filter(r=>!matches(r));
        if (!storage.saveExperimentRecords(keep)) return wx.showToast({ title: '清除失敗', icon: 'none' });
        this.app.globalData.experimentRecords = keep;
        this.refreshState();
        this.setData({ groundTruthStatus: '已清除' + name + '實驗數據。' });
      }
    });
  },

  onShareAppMessage() {
    const a = experiment.analytics(selectedRecords().filter(currentRecord));
    const title = a.totalRecords > 0
      ? `UrbanEye 實測報告：命中率 ${a.hitRateText} · 誤差 ${a.mae} · ${a.latencyText}`
      : 'UrbanEye · 個人化校準與演算法對照實驗平台';
    return { title, path: '/pages/calibration/calibration' };
  },

  onShareTimeline() {
    const a = experiment.analytics(selectedRecords().filter(currentRecord));
    return {
      title: a.totalRecords > 0
        ? `UrbanEye 實測數據：命中率 ${a.hitRateText}，MAE ${a.mae}（共 ${a.totalRecords} 筆）`
        : 'UrbanEye · 視障導盲演算法對照與測距校準'
    };
  }
});
