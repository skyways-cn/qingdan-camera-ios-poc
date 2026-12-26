import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { getSetting, setSetting } from './db'

/** 原生桥（MainActivity.addJavascriptInterface 注入）：window.GcNative */
function hasBridge() {
  return typeof window !== 'undefined' && !!window.GcNative
}

/** 判断是否在原生环境 */
export const isNative = Capacitor.isNativePlatform() || hasBridge()

// ---- 原生调用 Promise 封装 ----
const pending = new Map()
let seq = 0

if (typeof window !== 'undefined') {
  window.__gcNativeResult = (id, payload) => {
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    let data = payload
    if (typeof payload === 'string') {
      try { data = JSON.parse(payload) } catch (e) { data = {} }
    }
    data = data || {}
    if (data.ok) {
      p.resolve(data)
    } else {
      const err = new Error(data.message || '操作失败')
      err.code = data.code || 'NATIVE_ERROR'
      p.reject(err)
    }
  }
}

function callNative(method, args = [], timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    if (!hasBridge() || typeof window.GcNative[method] !== 'function') {
      const err = new Error('原生相机组件未加载（window.GcNative 不存在）')
      err.code = 'BRIDGE_MISSING'
      reject(err)
      return
    }
    const id = 'r' + Date.now().toString(36) + '_' + (++seq)
    let timer = null
    const entry = {
      resolve: (data) => { if (timer) clearTimeout(timer); resolve(data) },
      reject: (err) => { if (timer) clearTimeout(timer); reject(err) }
    }
    pending.set(id, entry)
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        const err = new Error('原生相机响应超时，请重试')
        err.code = 'TIMEOUT'
        reject(err)
      }, timeoutMs)
    }
    try {
      window.GcNative[method](id, ...args)
    } catch (e) {
      pending.delete(id)
      if (timer) clearTimeout(timer)
      reject(e)
    }
  })
}

/**
 * 首次启动权限申请：按系统版本申请相机 + 媒体权限。
 *  - Android 13+：CAMERA + READ_MEDIA_IMAGES + READ_MEDIA_VIDEO
 *  - Android 6~12：CAMERA + READ_EXTERNAL_STORAGE
 * 返回 { camera, photos, allGranted }
 */
export async function requestMediaPermissions() {
  if (!isNative) return { camera: 'granted', photos: 'granted', location: 'granted', allGranted: true }
  try {
    let cameraGranted = false
    let photosGranted = false
    let locationGranted = false
    if (hasBridge() && typeof window.GcNative.requestMediaPermissions === 'function') {
      const res = await callNative('requestMediaPermissions', [], 120000)
      cameraGranted = !!(res && res.cameraGranted)
      photosGranted = !!(res && res.mediaGranted)
      locationGranted = !!(res && res.locationGranted)
    } else if (hasBridge()) {
      if (String(window.GcNative.checkCameraPermission()) === 'granted') {
        cameraGranted = true
      } else {
        const res = await callNative('requestCameraPermission', [], 120000)
        cameraGranted = !!(res && res.granted)
      }
      photosGranted = cameraGranted
    }
    await setSetting('mediaPermissionAsked', true)
    await setSetting('mediaPermissionGranted', cameraGranted)
    await setSetting('locationPermissionGranted', locationGranted)
    return {
      camera: cameraGranted ? 'granted' : 'denied',
      photos: photosGranted ? 'granted' : 'denied',
      location: locationGranted ? 'granted' : 'denied',
      allGranted: cameraGranted
    }
  } catch (e) {
    await setSetting('mediaPermissionAsked', true)
    return { camera: 'unknown', photos: 'unknown', location: 'unknown', allGranted: false }
  }
}

