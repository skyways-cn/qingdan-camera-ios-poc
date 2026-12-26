<script setup>
import { ref, reactive, onMounted, onBeforeUnmount, onUnmounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { applyWatermark, makeThumbnail } from '@/utils/watermark'
import { getPhotosByItem, getDrawingsByProjectAll, uid } from '@/utils/db'
import {
  isNative, ensureCameraPermission, takePictureNative, pickImageNative,
  openAppSettings, getCurrentLocation, formatLocation
} from '@/utils/camera'
import { openDrawingExternal, formatDrawingSize, formatDrawingTime } from '@/utils/drawing'
import dayjs from 'dayjs'
import { askConfirm } from '@/utils/confirm'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()

const project = ref(null)
const single = ref(null)
const division = ref(null) // 单位工程
const section = ref(null)  // 分部/分项工程
const item = ref(null)
const photos = ref([])
const busy = ref(false)
const toast = ref('')
const errorMsg = ref('')
const showSettingsBtn = ref(false)
const showWatermarkConfig = ref(false)
const cameraInput = ref(null)   // 拍照：capture=environment（仅浏览器调试用）
const galleryInput = ref(null)  // 相册：无 capture（仅浏览器调试用）

// ==================== 清单项关联图纸 ====================
const showDrawingPicker = ref(false)   // 图纸多选弹窗
const allDrawings = ref([])             // 当前工程全部图纸（工程级 + 单项级）
const linkedDrawings = ref([])          // 本清单项已关联的图纸（含元数据的完整对象）
const pickedIds = ref([])               // 弹窗内临时勾选的图纸 id
const drawingBusyId = ref('')           // 正在打开的图纸 id

function showToast(msg) { toast.value = msg; setTimeout(() => { toast.value = '' }, 2000) }

// ==================== 清单项信息编辑（与原“编辑清单项”合并到拍照页） ====================
const EDIT_KEYS = ['code', 'name', 'description', 'note', 'unit', 'quantity', 'unitPrice']
const edit = reactive({ code: '', name: '', description: '', note: '', unit: '', quantity: '', unitPrice: '' })
const fieldRefs = {}
let editDirty = false
let saveTimer = null
let pendingSave = Promise.resolve()

function setFieldRef(key, el) {
  if (el) fieldRefs[key] = el
  else delete fieldRefs[key]
}
function resetEditFromItem() {
  if (!item.value) return
  for (const k of EDIT_KEYS) {
    edit[k] = item.value[k] === undefined || item.value[k] === null ? '' : item.value[k]
  }
  editDirty = false
}
function onFieldInput(key, val) {
  edit[key] = val
  editDirty = true
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { saveTimer = null; flushEdit() }, 500)
}
function onFieldChange() {
  // 失焦/输入法确认后同步 DOM 真实值并立即保存
  syncEditFromDom()
  flushEdit()
}
function syncEditFromDom() {
  for (const k of EDIT_KEYS) {
    const el = fieldRefs[k]
    if (el && typeof el.value === 'string') edit[k] = el.value
  }
}
function toNum(v) {
  const n = Number(v)
  return isFinite(n) ? n : 0
}
function applyEditToItem() {
  if (!item.value) return false
  const it = item.value
  const next = {
    code: String(edit.code ?? ''),
    name: String(edit.name ?? ''),
    description: String(edit.description ?? ''),
    note: String(edit.note ?? ''),
    unit: String(edit.unit ?? ''),
    quantity: toNum(edit.quantity),
    unitPrice: toNum(edit.unitPrice)
  }
  let changed = false
  for (const k of EDIT_KEYS) {
    if (it[k] !== next[k]) { it[k] = next[k]; changed = true }
  }
  return changed
}
/** 把编辑内容写回清单项并落库；返回 Promise，调用方可等待保存完成 */
function flushEdit() {
  if (!project.value || !item.value) return Promise.resolve()
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  const changed = applyEditToItem()
  if (!editDirty && !changed) return pendingSave
  editDirty = false
  const p = project.value
  pendingSave = store.updateProject(p).catch(() => {})
  return pendingSave
}

