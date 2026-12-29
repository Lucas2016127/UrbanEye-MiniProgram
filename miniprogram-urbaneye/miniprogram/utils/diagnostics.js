const { APP_VERSION } = require('./constants');
const { getDetector } = require('./detectors');
const { ensureLanguagePack } = require('./phrases');
const storage = require('./storage');
const SELF_CHECK_TIMEOUT_MS = 15000;

function getDeviceSummary() {
  let device = {};
  let base = {};
  try {
    if (typeof wx.getDeviceInfo === 'function') device = wx.getDeviceInfo() || {};
    if (typeof wx.getAppBaseInfo === 'function') base = wx.getAppBaseInfo() || {};
    if (!device.platform && typeof wx.getSystemInfoSync === 'function') {
      const sys = wx.getSystemInfoSync() || {};
      device = Object.assign({}, sys, device);
      base = Object.assign({}, sys, base);
    }
  } catch (err) {
    // ignore
  }
  return {
    platform: device.platform || 'unknown',
    brand: device.brand || '',
    model: device.model || '',
    system: device.system || '',
    wechatVersion: base.version || '',
    sdkVersion: base.SDKVersion || ''
  };
}

function isSimulatorLimit(message) {
  return /开发者工具|開發者工具|devtools/i.test(message)
    && /不支持|不支援|暂不|暫不|真机|真機|not support/i.test(message);
}

function getNetworkStatus() {
  return new Promise(resolve => {
    if (typeof wx === 'undefined' || typeof wx.getNetworkType !== 'function') {
      resolve({ networkType: 'unknown', isOffline: false });
      return;
    }
    // The native bridge may never call either callback when reconnecting.
    const unknown = { networkType: 'unknown', isOffline: false };
    const timer = setTimeout(() => finish(unknown), 1500);
    function finish(value) {
      clearTimeout(timer);
      resolve(value);
    }
    try {
      wx.getNetworkType({
        success(res) {
          const networkType = (res && res.networkType) || 'unknown';
          finish({ networkType, isOffline: networkType === 'none' });
        },
        fail() {
          finish({ networkType: 'unknown', isOffline: false });
        }
      });
    } catch (_) { finish(unknown); }
  });
}

// iOS can report 15% as 15.000000953674316. Keep the measurement for
// calculations and round only the percentage shown in the self-check.
function batteryText(level) {
  return Number.isFinite(level) ? ` · 自檢取樣電量 ${Math.round(level)}%` : '';
}

function getBatteryStatus() {
  return new Promise(resolve => {
    if (typeof wx === 'undefined' || typeof wx.getBatteryInfo !== 'function') {
      resolve({ level: null, isCharging: null });
      return;
    }
    // The native bridge may never call either callback when reconnecting.
    const unknown = { level: null, isCharging: null };
    const timer = setTimeout(() => finish(unknown), 1500);
    function finish(value) {
      clearTimeout(timer);
      resolve(value);
    }
    try {
      wx.getBatteryInfo({
        success(res) {
          finish({
            level: res && res.level != null && Number.isFinite(Number(res.level)) ? Number(res.level) : null,
            isCharging: res ? Boolean(res.isCharging) : null
          });
        },
        fail() {
          finish({ level: null, isCharging: null });
        }
      });
    } catch (_) { finish(unknown); }
  });
}

function getSystemCameraAuthorization() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAppAuthorizeSetting === 'function') {
      const s = wx.getAppAuthorizeSetting() || {};
      if (typeof s.cameraAuthorized === 'string') return s.cameraAuthorized;
    }
  } catch (_) {
    // ignore
  }
  return '';
}

