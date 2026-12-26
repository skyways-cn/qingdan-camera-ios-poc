/**
 * 查看器模块加载器（带缓存 / 空闲预加载）
 * - loadViewer / loadDataModel 共享同一个 import() Promise，打开图纸与预加载不会重复加载；
 * - preloadViewer 在浏览器空闲时后台加载查看器 chunk（约 4MB）与系统变量模块，
 *   让首次点击打开图纸时无需再等待脚本下载与解析；
 * - 不预创建查看器实例，不占 WebGL / 画布资源，加载失败时下次会重试。
 */
let viewerPromise = null
let dataModelPromise = null
let preloaded = false

export function loadViewer() {
  if (!viewerPromise) {
    viewerPromise = import('@mlightcad/cad-simple-viewer').catch((e) => {
      viewerPromise = null
      throw e
    })
  }
  return viewerPromise
}

export function loadDataModel() {
  if (!dataModelPromise) {
    dataModelPromise = import('@mlightcad/data-model').catch((e) => {
      dataModelPromise = null
      throw e
    })
  }
  return dataModelPromise
}

export function preloadViewer() {
  if (preloaded || viewerPromise) return
  preloaded = true
  const run = () => {
    loadViewer()
      .then(() => loadDataModel())
      .catch(() => { preloaded = false })
  }
  try {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => run(), { timeout: 4000 })
      return
    }
  } catch (e) { /* ignore */ }
  setTimeout(run, 1200)
}
