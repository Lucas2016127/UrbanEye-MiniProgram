const SETTINGS_KEY = 'urbaneye_settings_v1';
const LEARNED_HEIGHTS_KEY = 'urbaneye_learned_heights_v2';
const EXPERIMENT_RECORDS_KEY = 'urbaneye_experiment_records_v2';
const ENDURANCE_KEY = 'urbaneye_endurance_v1';
const CAMERA_AUTH_KEY = 'urbaneye_camera_auth_v1';

const DEFAULT_SETTINGS = {
  speechLanguage: 'yue-HK',
  modelMode: 'yolo',
  algorithmMode: 'full_fusion',
  lowPowerMode: false,
  headScanPolicy: 2,
  headScanEnabled: false,
  expansionEnabled: false,
  currentBatchId: 'B1',
  userHeightMeters: 1.7,
  cameraHeightMeters: 1.3,
  walkingSpeedMps: 1.1,
  cameraPreset: 'default',
  cameraHorizontalFovDeg: 60,
  cameraFocalLengthPixels: null,
  calibratedTargetHeight: null,
  calibratedClassName: '',
  previewEnabled: true,
  hapticsEnabled: true,
  audioEnabled: true,
  recordEnabled: false,
  modelDownloadUrl: 'http://127.0.0.1:8787/models/yolov11best.onnx',
  kimiProxyUrl: '',
  kimiApiKey: ''
};

function loadSettings() {
  try {
    const saved = wx.getStorageSync(SETTINGS_KEY);
    if (saved && typeof saved === 'object') {
      // Old calibration may have been calculated from the simulated camera.
      const settings = Object.assign({}, DEFAULT_SETTINGS, saved);
      delete settings.demoMode;
      settings.headScanEnabled = saved.headScanPolicy === 2 && saved.headScanEnabled === true;
      settings.headScanPolicy = 2;
      if (settings.algorithmMode === 'champion') settings.algorithmMode = 'full_fusion';
      if (settings.calibrationVersion !== 2 && (settings.cameraPreset === 'custom' || settings.calibratedClassName)) {
        Object.assign(settings, {cameraPreset: 'default', cameraHorizontalFovDeg: 60, cameraFocalLengthPixels: null,
          calibratedTargetHeight: null, calibratedClassName: ''});
      }
      return settings;
    }
  } catch (err) {
    console.warn('loadSettings failed', err);
  }
  return Object.assign({}, DEFAULT_SETTINGS);
}

function saveSettings(patch) {
  const next = Object.assign({}, loadSettings(), patch || {});
  try {
    wx.setStorageSync(SETTINGS_KEY, next);
  } catch (err) {
    console.warn('saveSettings failed', err);
  }
  return next;
}

function loadLearnedHeights() {
  try {
    const saved = wx.getStorageSync(LEARNED_HEIGHTS_KEY);
    if (saved && typeof saved === 'object') return saved;
  } catch (err) {
    console.warn('loadLearnedHeights failed', err);
  }
  return {};
}

function saveLearnedHeights(heights) {
  try {
    wx.setStorageSync(LEARNED_HEIGHTS_KEY, heights || {});
  } catch (err) {
    console.warn('saveLearnedHeights failed', err);
  }
}

function clearLearnedHeights() {
  try {
    wx.removeStorageSync(LEARNED_HEIGHTS_KEY);
  } catch (err) {
    console.warn('clearLearnedHeights failed', err);
  }
}

function loadExperimentRecords() {
  try {
    const saved = wx.getStorageSync(EXPERIMENT_RECORDS_KEY);
    if (Array.isArray(saved)) return saved;
  } catch (err) {
    console.warn('loadExperimentRecords failed', err);
  }
  return [];
}

function saveExperimentRecords(records) {
  try {
    const trimmed = Array.isArray(records) ? records.slice(0, 200) : [];
    wx.setStorageSync(EXPERIMENT_RECORDS_KEY, trimmed);
    return true;
  } catch (err) {
    console.warn('saveExperimentRecords failed', err);
    return false;
  }
}

function loadEnduranceSummary() {
  try {
    const saved = wx.getStorageSync(ENDURANCE_KEY);
    if (saved && typeof saved === 'object') return saved;
  } catch (err) {
    console.warn('loadEnduranceSummary failed', err);
  }
  return null;
}

function saveEnduranceSummary(summary) {
  try {
    wx.setStorageSync(ENDURANCE_KEY, summary || null);
    return true;
  } catch (err) {
    console.warn('saveEnduranceSummary failed', err);
    return false;
  }
}

function loadCameraAuthRecord() {
  try {
    const saved = wx.getStorageSync(CAMERA_AUTH_KEY);
    if (saved && typeof saved === 'object') return saved;
  } catch (err) {
    console.warn('loadCameraAuthRecord failed', err);
  }
  return null;
}

function saveCameraAuthRecord(record) {
  try {
    if (!record) {
      if (typeof wx.removeStorageSync === 'function') wx.removeStorageSync(CAMERA_AUTH_KEY);
      else wx.setStorageSync(CAMERA_AUTH_KEY, null);
    } else {
      wx.setStorageSync(CAMERA_AUTH_KEY, record);
    }
    return true;
  } catch (err) {
    console.warn('saveCameraAuthRecord failed', err);
    return false;
  }
}

function resetAllUserData() {
  const keys = [SETTINGS_KEY, LEARNED_HEIGHTS_KEY, EXPERIMENT_RECORDS_KEY, ENDURANCE_KEY, CAMERA_AUTH_KEY];
  keys.forEach(k => {
    try {
      if (typeof wx.removeStorageSync === 'function') wx.removeStorageSync(k);
      else wx.setStorageSync(k, null);
    } catch (err) {
      // ignore
    }
  });
  return Object.assign({}, DEFAULT_SETTINGS);
}

module.exports = {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  loadLearnedHeights,
  saveLearnedHeights,
  clearLearnedHeights,
  loadExperimentRecords,
  saveExperimentRecords,
  loadEnduranceSummary,
  saveEnduranceSummary,
  loadCameraAuthRecord,
  saveCameraAuthRecord,
  resetAllUserData
};