const watermarkText = computed(() => {
  const f = store.watermarkConfig.fields || []
  const parts = []
  if (f.includes('projectName') && project.value) parts.push(`工程：${project.value.name}`)
  if ((f.includes('divisionName') || f.includes('unitName')) && division.value) parts.push(`单位工程：${division.value.name}`)
  if (f.includes('sectionName') && section.value) parts.push(`分部分项：${section.value.name}`)
  if (f.includes('itemName') && item.value) {
    const nm = edit.name || item.value.name || ''
    const code = edit.code || item.value.code || ''
    parts.push(`清单项：${nm}${code ? '（' + code + '）' : ''}`)
  }
  parts.push(`时间：${dayjs().format('YYYY-MM-DD HH:mm:ss')}`)
  if (store.watermarkConfig.showGps) parts.push('位置：拍照时自动获取')
  if (store.watermarkConfig.customText) parts.push(store.watermarkConfig.customText)
  return parts.join('\n')
})

/** 在新层级 singles → units → sections → items 中定位当前位置 */
function locate(p, unitId, sectionId, itemId) {
  for (const sp of (p.singles || [])) {
    for (const u of (sp.units || [])) {
      if (u.id !== unitId) continue
      const s = (u.sections || []).find(x => x.id === sectionId) || null
      const it = s ? (s.items || []).find(x => x.id === itemId) || null : null
      return { sp, u, s, it }
    }
  }
  return { sp: null, u: null, s: null, it: null }
}

async function loadData() {
  const p = await store.loadProject(route.params.projectId)
  if (!p) { errorMsg.value = '工程不存在或已被删除'; return }
  project.value = p
  const loc = locate(p, route.params.divisionId, route.params.sectionId, route.params.itemId)
  single.value = loc.sp
  division.value = loc.u
  section.value = loc.s
  item.value = loc.it
  resetEditFromItem()
  if (!item.value) errorMsg.value = '未找到对应清单项，可能已被删除'
  await refreshPhotos()
  await refreshLinkedDrawings()
}

async function refreshPhotos() {
  photos.value = await getPhotosByItem(route.params.itemId)
}

// ---------- 关联图纸 ----------
// E2：把缩略图紧凑数组转成 SVG line 段（每 7 个数字一组：x1,y1,x2,y2,r,g,b）
const thumbLineCache = new WeakMap()
function thumbLines(thumb) {
  if (!thumb || !thumb.lines) return []
  let arr = thumbLineCache.get(thumb)
  if (!arr) {
    const L = thumb.lines
    arr = []
    for (let i = 0; i + 6 < L.length; i += 7) {
      arr.push({
        x1: L[i], y1: L[i + 1], x2: L[i + 2], y2: L[i + 3],
        color: 'rgb(' + L[i + 4] + ',' + L[i + 5] + ',' + L[i + 6] + ')'
      })
    }
    thumbLineCache.set(thumb, arr)
  }
  return arr
}

/** 由清单项 drawingIds 解析出图纸对象；自动过滤已删除的失效 id */
async function refreshLinkedDrawings() {
  const ids = (item.value && Array.isArray(item.value.drawingIds)) ? item.value.drawingIds : []
  if (!ids.length || !project.value) { linkedDrawings.value = []; return }
  const all = await getDrawingsByProjectAll(project.value.id)
  const map = new Map(all.map(d => [d.id, d]))
  // 保持清单项里记录的关联顺序
  linkedDrawings.value = ids.map(id => map.get(id)).filter(Boolean)
}

/** 打开图纸多选弹窗：加载当前工程全部图纸，已关联的默认勾选 */
async function openDrawingPicker() {
  if (!project.value) { showToast('工程数据未加载'); return }
  try {
    allDrawings.value = await getDrawingsByProjectAll(project.value.id)
    pickedIds.value = (item.value && Array.isArray(item.value.drawingIds)) ? [...item.value.drawingIds] : []
    showDrawingPicker.value = true
  } catch (e) {
    showToast('加载图纸列表失败：' + ((e && e.message) || e))
  }
}

function togglePicked(id) {
  const i = pickedIds.value.indexOf(id)
  if (i >= 0) pickedIds.value.splice(i, 1)
  else pickedIds.value.push(id)
}

