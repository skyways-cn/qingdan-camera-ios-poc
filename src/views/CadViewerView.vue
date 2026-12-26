<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getAllDrawings, getDrawingBuffer } from '@/utils/db'
import { openDrawingExternal, formatDrawingSize } from '@/utils/drawing'
import { convertDrawing, timeoutFor } from '@/utils/dwgConvert'
import { loadViewer, loadDataModel } from '@/utils/viewerLoader'

/**
 * 应用内 CAD 图纸查看页（DWG / DXF）
 * - 渲染：@mlightcad/cad-simple-viewer（MIT）+ three.js（MIT），离线运行，字体随 APK 打包
 * - DWG：@node-projects/acad-ts（MIT）解析后转为 UTF-8 DXF，再交给查看器的内置 DXF 解析器
 *   （该转换在独立 Worker 中执行；Worker 不可用时自动退回主线程解析）
 * - 文字渲染走主线程模式：不依赖额外 Worker 脚本，内存更低，兼容性更好
 * - 支持缩放 / 平移 / 适配、图层开关、测量、查找、批注、背景切换等
 */

const route = useRoute()
const router = useRouter()

const drawing = ref(null)
const loading = ref(true)
const statusText = ref('正在准备图纸查看器…')
const errorMsg = ref('')
const viewerHost = ref(null)
const canvasHost = ref(null)

let docManager = null
let viewerApi = null
let pendingDestroy = null
let offBack = null
let openFailedHandler = null
let disposed = false
let backPath = '/'

function assetBase() {
  const href = window.location.href.split('#')[0]
  return new URL('./', href).href
}

// 打开耗时打点（只记录到 window.__gcCadPerf，便于排查慢在哪一步，不影响界面）
const perfT0 = typeof performance !== 'undefined' ? performance.now() : 0
const perf = {}
function mark(name) {
  try {
    perf[name] = Math.round(performance.now() - perfT0)
    window.__gcCadPerf = perf
  } catch (e) { /* ignore */ }
}

let sysVarApi = null

/**
 * 把模型空间 / 布局（图纸空间）背景统一为黑色。
 * 查看器默认 PAPERBKCOLOR 为白色，白线或浅色线切到「布局」后白底上看不清；
 * 注意 openDocument 的 sysVars 选项对内置 DXF 解析器无效（data-model 1.16.21 的
 * AcDbNativeDxfConverter 未处理 sysVars），因此打开后直接写系统变量。
 * 用户仍可在查看器「设置 → 背景」里自行切换。
 */
async function applyDarkLayoutBackground() {
  try {
    if (!sysVarApi) sysVarApi = await loadDataModel()
    const { AcDbSysVarManager, AcCmColor, AcCmColorMethod } = sysVarApi
    const db = docManager && docManager.curDocument && docManager.curDocument.database
    if (!db || !AcDbSysVarManager || !AcCmColor || !AcCmColorMethod) return
    const mgr = AcDbSysVarManager.instance()
    const make = (rgb) => {
      const color = new AcCmColor(AcCmColorMethod.ByColor)
      color.setRGBValue(rgb)
      return color
    }
    mgr.setVar('MODELBKCOLOR', make(0x000000), db)
    mgr.setVar('PAPERBKCOLOR', make(0x000000), db)
  } catch (e) { /* 背景色设置失败不影响查看 */ }
}

/** 检测 WebView 是否为图纸渲染提供 WebGL2（three.js 渲染器必需） */
function supportsWebGL2() {
  try {
    const c = document.createElement('canvas')
    const gl = c.getContext('webgl2')
    if (!gl) return false
    const lose = gl.getExtension('WEBGL_lose_context')
    if (lose) lose.loseContext()
    return true
  } catch (e) {
    return false
  }
}

function goBack() {
  if (window.history.length > 1 && window.history.state && window.history.state.back) {
    router.back()
  } else {
    router.replace(backPath || '/')
  }
}

async function onExternalOpen() {
  if (!drawing.value) return
  try {
    await openDrawingExternal(drawing.value)
  } catch (e) {
    errorMsg.value = '调用外部 CAD 应用失败：' + ((e && e.message) || e)
  }
}