/** 拍照前检查相机权限；返回 true=已授权 */
export async function ensureCameraPermission() {
  if (!isNative) return true
  try {
    if (hasBridge()) {
      if (String(window.GcNative.checkCameraPermission()) === 'granted') return true
      const res = await callNative('requestCameraPermission', [], 120000)
      return !!(res && res.granted)
    }
    return true
  } catch (e) {
    return true
  }
}

/** 是否已经请求过权限（用于首次引导） */
export async function hasAskedPermission() {
  if (!isNative) return true
  return await getSetting('mediaPermissionAsked', false)
}

/** 打开系统设置中本应用的权限页面 */
export function openAppSettings() {
  try {
    if (hasBridge()) window.GcNative.openAppSettings()
  } catch (e) { /* ignore */ }
}

/** 单独申请定位权限（原生），返回是否授权 */
export async function requestLocationPermission() {
  if (!isNative || !hasBridge()) return true
  try {
    if (typeof window.GcNative.requestLocationPermission !== 'function') return false
    const res = await callNative('requestLocationPermission', [], 120000)
    return !!(res && res.granted)
  } catch (e) {
    return false
  }
}

/**
 * 获取当前拍摄位置：
 * 原生走 GcNative.getLocation（LocationManager + Geocoder 逆地理编码），
 * 浏览器调试环境退回 navigator.geolocation。
 * 返回 { latitude, longitude, accuracy, address }
 */
export async function getCurrentLocation(timeoutMs = 12000) {
  if (hasBridge() && typeof window.GcNative.getLocation === 'function') {
    const res = await callNative('getLocation', [], timeoutMs + 8000)
    if (res && res.latitude != null && res.longitude != null) {
      return {
        latitude: Number(res.latitude),
        longitude: Number(res.longitude),
        accuracy: Number(res.accuracy) || 0,
        address: res.address || ''
      }
    }
    const err = new Error((res && res.message) || '未获取到位置信息')
    err.code = 'LOCATION_ERROR'
    throw err
  }
  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        pos => resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy || 0,
          address: ''
        }),
        e => {
          const err = new Error((e && e.message) || '定位失败')
          err.code = 'LOCATION_ERROR'
          reject(err)
        },
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 }
      )
    })
  }
  const err = new Error('当前环境不支持定位')
  err.code = 'LOCATION_UNSUPPORTED'
  throw err
}

/** 把位置对象格式化成水印文字：地址（经度, 纬度） */
export function formatLocation(loc) {
  if (!loc) return ''
  const lat = Number(loc.latitude)
  const lng = Number(loc.longitude)
  const coords = isFinite(lat) && isFinite(lng) ? `${lng.toFixed(6)}, ${lat.toFixed(6)}` : ''
  const addr = String(loc.address || '').trim()
  if (addr && coords) return `${addr}（${coords}）`
  return addr || coords
}

/**
 * 原生应用内相机拍照，返回 dataURL。
 * 失败时抛出错误（err.code === 'USER_CANCELLED' 表示用户主动取消）。
 */
export async function takePictureNative() {
  if (!hasBridge()) {
    const err = new Error('原生相机组件未加载（window.GcNative 不存在）')
    err.code = 'BRIDGE_MISSING'
    throw err
  }
  // 相机页停留时间由用户决定，给 10 分钟上限，避免原生未回传时界面永远停在“处理中”
  const res = await callNative('takePicture', [], 600000)
  if (!res || !res.dataUrl) throw new Error('未获取到照片数据')
  return res.dataUrl
}

/** 原生系统选择器选图，返回 dataURL；用户取消时 err.code === 'USER_CANCELLED' */
export async function pickImageNative() {
  if (!hasBridge()) {
    const err = new Error('原生相册组件未加载（window.GcNative 不存在）')
    err.code = 'BRIDGE_MISSING'
    throw err
  }
  const res = await callNative('pickImage', [], 600000)
  if (!res || !res.dataUrl) throw new Error('未获取到图片数据')
  return res.dataUrl
}

/** 读取选择的文件为 ArrayBuffer（PDF/Excel/XML） */
export function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsArrayBuffer(file)
  })
}