/** 保存勾选到清单项 drawingIds 并落库（走 flushEdit 的串行保存通道） */
async function confirmDrawingPicker() {
  if (!item.value) return
  item.value.drawingIds = [...pickedIds.value]
  editDirty = true
  await flushEdit()
  showDrawingPicker.value = false
  await refreshLinkedDrawings()
  showToast(pickedIds.value.length ? `已关联 ${pickedIds.value.length} 张图纸` : '已清空关联图纸')
}

/** 点击已关联图纸：调系统 CAD 应用打开 */
async function openLinkedDrawing(d) {
  if (!d || !d.id || drawingBusyId.value) return
  drawingBusyId.value = d.id
  try {
    await openDrawingExternal(d)
  } catch (e) {
    showToast('打开图纸失败：' + ((e && e.message) || e))
  } finally {
    drawingBusyId.value = ''
  }
}

/** 移除单张关联（不删除图纸本身） */
async function unlinkDrawing(d) {
  const ok = await askConfirm({
    title: '取消关联',
    message: `确定取消图纸「${d.name || '图纸'}」与本清单项的关联？图纸本身不会被删除。`,
    confirmText: '取消关联',
    cancelText: '返回',
    danger: true
  })
  if (!ok || !item.value) return
  const ids = Array.isArray(item.value.drawingIds) ? item.value.drawingIds.filter(x => x !== d.id) : []
  item.value.drawingIds = ids
  editDirty = true
  await flushEdit()
  await refreshLinkedDrawings()
  showToast('已取消关联')
}

/**
 * 拍照/选图主路径：走原生桥 window.GcNative（MainActivity.addJavascriptInterface 注入）
 *  -> 应用内 CameraActivity（CameraX 原生预览 + 快门，CameraX 失败自动退回系统相机）
 *  -> Action 结果经 window.__gcNativeResult(id, payload) 回到 JS。
 * 这条链路不经过 Capacitor 插件桥，也不依赖 WebView 文件选择器；原生环境失败时不再降级到
 * <input type=file>（WebView 上常无反应），而是把真实错误常驻显示在页面上便于排查。
 */
async function capture(source = 'camera') {
  if (busy.value) {
    showToast('正在处理中，请稍候…')
    return
  }
  errorMsg.value = ''
  showSettingsBtn.value = false
  if (isNative) {
    busy.value = true
    try {
      // 先把当前编辑内容保存，水印与清单保持一致
      syncEditFromDom()
      await flushEdit()
      let dataUrl
      if (source === 'camera') {
        const granted = await ensureCameraPermission()
        if (!granted) {
          errorMsg.value = '未获得相机权限：请点击下方“打开权限设置”，在 权限 → 相机 中允许本应用使用相机后重试。'
          showSettingsBtn.value = true
          showToast('未获得相机权限')
          return
        }
        dataUrl = await takePictureNative()
      } else {
        dataUrl = await pickImageNative()
      }
      await processPhoto(dataUrl)
    } catch (err) {
      if (err && err.code === 'USER_CANCELLED') return
      const code = (err && err.code) || ''
      const msg = (err && err.message) || '未知错误'
      errorMsg.value = `相机调用失败：${msg}${code ? '（' + code + '）' : ''}`
      showToast('相机调用失败，请查看提示')
      if (code === 'PERMISSION_DENIED' || code === 'PERMISSION_ERROR' || code === 'BRIDGE_MISSING' || /权限|相机组件/.test(msg)) {
        showSettingsBtn.value = true
      }
    } finally {
      busy.value = false
    }
    return
  }
  // 浏览器环境（开发调试）
  fallbackToInput(source)
}

function fallbackToInput(source) {
  const input = source === 'camera' ? cameraInput.value : galleryInput.value
  if (!input) { errorMsg.value = '文件选择组件未就绪'; return }
  try { input.click() } catch (e) { errorMsg.value = '无法打开相机：' + (e.message || '') }
}

function openSettings() {
  try { openAppSettings() } catch (e) { /* ignore */ }
}

async function onWebFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  busy.value = true
  errorMsg.value = ''
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
    syncEditFromDom()
    await flushEdit()
    await processPhoto(dataUrl)
  } catch (err) {
    errorMsg.value = '处理失败：' + ((err && err.message) || '未知错误')
  } finally {
    busy.value = false
  }
}

