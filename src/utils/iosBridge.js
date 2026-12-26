/**
 * iOS 第一阶段 PoC 最小原生桥垫片。
 *
 * 目的：Capacitor iOS 上 isNative=true 但尚无 Swift 原生桥（window.GcNative 不存在），
 * 若不注入占位，camera.js / exporter.js 的 isNative 分支会走进缺少桥的死路。
 * 本垫片仅在 iOS 运行时生效，提供安全区与安装信息、以及 17 个方法的占位实现，
 * 保证 Web 层可正常加载并完成兼容性验证；真正的原生能力在第二阶段用 Swift 实现。
 *
 * 不改动 Android / 鸿蒙分支：这两个平台的 window.GcNative 由各自原生层注入，
 * 本文件检测到已存在 GcNative 时直接返回。
 */
import { Capacitor } from '@capacitor/core'

function isIosRuntime() {
  if (typeof window === 'undefined') return false
  if (Capacitor.isNativePlatform && Capacitor.getPlatform() === 'ios') return true
  return false
}

function reply(id, payload) {
  try {
    if (typeof window.__gcNativeResult === 'function') {
      window.__gcNativeResult(id, payload)
    }
  } catch (e) { /* ignore */ }
}

export function installIosPoCBridge() {
  if (!isIosRuntime()) return
  if (window.GcNative) return

  const notImpl = (id, name) => reply(id, {
    ok: false,
    code: 'NOT_IMPLEMENTED',
    message: 'iOS PoC 阶段：' + name + ' 尚未实现（第二阶段由 Swift 原生桥提供）'
  })

  window.GcNative = {
    // ---- 同步方法：给安全区与安装信息返回合理默认值 ----
    getSafeInsets() {
      // 使用 CSS env() 由 WKWebView 按 viewport-fit=cover 实时避让
      return JSON.stringify({ useCssEnv: true })
    },
    checkCameraPermission() {
      return 'denied'
    },
    isCameraPermissionPermanentlyDenied() {
      return false
    },
    getInstallInfo() {
      return JSON.stringify({ platform: 'ios', version: '1.0', build: '1' })
    },
    peekIncomingFile() {
      return ''
    },
    clearIncomingFile() {},
    openAppSettings() {},
    exitApp() {},

    // ---- 异步方法：统一回 NOT_IMPLEMENTED，避免 Promise 永远 pending ----
    requestCameraPermission(id) { notImpl(id, 'requestCameraPermission') },
    requestMediaPermissions(id) { notImpl(id, 'requestMediaPermissions') },
    requestLocationPermission(id) { notImpl(id, 'requestLocationPermission') },
    getLocation(id) { notImpl(id, 'getLocation') },
    takePicture(id) { notImpl(id, 'takePicture') },
    pickImage(id) { notImpl(id, 'pickImage') },
    saveImageToGallery(id) { notImpl(id, 'saveImageToGallery') },
    shareFile(id) { notImpl(id, 'shareFile') },
    openDrawing(id) { notImpl(id, 'openDrawing') }
  }
}