// Offline permission query can stall inside WeChat's wx.getSetting bridge.
// Use synchronous OS authorization and persisted real-camera proof as safe offline fallback.
function checkCameraPermission(interrupted) {
  return new Promise(resolve => {
    const osAuth = getSystemCameraAuthorization();
    if (osAuth === 'denied') {
      storage.saveCameraAuthRecord({ authorized: false, verifiedAt: new Date().toISOString(), source: 'os_denied' });
      resolve({ status: 'fail', detail: '系統相機權限已被拒絕，請於手機系統設定為微信開啟相機權限' });
      return;
    }
    const cached = storage.loadCameraAuthRecord();
    const fallbackIfStalled = () => {
      if (cached && cached.authorized === false) {
        return { status: 'warn', detail: '上次相機授權被拒絕，請在小程序設定重新確認。' };
      }
      if (cached && cached.authorized === true) {
        const proof = cached.source === 'camera_frame'
          ? '已驗證實機首幀'
          : (cached.source === 'camera_ready' ? '曾成功啟動鏡頭' : '曾完成權限查詢');
        return {
          status: 'pass',
          degradedOffline: true,
          detail: `離線沿用本機預授權紀錄（${proof}）`
        };
      }
      if (osAuth === 'authorized') {
        return {
          status: 'warn',
          detail: '系統已授權微信，小程序授權仍待確認。請在首頁啟動鏡頭。'
        };
      }
      return {
        status: 'warn',
        detail: '權限查詢逾時。請回「障礙提示」按「開始偵測」，查看最近動態有沒有鏡頭首幀紀錄。'
      };
    };
    const unknown = { status: 'warn', detail: '無法讀取鏡頭權限，請在開始偵測時確認。' };
    if (typeof wx === 'undefined' || typeof wx.getSetting !== 'function') {
      resolve(cached && cached.authorized === true ? fallbackIfStalled() : unknown);
      return;
    }
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(fallbackIfStalled()), 1500);
    if (interrupted) interrupted.catch(() => finish(unknown));
    try {
      wx.getSetting({
        success(res) {
          if (settled) return;
          const auth = res && res.authSetting ? res.authSetting['scope.camera'] : undefined;
          if (auth === true) {
            storage.saveCameraAuthRecord({ authorized: true, verifiedAt: new Date().toISOString(), source: 'getSetting' });
            finish({ status: 'pass', detail: '後置鏡頭已授權' });
          } else if (auth === false) {
            storage.saveCameraAuthRecord({ authorized: false, verifiedAt: new Date().toISOString(), source: 'getSetting_denied' });
            finish({ status: 'fail', detail: '相機權限被拒絕，請到小程序設定開啟' });
          } else {
            finish({ status: 'warn', detail: '尚未詢問相機權限（首次點開始偵測時將彈窗授權）' });
          }
        },
        fail() { finish(fallbackIfStalled()); }
      });
    } catch (_) { finish(fallbackIfStalled()); }
  });
}

function probeMotionSensor(timeoutMs = 700, interrupted) {
  return new Promise(resolve => {
    if (typeof wx === 'undefined' || typeof wx.startDeviceMotionListening !== 'function' || typeof wx.onDeviceMotionChange !== 'function') {
      resolve({ status: 'warn', detail: '此環境不支援陀螺儀姿態監聽' });
      return;
    }
    let settled = false;
    let timer = null;
    let handler = null;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (handler && typeof wx.offDeviceMotionChange === 'function') {
        try { wx.offDeviceMotionChange(handler); } catch (_) {}
      }
      if (typeof wx.stopDeviceMotionListening === 'function') {
        try { wx.stopDeviceMotionListening({ fail() {} }); } catch (_) {}
      }
      resolve(result);
    };
    handler = res => {
      if (res && Number.isFinite(res.beta) && Number.isFinite(res.gamma)) {
        const pitch = Math.max(-85, Math.min(85, res.beta - 90));
        finish({ status: 'pass', detail: `姿態感測器正常（俯仰 ${pitch.toFixed(1)}° / 橫滾 ${res.gamma.toFixed(1)}°）` });
      }
    };
    const fail = () => finish({ status: 'warn', detail: '無法啟動姿態感測器，將退回高度估算模式' });
    timer = setTimeout(() => {
      finish({ status: 'warn', detail: '未收到即時姿態讀數，請在真機再試' });
    }, timeoutMs);
    if (interrupted) interrupted.catch(() => finish({ status: 'warn', detail: '已停止姿態檢查' }));
    try {
      wx.startDeviceMotionListening({
        interval: 'normal',
        success() {
          if (settled) return;
          try { wx.onDeviceMotionChange(handler); } catch (_) { fail(); }
        },
        fail
      });
    } catch (_) { fail(); }
  });
}