async function processPhoto(dataUrl) {
  if (!project.value || !division.value || !section.value || !item.value) {
    errorMsg.value = '清单项数据不完整，无法保存照片'
    return
  }
  const meta = {
    projectName: project.value?.name,
    divisionName: division.value?.name,
    sectionName: section.value?.name,
    itemName: item.value?.name,
    itemCode: item.value?.code,
    gps: ''
  }
  let gpsMissing = false
  if (store.watermarkConfig.showGps) {
    try {
      const loc = await getCurrentLocation(12000)
      meta.gps = formatLocation(loc)
      if (!meta.gps) gpsMissing = true
    } catch (e) {
      gpsMissing = true
      meta.gps = ''
    }
  }
  const wmUrl = await applyWatermark(dataUrl, meta, store.watermarkConfig)
  const thumb = await makeThumbnail(wmUrl)
  const photo = {
    id: uid(),
    projectId: project.value.id,
    singleId: single.value?.id || '',
    divisionId: division.value.id,
    sectionId: section.value.id,
    itemId: item.value.id,
    dataUrl: wmUrl,
    thumbnail: thumb,
    watermarkText: watermarkText.value,
    note: '',
    createdAt: Date.now()
  }
  await store.addPhoto(photo)
  await refreshPhotos()
  showToast(gpsMissing
    ? '照片已保存并附加水印（未获取到位置信息）'
    : '照片已保存并附加水印')
}

async function removePhoto(p) {
  const ok = await askConfirm({
    title: '删除照片',
    message: '确定删除这张照片？删除后无法恢复。',
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  await store.removePhoto(p.id)
  await refreshPhotos()
  showToast('已删除')
}

function viewPhoto(p) { router.push(`/photo/${p.id}`) }

function toggleField(key) {
  const cfg = store.watermarkConfig
  if (!Array.isArray(cfg.fields)) cfg.fields = []
  const i = cfg.fields.indexOf(key)
  if (i >= 0) cfg.fields.splice(i, 1)
  else cfg.fields.push(key)
}

async function saveConfig() {
  await store.saveWatermark(store.watermarkConfig)
  showWatermarkConfig.value = false
  showToast('水印设置已保存')
}

async function saveNow() {
  syncEditFromDom()
  await flushEdit()
  showToast('已保存')
}

async function goBack() {
  try {
    syncEditFromDom()
    await flushEdit()
  } catch (e) { /* ignore */ }
  router.back()
}

let offBack = null
onMounted(() => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (showDrawingPicker.value) { showDrawingPicker.value = false; return true }
      if (showWatermarkConfig.value) { showWatermarkConfig.value = false; return true }
      // 返回前先保存当前编辑内容再回到清单界面
      goBack()
      return true
    })
  }
  loadData()
})

