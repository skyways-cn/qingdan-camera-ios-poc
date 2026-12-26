import './polyfills'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import './style.css'
import { installIosPoCBridge } from './utils/iosBridge'

// iOS PoC 阶段注入最小原生桥垫片（仅 iOS 生效；Android/鸿蒙由各自原生层注入 GcNative）
installIosPoCBridge()

const app = createApp(App)
app.use(createPinia())
app.use(router)

// ==================== 沉浸式全屏安全区 ====================
// 原生层把刘海/挖孔、手势导航条、状态栏的安全区换算成 CSS 像素后写入 CSS 变量；
// 无原生桥（浏览器调试）时保持 :root 里的 env(safe-area-inset-*) 默认值。
function applySafeArea(raw) {
  let obj = raw
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw) } catch (e) { return }
  }
  if (!obj || typeof obj !== 'object') return
  const style = document.documentElement.style
  // 鸿蒙 NEXT：由 ArkWeb 按 viewport-fit=cover + env(safe-area-inset-*) 实时避让，
  // 不写入固定 px 覆盖（否则会失去旋转/折叠等场景的实时更新），底部保留 16px 手势区兜底。
  if (obj.useCssEnv) {
    style.removeProperty('--safe-top')
    style.removeProperty('--safe-left')
    style.removeProperty('--safe-right')
    style.setProperty('--safe-bottom', 'max(env(safe-area-inset-bottom, 0px), 16px)')
    return
  }
  const native = !!(window.GcNative && typeof window.GcNative.getSafeInsets === 'function')
  const set = (name, value, min) => {
    const n = Number(value)
    const v = isFinite(n) && n > 0 ? n : 0
    style.setProperty(name, Math.max(v, min || 0) + 'px')
  }
  set('--safe-top', obj.top, 0)
  // 沉浸式全屏隐藏了底部系统导航条，至少留 16px 给手势区，避免底部按钮贴边误触
  set('--safe-bottom', obj.bottom, native ? 16 : 0)
  set('--safe-left', obj.left, 0)
  set('--safe-right', obj.right, 0)
}
window.__gcApplySafeArea = applySafeArea
function syncSafeAreaFromNative() {
  try {
    if (window.GcNative && typeof window.GcNative.getSafeInsets === 'function') {
      applySafeArea(window.GcNative.getSafeInsets())
    }
  } catch (e) { /* ignore */ }
}
syncSafeAreaFromNative()
setTimeout(syncSafeAreaFromNative, 200)
setTimeout(syncSafeAreaFromNative, 800)
window.addEventListener('resize', syncSafeAreaFromNative)

app.mount('#app')