/** 专业模式（完整 CAD 引擎）适合查看填充、标注等复杂图形；日常看图建议用快速模式，大图更流畅 */
function goFast() {
  const id = String(route.params.id || '')
  router.replace(id ? `/cadfast/${id}` : '/')
}

function errText(e, fallback = '未知错误') {
  if (!e) return fallback
  const s = typeof e === 'string' ? e : (e.message || String(e))
  const text = String(s).replace(/^Error:\s*/i, '').trim()
  return text ? text.slice(0, 260) : fallback
}

/** 等待上一个查看页实例完全销毁（AcApDocManager 为页面级单例） */
async function waitPreviousViewer() {
  if (pendingDestroy) {
    try { await pendingDestroy } catch (e) { /* ignore */ }
    pendingDestroy = null
  }
  const DM = viewerApi && viewerApi.AcApDocManager
  try {
    const existing = DM && typeof DM.tryGetInstance === 'function' ? DM.tryGetInstance() : null
    if (existing) await existing.destroy()
  } catch (e) { /* ignore */ }
}

function createViewerManager() {
  const { AcApDocManager, AcApSettingManager } = viewerApi
  const mgr = AcApDocManager.createInstance({
    container: canvasHost.value,
    autoResize: true,
    baseUrl: assetBase() + 'cad/',
    openFileProgressShowBrand: false,
    // true：主线程渲染（文字/几何）——不依赖 Worker 脚本，内存占用更低，兼容性更好
    useMainThreadDraw: true,
    notificationCenter: { placement: 'top-right' },
    simpleUi: {
      host: viewerHost.value,
      layout: 'auto'
    }
  })
  if (!mgr) throw new Error('图纸查看器初始化失败')
  // 手机屏幕空间有限：隐藏右上角方向罗盘（ViewCube），避免遮挡图纸与通知铃铛
  try { AcApSettingManager.instance.isShowViewCubeCompass = false } catch (e) { /* ignore */ }
  return mgr
}

/** 销毁当前查看器实例并记录销毁 Promise，便于下一次进入时等待 */
function destroyViewerManager() {
  const dm = docManager
  docManager = null
  if (dm && openFailedHandler) {
    try { dm.events.openFailed.removeEventListener(openFailedHandler) } catch (e) { /* ignore */ }
  }
  openFailedHandler = null
  if (!dm) return pendingDestroy || Promise.resolve()
  const p = Promise.resolve().then(() => dm.destroy()).catch(() => {})
  pendingDestroy = p
  p.then(() => { if (pendingDestroy === p) pendingDestroy = null })
  return p
}

/** 用查看器打开文件内容，并捕获底层异常 / openFailed 事件以显示真实原因 */
async function openDocBuffer(fileName, buffer) {
  const { AcEdOpenMode, AcApOpenViewMode } = viewerApi
  let failure = null
  const onFail = (args) => {
    if (args && args.error) failure = args.error
    else if (!failure) failure = new Error(args && args.phase ? `打开阶段（${args.phase}）失败` : '图纸打开失败')
  }
  if (openFailedHandler) {
    try { docManager.events.openFailed.removeEventListener(openFailedHandler) } catch (e) { /* ignore */ }
  }
  openFailedHandler = onFail
  try { docManager.events.openFailed.addEventListener(onFail) } catch (e) { openFailedHandler = null }
  try {
    let ok = false
    try {
      ok = await docManager.openDocument(fileName, buffer, {
        mode: AcEdOpenMode.Read,
        openViewMode: AcApOpenViewMode.Extents,
        progressiveRendering: true,
        textLoading: 'background'
      })
      mark('openDocument')
      if (ok) await applyDarkLayoutBackground()
    } catch (e) {
      failure = e
    }
    if (disposed) return false
    if (!ok) {
      const detail = failure ? errText(failure, '') : ''
      const err = new Error(detail ? '图纸解析失败：' + detail : '图纸解析失败：文件可能已损坏或格式不受支持')
      throw err
    }
    return true
  } finally {
    if (openFailedHandler) {
      try { docManager && docManager.events.openFailed.removeEventListener(openFailedHandler) } catch (e) { /* ignore */ }
      openFailedHandler = null
    }
  }
}

