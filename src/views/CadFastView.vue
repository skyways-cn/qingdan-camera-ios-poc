<script setup>
import { ref, reactive, watch, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getAllDrawings, getDrawingBuffer } from '@/utils/db'
import { openDrawingExternal, formatDrawingSize } from '@/utils/drawing'
import { getOrBuildPack } from '@/utils/drawingPack'
import { FastCadViewer } from '@/cadfast/viewer'

/**
 * 应用内 CAD 图纸查看页（快速模式，2.0 起为默认）
 * - 图纸先由后台整理为“几何包”（只含线、弧、填充、文字的紧凑数据，体积约等于原图），
 *   查看时只读取屏幕范围内的部分绘制，内存占用与图纸大小基本无关，适合大图纸与多份图纸
 * - 拖动 / 缩放直接重绘；图元特别多时先移动已有画面，松手后补画细节
 * - 支持布局切换、图层开关、测距、适配窗口；复杂的填充、标注等可用右上角「专业模式」查看
 */

const route = useRoute()
const router = useRouter()

const drawing = ref(null)
const loading = ref(true)
const statusText = ref('正在准备查看器…')
const errorMsg = ref('')
const viewerHost = ref(null)
const hud = reactive({ loading: 0, textNote: '', panel: '' })
const layers = ref([])
const layouts = ref([])

let viewer = null
let offBack = null
let disposed = false
let initGen = 0 // 初始化代数：切换图纸后，旧的一次初始化在异步返回时自动作废
let backPath = '/'

// 打开耗时打点（只记录到 window.__gcCadPerf，便于排查慢在哪一步，不影响界面）
let perfT0 = typeof performance !== 'undefined' ? performance.now() : 0
const perf = {}
function mark(name) {
  try {
    perf[name] = Math.round(performance.now() - perfT0)
    window.__gcCadPerf = perf
  } catch (e) { /* ignore */ }
}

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

function errText(e, fallback = '未知错误') {
  if (!e) return fallback
  const s = typeof e === 'string' ? e : (e.message || String(e))
  const text = String(s).replace(/^Error:\s*/i, '').trim()
  return text ? text.slice(0, 260) : fallback
}

async function onExternalOpen() {
  if (!drawing.value) return
  try {
    await openDrawingExternal(drawing.value)
  } catch (e) {
    errorMsg.value = '调用外部 CAD 应用失败：' + ((e && e.message) || e)
  }
}

/** 专业模式：完整 CAD 引擎，适合查看填充、标注等复杂图形 */
function goPro() {
  const id = String(route.params.id || '')
  router.replace(id ? `/cad/${id}` : '/')
}

function togglePanel(name) {
  hud.panel = hud.panel === name ? '' : name
}

function onLayout(i) {
  if (!viewer) return
  viewer.setLayout(i)
  hud.panel = ''
}

function onLayer(i) {
  if (!viewer) return
  const l = layers.value[i]
  l.on = !l.on
  viewer.setLayerVisible(i, l.on)
}

function allLayers(on) {
  if (!viewer) return
  layers.value.forEach((l, i) => { l.on = on; viewer.setLayerVisible(i, on) })
}

let measuring = false
function toggleMeasure() {
  if (!viewer) return
  measuring = !measuring
  viewer.setMeasure(measuring)
}

function destroyViewer() {
  if (window.__gcFastViewer === viewer) window.__gcFastViewer = null
  if (viewer) {
    try { viewer.destroy() } catch (e) { /* ignore */ }
    viewer = null
  }
}

