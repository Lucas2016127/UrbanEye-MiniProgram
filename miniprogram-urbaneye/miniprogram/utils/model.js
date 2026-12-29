// v41-11cls-480 (Unified 11-class Macau street YOLO11n @ 480x480 HD, FP16 weights / FP32 I/O).
const SIZE = 5283441
const DIGEST = '976e73d1631ad645ef52cd19b29965aa96729356'
// Literal paths let WeChat resolve each asynchronous cross-package dependency.
const parts = [
  () => require.async('../pack1/a.js'), () => require.async('../pack1/b.js'),
  () => require.async('../pack2/a.js'), () => require.async('../pack2/b.js'),
  () => require.async('../pack3/a.js'), () => require.async('../pack3/b.js'),
  () => require.async('../pack4/a.js'), () => require.async('../pack4/b.js'),
  () => require.async('../pack6/a.js'), () => require.async('../pack6/b.js')
]
function createStore(filename, version, SIZE, DIGEST, parts) {
  const getLocalModelPath = () => wx.env.USER_DATA_PATH + '/' + filename
  let installing = false
  function bytes() {
    try { return wx.getFileSystemManager().statSync(getLocalModelPath()).size } catch (_) { return 0 }
  }
  function hasLocalModel() { return bytes() === SIZE }
  function getLocalModelSizeMB() { return (bytes()/1000000).toFixed(2) }
  function removeLocalModel() {
    if (installing) return false
    try { wx.getFileSystemManager().unlinkSync(getLocalModelPath()); return true } catch (_) { return false }
  }
  function verifyModel(filePath = getLocalModelPath()) {
    return new Promise((resolve,reject) => {
      const fs = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null
      const infoFn = (fs && typeof fs.getFileInfo === 'function')
        ? fs.getFileInfo.bind(fs)
        : (typeof wx.getFileInfo === 'function' ? wx.getFileInfo.bind(wx) : null)
      if (!infoFn) return reject(Error('無法讀取模型，請重新安裝。'))
      infoFn({
        filePath, digestAlgorithm: 'sha1',
        success: r => r.size === SIZE && String(r.digest).toLowerCase() === DIGEST
          ? resolve(filePath) : reject(Error('模型與 '+version+' 不符，請重新安裝。')),
        fail: () => reject(Error('無法讀取模型，請重新安裝。'))
      })
    })
  }
  async function install(fill) {
    if (installing) throw Error('模型正在安裝中')
    installing = true
    const fs = wx.getFileSystemManager()
    const path = getLocalModelPath()
    const temp = path + '.part'
    try {
      await fill(fs,temp)
      await verifyModel(temp)
      fs.renameSync(temp,path)
      return path
    } catch (e) {
      try { fs.unlinkSync(temp) } catch (_) {}
      throw Error(e.message || e.errMsg || '模型安裝失敗')
    } finally {
      installing = false
    }
  }
  function installBundled(onProgress) {
    return install(async (fs, temp) => {
      if (!require.async) throw Error('此環境不支援分包載入，請更新微信。')
      for (let i=0; i<parts.length; i++) {
        const encoded = await parts[i]()
        if (typeof encoded !== 'string') throw Error('模型分包讀取失敗')
        const buffer = wx.base64ToArrayBuffer(encoded)
        if (i === 0) fs.writeFileSync(temp,buffer)
        else fs.appendFileSync(temp,buffer)
        if (typeof onProgress === 'function') onProgress(Math.round((i+1)*100/parts.length))
      }
    })
  }
  function importModelFromFile(src) {
    return install((fs,temp) => fs.copyFileSync(src,temp))
  }
  function downloadModelToLocal(url,onProgress) {
    return install((fs,temp) => new Promise((resolve,reject) => {
      const task = wx.downloadFile({
        url, filePath: temp,
        success: r => r.statusCode === 200 ? resolve() : reject(Error('下載失敗 HTTP ' + r.statusCode)),
        fail: reject
      })
      if (task && task.onProgressUpdate && typeof onProgress === 'function') task.onProgressUpdate(p => onProgress(p.progress))
    }))
  }
  return { expectedSizeMB: (SIZE / 1000000).toFixed(2), getLocalModelPath, hasLocalModel, getLocalModelSizeMB, removeLocalModel,
    verifyModel, downloadModelToLocal, importModelFromFile, installBundled }
  
}
module.exports = createStore('yolov11_11cls_480.onnx', 'v41-11cls-480', SIZE, DIGEST, parts)
module.exports.createStore = createStore