onBeforeUnmount(() => {
  syncEditFromDom()
  flushEdit()
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn" @click="goBack">‹</span>
      <span class="title">清单项拍照</span>
      <span class="nav-actions">
        <button class="nav-text-btn" @click="saveNow">保存</button>
        <button class="nav-text-btn" @click="showWatermarkConfig = true">水印</button>
      </span>
    </header>

    <!-- 清单项信息：直接在此编辑（原“编辑清单项”功能已合并到本页面） -->
    <div v-if="item" class="item-editor">
      <div class="editor-title">清单项信息（可直接修改，自动保存）</div>
      <div class="form-group">
        <label class="form-label">项目编码</label>
        <input :ref="el => setFieldRef('code', el)" :value="edit.code" class="form-input"
          placeholder="如 030507008001" @input="onFieldInput('code', $event.target.value)" @change="onFieldChange" />
      </div>
      <div class="form-group">
        <label class="form-label">项目名称</label>
        <input :ref="el => setFieldRef('name', el)" :value="edit.name" class="form-input"
          placeholder="清单项名称" @input="onFieldInput('name', $event.target.value)" @change="onFieldChange" />
      </div>
      <div class="form-group">
        <label class="form-label">项目特征描述</label>
        <textarea :ref="el => setFieldRef('description', el)" :value="edit.description" class="form-input" rows="3"
          placeholder="规格、型号、材质等特征" @input="onFieldInput('description', $event.target.value)" @change="onFieldChange"></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">备注</label>
        <textarea :ref="el => setFieldRef('note', el)" :value="edit.note" class="form-input" rows="2"
          placeholder="填写后清单项右上角显示红色角标" @input="onFieldInput('note', $event.target.value)" @change="onFieldChange"></textarea>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">计量单位</label>
          <input :ref="el => setFieldRef('unit', el)" :value="edit.unit" class="form-input"
            placeholder="台/套/米…" @input="onFieldInput('unit', $event.target.value)" @change="onFieldChange" />
        </div>
        <div class="form-group">
          <label class="form-label">工程量</label>
          <input :ref="el => setFieldRef('quantity', el)" :value="edit.quantity" class="form-input"
            type="number" inputmode="decimal" @input="onFieldInput('quantity', $event.target.value)" @change="onFieldChange" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">综合单价</label>
        <input :ref="el => setFieldRef('unitPrice', el)" :value="edit.unitPrice" class="form-input"
          type="number" inputmode="decimal" @input="onFieldInput('unitPrice', $event.target.value)" @change="onFieldChange" />
      </div>
    </div>

    <!-- 常驻错误提示：不自动消失，便于查看原因 -->
    <div v-if="errorMsg" class="error-bar">
      <div class="error-text">{{ errorMsg }}</div>
      <div class="error-actions">
        <button v-if="showSettingsBtn" class="err-btn" @click="openSettings">打开权限设置</button>
        <button class="err-btn ghost" @click="errorMsg = ''">知道了</button>
      </div>
    </div>

    <div class="wm-preview">
      <div class="wm-label">当前水印内容</div>
      <div class="wm-text">{{ watermarkText }}</div>
    </div>

    <div class="capture-area">
      <button class="capture-btn" @click="capture('camera')" :disabled="busy">
        <span class="capture-icon">📷</span>
        <span>{{ busy ? '处理中…' : '现场拍照' }}</span>
      </button>
      <button class="capture-btn secondary" @click="capture('gallery')" :disabled="busy">
        <span class="capture-icon">🖼️</span>
        <span>从相册选择</span>
      </button>
      <input ref="cameraInput" type="file" accept="image/*" capture="environment" class="hidden-file-input" @change="onWebFile" />
      <input ref="galleryInput" type="file" accept="image/*" class="hidden-file-input" @change="onWebFile" />
    </div>

    <div class="photo-section">
      <div class="section-title">已拍照片（{{ photos.length }}）</div>
      <div v-if="photos.length" class="photo-grid">
        <div v-for="p in photos" :key="p.id" class="photo-cell">
          <img :src="p.thumbnail" @click="viewPhoto(p)" />
          <button class="photo-del" @click="removePhoto(p)">✕</button>
          <div class="photo-time">{{ dayjs(p.createdAt).format('MM-DD HH:mm') }}</div>
        </div>
      </div>
      <div v-else class="empty-photo">暂无照片，点击上方按钮开始拍照</div>
    </div>

    <!-- 关联图纸 -->
    <div class="drawing-section">
      <div class="section-title">
        关联图纸（{{ linkedDrawings.length }}）
        <button class="link-edit-btn" @click="openDrawingPicker">{{ linkedDrawings.length ? '编辑关联' : '+ 关联图纸' }}</button>
      </div>
      <div v-if="linkedDrawings.length" class="linked-list">
        <div v-for="d in linkedDrawings" :key="d.id" class="linked-row"
          :class="{ busy: drawingBusyId === d.id }" @click="openLinkedDrawing(d)">
          <svg v-if="d.thumb" class="linked-thumb" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">
            <rect width="100" height="100" fill="#0d141c" />
            <line v-for="(seg, i) in thumbLines(d.thumb)" :key="i"
              :x1="seg.x1 * 100" :y1="seg.y1 * 100" :x2="seg.x2 * 100" :y2="seg.y2 * 100"
              :stroke="seg.color" stroke-width="0.6" stroke-linecap="round" />
          </svg>
          <div v-else class="linked-badge" :class="d.ext === 'dxf' ? 'dxf' : 'dwg'">{{ (d.ext || 'dwg').toUpperCase() }}</div>
          <div class="linked-info">
            <div class="linked-name">{{ d.name || '未命名图纸' }}</div>
            <div class="linked-meta">
              {{ formatDrawingSize(d.size) }} · {{ formatDrawingTime(d.importedAt) }} 导入
              <span v-if="d.unitId"> · 单位工程图纸</span>
              <span v-else-if="d.singleId"> · 单项工程图纸</span>
            </div>
          </div>
          <span class="linked-open">{{ drawingBusyId === d.id ? '打开中…' : '打开 ›' }}</span>
          <button class="linked-unlink" title="取消关联" @click.stop="unlinkDrawing(d)">✕</button>
        </div>
      </div>
      <div v-else class="empty-linked">未关联图纸。点击「关联图纸」从本工程的图纸中选择（可多选）。</div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <!-- 图纸多选弹窗 -->
    <div v-if="showDrawingPicker" class="modal-mask" @click.self="showDrawingPicker = false">
      <div class="modal picker-modal">
        <div class="modal-title">关联图纸</div>
        <div class="picker-hint">选择本清单项相关的图纸（可多选），已关联的默认勾选</div>
        <div class="picker-list">
          <label v-for="d in allDrawings" :key="d.id" class="picker-row">
            <input type="checkbox" :checked="pickedIds.includes(d.id)" @change="togglePicked(d.id)" />
            <span class="picker-info">
              <span class="picker-name">{{ d.name || '未命名图纸' }}</span>
              <span class="picker-meta">
                {{ (d.ext || 'dwg').toUpperCase() }} · {{ formatDrawingSize(d.size) }}
                <span v-if="d.unitId"> · 单位工程图纸</span>
                <span v-else-if="d.singleId"> · 单项工程图纸</span>
                <span v-else> · 工程图纸</span>
              </span>
            </span>
          </label>
          <div v-if="!allDrawings.length" class="picker-empty">
            当前工程还没有图纸。请先到「工程」或「单项工程」页面导入图纸后再关联。
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="showDrawingPicker = false">取消</button>
          <button class="btn btn-primary" @click="confirmDrawingPicker">确定（{{ pickedIds.length }}）</button>
        </div>
      </div>
    </div>

    <div v-if="showWatermarkConfig" class="modal-mask" @click.self="showWatermarkConfig = false">
      <div class="modal">
        <div class="modal-title">水印设置</div>
        <div class="form-group">
          <label class="form-label">显示字段</label>
          <div class="checkbox-grid">
            <label v-for="f in [
              {key:'projectName',label:'工程名称'},
              {key:'divisionName',label:'单位工程'},
              {key:'sectionName',label:'分部分项'},
              {key:'itemName',label:'清单项'},
              {key:'time',label:'拍摄时间'}
            ]" :key="f.key" class="checkbox-item">
              <input type="checkbox" :checked="(store.watermarkConfig.fields || []).includes(f.key)"
                @change="toggleField(f.key)" /> {{ f.label }}
            </label>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">位置信息</label>
          <label class="checkbox-item">
            <input type="checkbox" :checked="store.watermarkConfig.showGps"
              @change="store.watermarkConfig.showGps = $event.target.checked" />
            水印显示拍摄位置（地址 / 经纬度）
          </label>
          <div class="field-hint">开启后拍照时自动获取当前位置并写入水印，首次使用需授权位置权限</div>
        </div>
        <div class="form-group">
          <label class="form-label">自定义文字</label>
          <input :value="store.watermarkConfig.customText" class="form-input" placeholder="可选"
            @input="store.watermarkConfig.customText = $event.target.value" />
        </div>
        <div class="form-group">
          <label class="form-label">水印位置</label>
          <select :value="store.watermarkConfig.position" class="form-input"
            @change="store.watermarkConfig.position = $event.target.value">
            <option value="bottom">左下</option>
            <option value="bottom-right">右下</option>
            <option value="top">左上</option>
            <option value="top-right">右上</option>
            <option value="center">居中</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">字体大小：{{ store.watermarkConfig.fontSize }}</label>
          <input type="range" :value="store.watermarkConfig.fontSize" min="18" max="48" style="width:100%"
            @input="store.watermarkConfig.fontSize = Number($event.target.value)" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="showWatermarkConfig = false">取消</button>
          <button class="btn btn-primary" @click="saveConfig">保存设置</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.nav-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.nav-text-btn {
  color: #fff; font-size: 13px; padding: 5px 11px; white-space: nowrap;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.18);
}
.nav-text-btn:active { background: rgba(255, 255, 255, 0.28); }

.item-editor {
  background: #fff;
  margin: 12px 12px 10px;
  padding: 14px 14px 4px;
  border-radius: 15px;
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
}
.editor-title {
  display: flex; align-items: center; gap: 6px;
  font-size: 12px; font-weight: 600; color: var(--text-secondary);
  margin-bottom: 12px;
}
.editor-title::before {
  content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--primary-bright);
}
.item-editor .form-group { margin-bottom: 10px; }
.item-editor .form-label { font-size: 12px; margin-bottom: 4px; }
.item-editor .form-input { padding: 8px 10px; font-size: 14px; border-radius: 9px; }
.form-row { display: flex; gap: 10px; }
.form-row .form-group { flex: 1; min-width: 0; }
.field-hint { font-size: 11px; color: var(--text-light); margin-top: 5px; line-height: 1.5; }