function percentile(values, ratio) {
  if (!values || !values.length) return null;
  // Nearest rank. At n=5, P95 is the maximum. Show the maximum explicitly in short checks.
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * ratio) - 1);
  return sorted[idx];
}

function startSelfCheck(options = {}) {
  // One deadline for the whole check. Interrupt each wait so late callbacks cannot
  // launch more frames, and the engine's finally block still runs on timeout.
  let phase = '啟動';
  let rejectCheck;
  let interruption;
  const interrupted = new Promise((_, reject) => { rejectCheck = reject; });
  const cancel = (message = '已取消自動檢查') => {
    if (interruption) return;
    interruption = new Error(message);
    rejectCheck(interruption);
  };
  const waitFor = (label, start) => {
    if (interruption) throw interruption;
    phase = label;
    return Promise.race([interrupted, start()]);
  };
  const timer = setTimeout(() => cancel(`系統檢查逾時（${phase}），請重試。`), SELF_CHECK_TIMEOUT_MS);
  const promise = performSelfCheck(options, waitFor, interrupted).finally(() => clearTimeout(timer));
  return { promise, cancel };
}

function runSelfCheck(options) {
  return startSelfCheck(options).promise;
}

async function performSelfCheck(options, waitFor, interrupted) {
  const detector = getDetector(options.modelMode);
  const model = detector.store;
  const frames = Math.max(1, options.frames || 5);
  const language = options.language || 'yue-HK';
  const testedAt = new Date().toISOString();
  const device = getDeviceSummary();
  const network = await waitFor('網絡狀態', getNetworkStatus);
  const battery = await waitFor('電量', getBatteryStatus);
  const cameraCheck = await waitFor('鏡頭權限', () => checkCameraPermission(interrupted));
  const sensorCheck = options.skipSensorProbe
    ? { status: 'pass', detail: '略過感測器探測' }
    : await waitFor('姿態感測器', () => probeMotionSensor(options.sensorTimeoutMs || 600, interrupted));
  const langReady = await waitFor('語音包', () => ensureLanguagePack(language));
  const audioApiReady = typeof wx.createInnerAudioContext === 'function';
  const vibrateApiReady = typeof wx.vibrateShort === 'function';

  const audioCheck = {
    status: audioApiReady && langReady ? 'pass' : audioApiReady ? 'warn' : 'fail',
    detail: audioApiReady
      ? `語音介面可用（${language}${langReady ? '' : ' · 退回粵語'}）`
      : '不支援 InnerAudioContext 音訊播放'
  };

  if (options.playAudioTest && options.audioManager && audioApiReady) {
    const played = options.audioManager.playSequence(['state_start'], { urgent: true, priority: 2, audioEnabled: true, language });
    if (played === false) {
      audioCheck.status = 'warn';
      audioCheck.detail = '測試語音未能啟動，請再試播確認';
    }
  }
  if (options.hapticsEnabled === false) {
    audioCheck.detail += ' · 震動已關閉';
  } else if (!vibrateApiReady || (options.playAudioTest && options.audioManager && options.audioManager.triggerStateFeedback('start', true) === false)) {
    if (audioCheck.status === 'pass') audioCheck.status = 'warn';
    audioCheck.detail += vibrateApiReady ? ' · 測試震動未能啟動' : ' · 不支援震動';
  } else {
    audioCheck.detail += ' · 震動介面可用';
  }

  const checks = {
    modelCached: model.hasLocalModel(),
    modelVerified: false,
    nativeApiAvailable: typeof wx.createInferenceSession === 'function',
    sessionLoaded: false,
    inferencePassed: false,
    offlineReady: false,
    cameraStatus: cameraCheck.status,
    sensorStatus: sensorCheck.status,
    audioStatus: audioCheck.status
  };
  const metrics = {
    measuredFrames: frames,
    frameMs: [],
    precisionLevel: null,
    initMs: null,
    avgMs: null,
    p95Ms: null,
    minMs: null,
    maxMs: null,
    estimatedFps: null
  };
  let error = '';

  if (checks.modelCached) {
    await waitFor('模型校驗', () => model.verifyModel().catch(err => {
      error = err.message || '模型校驗失敗';
    }));
    checks.modelVerified = !error;
  } else {
    error = '尚未快取 ' + detector.name + '，請先安裝內建模型';
  }

  if (checks.modelVerified && checks.nativeApiAvailable) {
    const engine = options.engine || detector.create();
    try {
      const initStart = Date.now();
      await waitFor('載入推論引擎', () => engine.initNativeSession());
      metrics.initMs = Date.now() - initStart;
      metrics.precisionLevel = engine.activePrecisionLevel;
      checks.sessionLoaded = true;

      const width = 480;
      const height = 480;
      const synthetic = new Uint8Array(width * height * 4);
      synthetic.fill(128);
      const runFrame = () => engine.runNativeFrame(synthetic.buffer, width, height);
      await waitFor('推論預熱', runFrame);

      const durations = [];
      for (let i = 0; i < frames; i++) {
        const start = Date.now();
        const result = await waitFor(`推論測試 ${i + 1}/${frames}`, runFrame);
        if (!Array.isArray(result)) throw Error('推論回傳格式異常');
        durations.push(Math.max(1, Date.now() - start));
      }

      const sum = durations.reduce((acc, v) => acc + v, 0);
      metrics.avgMs = Math.round((sum / durations.length) * 10) / 10;
      metrics.frameMs = durations.slice();
      metrics.p95Ms = percentile(durations, 0.95);
      metrics.minMs = Math.min(...durations);
      metrics.maxMs = Math.max(...durations);
      metrics.estimatedFps = Math.round((1000 / Math.max(1, metrics.avgMs)) * 10) / 10;
      checks.inferencePassed = true;
      checks.offlineReady = true;
    } catch (err) {
      error = err.message || '原生推論自檢失敗';
    } finally {
      engine.destroy();
    }
  } else if (!checks.nativeApiAvailable && !error) {
    error = '此環境不支援 wx.createInferenceSession（請以手機掃碼測試）';
  }

  const simulatorLimited = checks.modelVerified && isSimulatorLimit(error);
  const offlineStatus = checks.offlineReady
    ? 'pass'
    : (checks.modelCached && !checks.modelVerified ? 'fail' : 'warn');
  const offlineDetail = checks.offlineReady
    ? (network.isOffline ? '模型已快取並於斷網狀態驗證推論通過' : '模型已快取且推論就緒（開飛航模式可覆驗）')
    : checks.modelVerified
      ? '模型已快取並通過校驗，但原生推論未通過（尚未完成離線推論驗證）'
      : checks.modelCached
        ? '本機模型快取校驗異常，請重新安裝內建模型'
        : '尚未完成模型快取，請先安裝內建模型';

  const items = [
    {
      key: 'model',
      title: detector.name + ' · 推論引擎',
      status: checks.inferencePassed ? 'pass' : (simulatorLimited ? 'warn' : 'fail'),
      detail: checks.inferencePassed
        ? `通過（P${metrics.precisionLevel} · 均 ${metrics.avgMs}ms · 最慢 ${metrics.maxMs}ms · 約 ${metrics.estimatedFps} FPS）`
        : simulatorLimited ? '快取已通過校驗。模擬器不支援原生推論，請在真機執行自檢。'
        : checks.modelVerified
          ? `快取已通過校驗 · 推論未通過（${error || '引擎未就緒'}）`
          : (error || '模型未就緒')
    },
    { key: 'camera', title: '後置鏡頭權限', status: cameraCheck.status, detail: cameraCheck.detail },
    { key: 'sensor', title: '陀螺儀姿態感測器', status: sensorCheck.status, detail: sensorCheck.detail },
    { key: 'audio', title: '多語言語音與震動', status: audioCheck.status, detail: audioCheck.detail },
    {
      key: 'offline',
      title: '離線能力與電量',
      status: offlineStatus,
      detail: offlineDetail + batteryText(battery.level)
    }
  ];

  const corePassed = checks.modelVerified
    && checks.sessionLoaded
    && checks.inferencePassed
    && cameraCheck.status !== 'fail'
    && audioCheck.status !== 'fail';

  if (!error && cameraCheck.status === 'fail') {
    error = cameraCheck.detail;
  } else if (!error && audioCheck.status === 'fail') {
    error = audioCheck.detail;
  }

  return {
    appVersion: APP_VERSION, modelName: detector.name, modelVersion: detector.version, simulatorLimited,
    testedAt,
    device,
    network,
    battery,
    checks,
    metrics,
    items,
    passed: corePassed && cameraCheck.status === 'pass',
    cameraPending: corePassed && cameraCheck.status === 'warn',
    error
  };
}

