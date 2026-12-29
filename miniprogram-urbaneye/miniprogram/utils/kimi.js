function fileToBase64DataUrl(tempFilePath) {
  return new Promise((resolve, reject) => {
    const fs = wx.getFileSystemManager();
    fs.readFile({
      filePath: tempFilePath,
      encoding: 'base64',
      success(res) {
        resolve(`data:image/jpeg;base64,${res.data}`);
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '讀取鏡頭照片失敗'));
      }
    });
  });
}

function analyzeSceneWithKimi({ proxyUrl, apiKey, imageDataUrl, language }) {
  return new Promise((resolve, reject) => {
    if (!proxyUrl) {
      reject(new Error('請先在「模型與設定」填寫 Kimi 代理伺服器網址'));
      return;
    }
    if (!apiKey) {
      reject(new Error('請先在「模型與設定」輸入 Kimi API Key'));
      return;
    }
    wx.request({
      url: proxyUrl,
      method: 'POST',
      timeout: 25000,
      header: {
        'Content-Type': 'application/json'
      },
      data: {
        apiKey,
        imageDataUrl,
        language: language || 'yue-HK'
      },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.text) {
          resolve(res.data.text);
        } else {
          const msg = (res.data && res.data.error) || `Kimi API HTTP ${res.statusCode}`;
          reject(new Error(msg));
        }
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '無法連線至 Kimi 代理伺服器'));
      }
    });
  });
}

function checkHelperHealth(baseUrl) {
  return new Promise((resolve, reject) => {
    const healthUrl = baseUrl.replace(/\/api\/kimi\/?$/, '/health').replace(/\/models\/.*$/, '/health');
    wx.request({
      url: healthUrl,
      method: 'GET',
      timeout: 5000,
      success(res) {
        if (res.statusCode === 200 && res.data && res.data.ok) {
          resolve(res.data);
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '連線失敗'));
      }
    });
  });
}

module.exports = {
  fileToBase64DataUrl,
  analyzeSceneWithKimi,
  checkHelperHealth
};