.error-bar {
  margin: 0 12px 10px;
  background: #FFF3F3;
  border: 1px solid #FFD2D4;
  border-radius: 12px;
  padding: 11px 12px;
}
.error-text { font-size: 13px; color: #C62F35; line-height: 1.55; word-break: break-all; white-space: pre-wrap; }
.error-actions { display: flex; gap: 8px; margin-top: 8px; }
.err-btn { background: #D9363C; color: #fff; border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 600; }
.err-btn.ghost { background: #fff; color: #C62F35; border: 1px solid #F5AFB2; }

.wm-preview {
  margin: 0 12px 10px;
  padding: 11px 13px;
  border-radius: 13px;
  background: linear-gradient(135deg, #F2F8FF 0%, #E6F0FF 100%);
  border: 1px solid #D5E6FB;
  border-left: 4px solid var(--primary-bright);
}
.wm-label { font-size: 11px; font-weight: 700; color: var(--primary); margin-bottom: 4px; letter-spacing: .2px; }
.wm-text { font-size: 12px; color: #2D466F; white-space: pre-line; line-height: 1.6; }

.capture-area { display: flex; gap: 10px; padding: 0 12px 14px; }
.capture-btn {
  flex: 1;
  background: var(--accent-gradient);
  color: #fff;
  border-radius: 15px;
  padding: 15px 8px;
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  font-size: 14px; font-weight: 700; letter-spacing: .3px;
  box-shadow: 0 7px 18px rgba(255, 122, 0, 0.28);
  transition: transform .12s, opacity .15s;
}
.capture-btn:active { transform: translateY(1px); opacity: .9; }
.capture-btn.secondary {
  background: #fff;
  color: var(--primary);
  border: 1.5px solid #BCD5F6;
  box-shadow: 0 4px 12px rgba(31, 91, 181, 0.1);
}
.capture-btn:disabled { opacity: .55; }
.capture-icon { font-size: 25px; }

.photo-section { padding: 0 12px 26px; }
.section-title {
  display: flex; align-items: center; gap: 7px;
  font-size: 14px; font-weight: 700; color: var(--text);
  margin-bottom: 11px;
}
.section-title::before {
  content: ''; width: 4px; height: 15px; border-radius: 3px; background: var(--primary-gradient);
}
.photo-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.photo-cell {
  position: relative; aspect-ratio: 1;
  border-radius: 12px; overflow: hidden;
  background: #E8F0FB;
  border: 1px solid #DCE8F8;
  box-shadow: 0 3px 10px rgba(24, 70, 140, 0.1);
}
.photo-cell img { width: 100%; height: 100%; object-fit: cover; display: block; }
.photo-del {
  position: absolute; top: 5px; right: 5px;
  background: rgba(16, 38, 76, 0.68);
  color: #fff; border-radius: 50%;
  width: 23px; height: 23px; font-size: 12px;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.25);
}
.photo-time {
  position: absolute; bottom: 0; left: 0; right: 0;
  background: rgba(18, 48, 98, 0.56);
  color: #fff; font-size: 10px; text-align: center; padding: 3px;
}
.empty-photo {
  text-align: center; color: var(--text-light); font-size: 13px;
  padding: 28px 12px;
  background: #F7FAFF; border: 1px dashed #C9DBF5; border-radius: 13px;
}
.checkbox-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.checkbox-item {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; color: var(--text);
  padding: 8px 9px;
  background: #F5F9FF; border: 1px solid #E1EBF9;
  border-radius: 9px; line-height: 1.4;
}
.checkbox-item input { width: 16px; height: 16px; flex-shrink: 0; margin: 0; }
/* 离屏隐藏的文件 input（display:none 在部分 WebView 不触发文件选择器） */
.hidden-file-input { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; overflow: hidden; }

/* ---- 关联图纸 ---- */
.drawing-section { padding: 0 12px 26px; }
.drawing-section .section-title { justify-content: space-between; }
.link-edit-btn {
  font-size: 12px; font-weight: 600; color: var(--primary);
  background: #EEF5FF; border: 1px solid #D8E7FB;
  border-radius: 999px; padding: 4px 12px; white-space: nowrap;
}
.link-edit-btn:active { background: #DCEBFF; }
.linked-list { display: flex; flex-direction: column; gap: 8px; }
.linked-row {
  display: flex; align-items: center; gap: 9px;
  background: #fff; border: 1px solid #E1EBF9; border-radius: 12px;
  padding: 9px 10px; box-shadow: 0 3px 10px rgba(24, 70, 140, 0.07);
}
.linked-row:active { background: #F5F9FF; }
.linked-row.busy { opacity: .6; }
.linked-thumb, .linked-badge {
  width: 40px; height: 40px; border-radius: 9px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 9px; font-weight: 800; color: #fff; overflow: hidden;
  background: linear-gradient(135deg, #2E6FE8 0%, #1F5BB5 100%);
}
.linked-thumb { background: #0d141c; }
.linked-badge.dxf { background: linear-gradient(135deg, #16A36A 0%, #0E7F51 100%); }
.linked-info { flex: 1; min-width: 0; }
.linked-name {
  font-size: 13px; font-weight: 600; color: var(--text);
  line-height: 1.4; word-break: break-all;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.linked-meta { margin-top: 3px; font-size: 10.5px; color: var(--text-light); }
.linked-open { font-size: 12px; font-weight: 600; color: var(--primary); white-space: nowrap; flex-shrink: 0; }
.linked-unlink {
  flex-shrink: 0; width: 24px; height: 24px; border-radius: 50%;
  background: #FFF3F3; color: #C62F35; border: 1px solid #FFD9DB;
  font-size: 12px; display: flex; align-items: center; justify-content: center;
}
.empty-linked {
  text-align: center; color: var(--text-light); font-size: 12px;
  padding: 20px 12px; line-height: 1.6;
  background: #F7FAFF; border: 1px dashed #C9DBF5; border-radius: 13px;
}

/* 图纸多选弹窗 */
.picker-modal { max-height: 78vh; display: flex; flex-direction: column; overflow: hidden; }
.picker-hint { font-size: 11.5px; color: var(--text-light); line-height: 1.5; margin: -2px 0 10px; }
.picker-list {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 6px;
  margin-bottom: 4px;
}
.picker-row {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 11px; background: #F5F9FF; border: 1px solid #E1EBF9;
  border-radius: 10px; cursor: pointer;
}
.picker-row:active { background: #EAF2FF; }
.picker-row input { width: 18px; height: 18px; flex-shrink: 0; margin: 0; accent-color: var(--primary); }
.picker-info { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
.picker-name { font-size: 13px; font-weight: 600; color: var(--text); word-break: break-all; }
.picker-meta { font-size: 10.5px; color: var(--text-light); }
.picker-empty {
  text-align: center; color: var(--text-light); font-size: 12px; line-height: 1.6;
  padding: 24px 12px; background: #F7FAFF; border: 1px dashed #C9DBF5; border-radius: 10px;
}
</style>