function formatSelfCheckReport(report) {
  if (!report) return '';
  const d = report.device || {};
  const n = report.network || {};
  const c = report.checks || {};
  const m = report.metrics || {};
  const b = report.battery || {};
  const lines = [
    `=== UrbanEye ${report.appVersion || APP_VERSION} 自動系統檢查報告 ===`,
    `偵測模型：${report.modelName || getDetector().name}`,
    `模型版本：${report.modelVersion || '未記錄'}`,
    `總結果：${report.simulatorLimited ? '待真機驗證（模擬器不支援原生推論）' : report.passed ? '通過' : report.cameraPending ? '推論通過，鏡頭權限待確認' : '未通過（核心項目異常）'}`,
    `時間：${report.testedAt}`,
    `裝置：${d.platform} / ${d.brand} ${d.model} (${d.system})`,
    `微信：${d.wechatVersion || '未知'} · 基礎庫 ${d.sdkVersion || '未知'}`,
    `網絡狀態：${n.networkType}${n.isOffline ? '（已斷網／離線）' : ''}${batteryText(b.level)}`,
    `模型快取與 SHA-1：${c.modelVerified ? '已快取並通過校驗' : c.modelCached ? '已快取但校驗失敗' : '未快取'}`,
    `原生 ONNX 載入：${c.sessionLoaded ? `通過（precisionLevel=${m.precisionLevel}，${m.initMs} ms）` : (c.nativeApiAvailable ? '未通過' : '此環境不支援原生推論')}`,
    `測試方式：合成畫面預熱 1 幀，計時 ${m.measuredFrames || 5} 幀。FPS 按平均延遲推算。`,
    `推論驗證：${c.inferencePassed ? `通過（均 ${m.avgMs} ms · 最慢 ${m.maxMs} ms · 約 ${m.estimatedFps} FPS）` : (c.nativeApiAvailable ? '未通過' : '未執行（無原生介面）')}`,
    `離線推論（合成畫面）：${c.offlineReady ? (n.isOffline ? '已於斷網狀態驗證通過' : '本機推論就緒，請開飛航模式再跑一次以完成離線驗證') : (c.modelVerified ? '模型已快取，待真機原生推論通過後完成離線驗證' : '尚未完成模型快取')}`
  ];
  if (m.frameMs && m.frameMs.length) lines.push('逐幀耗時（ms）：' + m.frameMs.join(' / '));
  (report.items || []).forEach(item => {
    const icon = item.status === 'pass' ? '[通過]' : item.status === 'warn' ? '[留意]' : '[異常]';
    lines.push(`${icon} ${item.title}：${item.detail}`);
  });
  if (report.error) lines.push(`備註：${report.error}`);
  return lines.join('\n');
}

module.exports = {
  isSimulatorLimit,
  getDeviceSummary,
  getNetworkStatus,
  getBatteryStatus,
  checkCameraPermission,
  probeMotionSensor,
  percentile,
  startSelfCheck,
  runSelfCheck,
  formatSelfCheckReport
};