async function initViewer() {
  const id = String(route.params.id || '')
  if (!id) throw new Error('缺少图纸编号')
  statusText.value = '正在读取图纸…'
  const list = await getAllDrawings()
  const meta = (list || []).find(d => d.id === id)
  if (!meta) throw new Error('图纸不存在，可能已被删除')
  drawing.value = meta
  if (meta.projectId) {
    backPath = meta.singleId
      ? `/project/${meta.projectId}/single/${meta.singleId}`
      : `/project/${meta.projectId}`
  }
  mark('meta')
  // 并行（优化 E）：读取原图与解析/预加载查看器同时进行；空闲预加载（D）命中时这里几乎立即完成
  const viewerTask = loadViewer()
  viewerTask.catch(() => {})
  const dataModelTask = loadDataModel()
  dataModelTask.catch(() => {})
  const raw = await getDrawingBuffer(id)
  mark('buffer')
  if (!raw || !raw.byteLength) throw new Error('图纸文件数据不存在或已损坏，请重新导入')
  if (disposed) return

  if (!supportsWebGL2()) {
    throw new Error('当前设备 WebView 不支持 WebGL2 图形渲染，无法在应用内查看图纸，请点击下方「用外部应用打开」')
  }

  const timeoutMs = timeoutFor(raw.byteLength)
  const ext = String(meta.ext || (String(meta.name || '').toLowerCase().endsWith('.dxf') ? 'dxf' : 'dwg')).toLowerCase()
  const baseName = String(meta.name || `drawing.${ext}`).replace(/\.[^.]+$/, '')
  let openBuffer = raw
  let openName = meta.name || `drawing.${ext}`

  if (ext === 'dwg') {
    statusText.value = '正在解析 DWG 图纸…'
    // 专业模式按需临时转换（不再缓存 DXF 文本：体积为原图数倍，2.0 起改为快速模式的几何包缓存）
    openBuffer = await convertDrawing('dwg', raw, timeoutMs, () => { statusText.value = '正在解析图纸（兼容模式）…' })
    mark('convert')
    if (disposed) return
    openName = baseName + '.dxf'
  }

  statusText.value = '正在加载图纸查看器…'
  viewerApi = await viewerTask
  mark('viewerImport')
  if (disposed) return
  viewerApi.AcApI18n.setCurrentLocale('zh')

  await waitPreviousViewer()
  if (disposed) return
  docManager = createViewerManager()

  statusText.value = '正在加载图纸…'
  try {
    await openDocBuffer(openName, openBuffer)
  } catch (firstErr) {
    if (ext !== 'dxf') throw firstErr
    // DXF 直接解析失败：尝试用 acad-ts 重新解析并规范化为 UTF-8 DXF 后再打开一次
    statusText.value = '正在转换图纸格式…'
    let normalized
    try {
      normalized = await convertDrawing('dxf', raw, timeoutMs)
    } catch (e) {
      throw firstErr
    }
    if (disposed) return
    await destroyViewerManager()
    if (disposed) return
    docManager = createViewerManager()
    statusText.value = '正在加载图纸…'
    await openDocBuffer(baseName + '.dxf', normalized)
  }
  if (disposed) return
  mark('ready')
  loading.value = false
}

onMounted(async () => {
  offBack = window.__gcRegisterBackInterceptor ? window.__gcRegisterBackInterceptor(() => {
    goBack()
    return true
  }) : null
  try {
    await initViewer()
  } catch (e) {
    if (disposed) return
    console.error('[CadViewerView]', e)
    errorMsg.value = errText(e, '图纸打开失败')
    loading.value = false
    destroyViewerManager()
  }
})

onUnmounted(() => {
  disposed = true
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  destroyViewerManager()
})
</script>