async function initViewer() {
  const id = String(route.params.id || '')
  if (!id) throw new Error('缺少图纸编号')
  const gen = ++initGen
  const stale = () => disposed || gen !== initGen
  perfT0 = performance.now()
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
  const raw = await getDrawingBuffer(id)
  mark('buffer')
  if (!raw || !raw.byteLength) throw new Error('图纸文件数据不存在或已损坏，请重新导入')
  if (stale()) return
  if (!supportsWebGL2()) {
    throw new Error('当前设备 WebView 不支持 WebGL2 图形渲染，无法在应用内查看图纸，请点击下方「用外部应用打开」')
  }
  const ext = String(meta.ext || (String(meta.name || '').toLowerCase().endsWith('.dxf') ? 'dxf' : 'dwg')).toLowerCase()

  // 几何包：导入后已在后台生成时直接读取；否则现在生成（独立线程，带进度）
  const res = await getOrBuildPack(raw, ext, {
    onProgress: (stage, ratio) => {
      if (stale()) return
      if (stage === 'parse') statusText.value = '正在解析图纸…'
      else statusText.value = '正在整理图元 ' + Math.round((ratio || 0) * 100) + '%'
    },
    onFallback: () => { statusText.value = '正在解析图纸（兼容模式）…' }
  })
  perf.packSource = res.source
  perf.packBytes = res.blob.size
  if (stale()) return
  mark('pack')

  statusText.value = '正在加载图纸…'
  viewer = new FastCadViewer(viewerHost.value, {
    onState: (s) => { hud.loading = s.loading || 0; hud.textNote = s.textNote || '' },
    onError: (e) => { errorMsg.value = errText(e, '图纸显示中断'); loading.value = false }
  })
  await viewer.open(res.blob)
  if (stale()) { destroyViewer(); return }
  window.__gcFastViewer = viewer
  layers.value = viewer.getLayers()
  layouts.value = viewer.getLayouts()
  mark('open')
  // 等首帧与首批单元加载完成后再撤掉遮罩
  const t0 = Date.now()
  while (viewer && hud.loading > 0 && Date.now() - t0 < 8000) {
    await new Promise(r => setTimeout(r, 40))
  }
  if (stale()) return
  mark('ready')
  loading.value = false
}

async function runInit() {
  try {
    await initViewer()
  } catch (e) {
    if (disposed) return
    console.error('[CadFastView]', e)
    errorMsg.value = errText(e, '图纸打开失败')
    loading.value = false
    destroyViewer()
  }
}

onMounted(async () => {
  offBack = window.__gcRegisterBackInterceptor ? window.__gcRegisterBackInterceptor(() => {
    goBack()
    return true
  }) : null
  await runInit()
})

onUnmounted(() => {
  disposed = true
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  destroyViewer()
})

// 同一路由切换到另一张图纸时（如专业模式返回、列表快速切换），重新加载
watch(() => route.params.id, (nv, ov) => {
  if (!nv || nv === ov || disposed) return
  destroyViewer()
  window.__gcFastViewer = null
  hud.loading = 0
  hud.panel = ''
  layers.value = []
  layouts.value = []
  errorMsg.value = ''
  loading.value = true
  Object.keys(perf).forEach(k => delete perf[k])
  runInit()
})
</script>