/** 读取文件为 dataURL */
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/** 下载文件到本地（原生环境） */
export async function saveDataUrlToFile(dataUrl, fileName) {
  if (!isNative) return null
  const base64 = dataUrl.split(',')[1] || ''
  const result = await Filesystem.writeFile({
    path: `photos/${fileName}`,
    data: base64,
    directory: Directory.Data,
    recursive: true
  })
  return result.uri
}

/** 删除本地文件 */
export async function removeLocalFile(fileName) {
  if (!isNative) return
  try {
    await Filesystem.deleteFile({ path: `photos/${fileName}`, directory: Directory.Data })
  } catch (e) { /* ignore */ }
}

/**
 * 保存图片到系统相册（原生 MediaStore 写入 Pictures/清单相机）。
 * 必须走原生：WebView 里 <a download> 下载 dataURL 不会进入系统相册。
 */
export async function saveImageToGalleryNative(dataUrl, fileName) {
  if (!hasBridge() || typeof window.GcNative.saveImageToGallery !== 'function') {
    const err = new Error('原生相册保存组件未加载（请确认安装的是最新版 APK）')
    err.code = 'BRIDGE_MISSING'
    throw err
  }
  const res = await callNative('saveImageToGallery', [dataUrl, fileName], 120000)
  return res || {}
}

/** 调起系统分享面板分享文件（QQ / 微信 / 文件管理等） */
export async function shareFileNative(fileUri, mimeType, title) {
  if (!hasBridge() || typeof window.GcNative.shareFile !== 'function') {
    const err = new Error('原生分享组件未加载（请确认安装的是最新版 APK）')
    err.code = 'BRIDGE_MISSING'
    throw err
  }
  const res = await callNative('shareFile', [fileUri, mimeType || 'application/octet-stream', title || '分享文件'], 120000)
  return res || {}
}

/**
 * 用系统已安装的 CAD / 看图应用打开图纸（原生 ACTION_VIEW）。
 * fileUri 指向 App 缓存目录内的图纸文件，由原生经 FileProvider 授予临时读权限。
 */
export async function openDrawingNative(fileUri, mimeType, title) {
  if (!hasBridge() || typeof window.GcNative.openDrawing !== 'function') {
    const err = new Error('原生图纸打开组件未加载（请确认安装的是最新版 APK）')
    err.code = 'BRIDGE_MISSING'
    throw err
  }
  const res = await callNative('openDrawing', [fileUri, mimeType || 'image/vnd.dwg', title || '打开图纸'], 120000)
  return res || {}
}

/** 是否运行在鸿蒙 ArkWeb 虚拟域环境（与安卓 Capacitor 区分，决定导出走 POST 落盘还是 Filesystem） */
export function isHarmonyRuntime() {
  return typeof location !== 'undefined' && location.origin === 'https://gcxc.local.app'
}

/**
 * 鸿蒙端：把导出字节经同源 POST 传给原生 WebSchemeHandler 落盘到应用沙箱，
 * 换取真实 file:// URI 供 shareFile / openDrawing 使用。
 * 绕开鸿蒙无 Capacitor 原生 Filesystem 与 JSBridge 传大文件的性能瓶颈。
 * @param {string} fileName 目标文件名（含扩展名）
 * @param {Uint8Array|ArrayBuffer} bytes 文件内容
 * @returns {Promise<string>} 真实 file:// URI
 */
export async function writeHarmonyExportFile(fileName, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const url = 'https://gcxc.local.app/__export__/' + encodeURIComponent(fileName || 'export.bin')
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: u8
  })
  if (!res.ok) throw new Error('写入导出文件失败（HTTP ' + res.status + '）')
  const info = await res.json()
  if (!info || !info.ok || !info.uri) throw new Error((info && info.message) || '写入导出文件失败')
  return info.uri
}