<template>
  <div class="cad-page">
    <div class="cad-topbar">
      <button type="button" class="cad-back" aria-label="返回" @click="goBack">‹</button>
      <div class="cad-title-wrap">
        <div class="cad-title">{{ drawing ? (drawing.name || '未命名图纸') : '查看图纸' }}</div>
        <div v-if="drawing" class="cad-sub">
          {{ (drawing.ext || 'dwg').toUpperCase() }} · {{ drawing.version || drawing.format || '图纸' }} · {{ formatDrawingSize(drawing.size) }}
        </div>
      </div>
      <button type="button" class="cad-ext-btn" @click="goFast">快速模式</button>
      <button type="button" class="cad-ext-btn" :disabled="!drawing || loading" @click="onExternalOpen">外部打开</button>
    </div>

    <div ref="viewerHost" class="cad-viewer">
      <div ref="canvasHost" class="cad-canvas-host"></div>

      <div v-if="loading && !errorMsg" class="cad-mask">
        <div class="cad-spinner"></div>
        <div class="cad-mask-text">{{ statusText }}</div>
        <div class="cad-mask-tip">首次打开需加载解析引擎与字体，请稍候</div>
      </div>

      <div v-if="errorMsg" class="cad-mask cad-mask-error">
        <div class="cad-err-icon">!</div>
        <div class="cad-err-title">图纸打开失败</div>
        <div class="cad-err-msg">{{ errorMsg }}</div>
        <div class="cad-err-actions">
          <button type="button" class="cad-btn ghost" @click="goBack">返回</button>
          <button type="button" class="cad-btn" @click="onExternalOpen">用外部应用打开</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cad-page {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #0d141c;
  padding-top: var(--safe-top);
  padding-left: var(--safe-left);
  padding-right: var(--safe-right);
  padding-bottom: var(--safe-bottom);
  overflow: hidden;
}
.cad-topbar {
  flex-shrink: 0;
  height: 52px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  background: linear-gradient(135deg, #1C50A0 0%, #2B69C9 58%, #3B7FE5 100%);
  color: #fff;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
  z-index: 5;
}
.cad-back {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 26px;
  line-height: 1;
  color: #fff;
  background: rgba(255, 255, 255, 0.14);
  flex-shrink: 0;
}
.cad-back:active { background: rgba(255, 255, 255, 0.26); }
.cad-title-wrap { flex: 1; min-width: 0; }
.cad-title {
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cad-sub {
  margin-top: 2px;
  font-size: 10.5px;
  opacity: .82;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cad-ext-btn {
  flex-shrink: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 9px;
  font-size: 11.5px;
  font-weight: 600;
  color: #fff;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.28);
}
.cad-ext-btn:active { background: rgba(255, 255, 255, 0.28); }
.cad-ext-btn:disabled { opacity: .5; }

.cad-viewer {
  position: relative;
  flex: 1;
  min-height: 0;
  background: #0d141c;
  overflow: hidden;
}
.cad-canvas-host {
  position: absolute;
  inset: 0;
}
.cad-mask {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: #0d141c;
  color: #dbe7f7;
  padding: 24px;
  text-align: center;
}
.cad-spinner {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 3px solid rgba(255, 255, 255, 0.16);
  border-top-color: #4C9AFF;
  animation: cad-spin 0.9s linear infinite;
}
@keyframes cad-spin { to { transform: rotate(360deg); } }
.cad-mask-text { font-size: 14px; font-weight: 600; }
.cad-mask-tip { font-size: 11.5px; color: #8fa3bd; line-height: 1.6; }

.cad-mask-error { gap: 8px; }
.cad-err-icon {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
  font-weight: 800;
  color: #fff;
  background: #E5484D;
}
.cad-err-title { font-size: 15px; font-weight: 700; color: #fff; }
.cad-err-msg { font-size: 12.5px; color: #b9c6d8; line-height: 1.6; word-break: break-all; }
.cad-err-actions { margin-top: 10px; display: flex; gap: 10px; }
.cad-btn {
  height: 36px;
  padding: 0 16px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  background: #2E6FE8;
}
.cad-btn.ghost { background: rgba(255, 255, 255, 0.12); }
.cad-btn:active { filter: brightness(1.1); }
</style>