<template>
  <div class="cad-page">
    <div class="cad-topbar">
      <button type="button" class="cad-back" aria-label="返回" @click="goBack">‹</button>
      <div class="cad-title-wrap">
        <div class="cad-title">{{ drawing ? (drawing.name || '未命名图纸') : '查看图纸' }}</div>
        <div v-if="drawing" class="cad-sub">
          {{ (drawing.ext || 'dwg').toUpperCase() }} · {{ drawing.version || drawing.format || '图纸' }} · {{ formatDrawingSize(drawing.size) }} · 快速模式
        </div>
      </div>
      <button type="button" class="cad-ext-btn" @click="goPro">专业模式</button>
      <button type="button" class="cad-ext-btn" :disabled="!drawing || loading" @click="onExternalOpen">外部打开</button>
    </div>

    <div ref="viewerHost" class="cad-viewer">
      <div v-if="hud.textNote && !loading" class="cad-note">{{ hud.textNote }}</div>
      <div v-if="hud.loading > 0 && !loading" class="cad-note cad-loading">正在加载…</div>
      <div v-if="measuring && !loading" class="cad-note cad-measure-tip">测距：点击两点查看距离（图纸单位）</div>

      <div v-if="!loading && !errorMsg" class="cad-toolbar">
        <button type="button" class="cad-tool" @click="viewer && viewer.fit()">适配</button>
        <button type="button" class="cad-tool" @click="viewer && viewer.zoomBy(1.5)">放大</button>
        <button type="button" class="cad-tool" @click="viewer && viewer.zoomBy(1 / 1.5)">缩小</button>
        <button v-if="layouts.length > 1" type="button" class="cad-tool" :class="{ active: hud.panel === 'layout' }" @click="togglePanel('layout')">布局</button>
        <button type="button" class="cad-tool" :class="{ active: hud.panel === 'layers' }" @click="togglePanel('layers')">图层</button>
        <button type="button" class="cad-tool" :class="{ active: measuring }" @click="toggleMeasure">测距</button>
      </div>

      <div v-if="hud.panel === 'layout'" class="cad-panel">
        <button
          v-for="l in layouts"
          :key="l.index"
          type="button"
          class="cad-panel-item"
          :class="{ on: viewer && viewer.layoutIdx === l.index }"
          @click="onLayout(l.index)"
        >{{ l.name || (l.model ? 'Model' : '布局') }}</button>
      </div>

      <div v-if="hud.panel === 'layers'" class="cad-panel">
        <div class="cad-panel-actions">
          <button type="button" class="cad-panel-btn" @click="allLayers(true)">全部显示</button>
          <button type="button" class="cad-panel-btn" @click="allLayers(false)">全部隐藏</button>
        </div>
        <div class="cad-layer-list">
          <button v-for="(l, i) in layers" :key="i" type="button" class="cad-layer" @click="onLayer(i)">
            <span class="cad-layer-dot" :style="{ background: '#' + [16, 8, 0].map(s => ((l.color >> s) & 255).toString(16).padStart(2, '0')).join('') }"></span>
            <span class="cad-layer-name">{{ l.name }}</span>
            <span class="cad-layer-state">{{ l.on ? '显示' : '隐藏' }}</span>
          </button>
        </div>
      </div>

      <div v-if="loading && !errorMsg" class="cad-mask">
        <div class="cad-spinner"></div>
        <div class="cad-mask-text">{{ statusText }}</div>
        <div class="cad-mask-tip">大图纸首次打开需整理图元，之后可秒开</div>
      </div>

      <div v-if="errorMsg" class="cad-mask cad-mask-error">
        <div class="cad-err-icon">!</div>
        <div class="cad-err-title">图纸打开失败</div>
        <div class="cad-err-msg">{{ errorMsg }}</div>
        <div class="cad-err-actions">
          <button type="button" class="cad-btn ghost" @click="goBack">返回</button>
          <button type="button" class="cad-btn ghost" @click="goPro">专业模式</button>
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
  padding: 0 9px;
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
  background: #000;
  overflow: hidden;
}
.cad-viewer :deep(.gcf-canvas),
.cad-viewer :deep(.gcf-text) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.cad-viewer :deep(.gcf-text) { pointer-events: none; }

.cad-note {
  position: absolute;
  left: 50%;
  top: 10px;
  transform: translateX(-50%);
  z-index: 6;
  padding: 4px 12px;
  border-radius: 14px;
  font-size: 11.5px;
  color: #dbe7f7;
  background: rgba(20, 30, 44, 0.78);
  white-space: nowrap;
  pointer-events: none;
}
.cad-measure-tip { top: auto; bottom: 64px; }
.cad-loading { color: #8fd0ff; }

.cad-toolbar {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: 7;
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: 14px;
  background: rgba(18, 27, 40, 0.86);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.cad-tool {
  height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: #dbe7f7;
  background: transparent;
  white-space: nowrap;
}
.cad-tool:active { background: rgba(255, 255, 255, 0.12); }
.cad-tool.active { color: #fff; background: #2E6FE8; }

.cad-panel {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 60px;
  z-index: 8;
  max-height: 46%;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: rgba(18, 27, 40, 0.96);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.cad-panel-actions { display: flex; gap: 8px; padding: 8px 10px 2px; }
.cad-panel-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 12px;
  color: #fff;
  background: rgba(255, 255, 255, 0.14);
}
.cad-layer-list { overflow-y: auto; padding: 6px 6px 8px; }
.cad-panel-item, .cad-layer {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 9px;
  font-size: 13px;
  color: #dbe7f7;
  text-align: left;
  background: transparent;
}
.cad-panel-item:active, .cad-layer:active { background: rgba(255, 255, 255, 0.1); }
.cad-panel-item.on { color: #fff; background: #2E6FE8; }
.cad-layer-dot { width: 14px; height: 14px; border-radius: 4px; flex-shrink: 0; background: #fff; }
.cad-layer-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cad-layer-state { font-size: 11.5px; color: #8fa3bd; }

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
.cad-err-actions { margin-top: 10px; display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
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
