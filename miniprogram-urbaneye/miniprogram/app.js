const { APP_VERSION } = require('./utils/constants');
const storage = require('./utils/storage');

App({
  globalData: {
    appVersion: APP_VERSION,
    settings: null,
    sample: null,
    latestTrack: null,
    latestFrame: null,
    latestPredictions: [],
    experimentRecords: [],
    logs: []
  },

  onLaunch() {
    this.globalData.settings = storage.loadSettings();
    this.globalData.experimentRecords = storage.loadExperimentRecords();
    this.addLog('UrbanEye 微信小程序已啟動');
  },

  addLog(message) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: `${hh}:${mm}:${ss}`,
      message
    };
    this.globalData.logs.unshift(entry);
    if (this.globalData.logs.length > 60) {
      this.globalData.logs.length = 60;
    }
    return entry;
  },

  updateSettings(patch) {
    this.globalData.settings = storage.saveSettings(patch);
    return this.globalData.settings;
  }
});
