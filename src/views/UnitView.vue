<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { uid, getPhotosByProject, getUnitDrawings } from '@/utils/db'
import { getUnitViewState } from '@/utils/viewState'
import { askConfirm } from '@/utils/confirm'
import { importDrawingFile } from '@/utils/drawing'
import { autoLinkDrawingToItems } from '@/utils/drawingLink'
import ActionMenu from '@/components/ActionMenu.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const photoCounts = ref({})
// 折叠/展开/滚动位置按单位工程缓存：进入清单项拍照页再返回时保持原样
const uiState = getUnitViewState(route.params.unitId)
const expanded = uiState.expanded
const expandedDesc = uiState.expandedDesc
const expandedNote = uiState.expandedNote
const toast = ref('')
const loaded = ref(false)
let offBack = null
let toastTimer = null

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2200)
}

const project = computed(() => store.current)
const single = computed(() => (project.value?.singles || []).find(s => s.id === route.params.singleId) || null)
const unit = computed(() => (single.value?.units || []).find(u => u.id === route.params.unitId) || null)

// ==================== 横屏特征描述溢出检测 ====================
const descEls = new Map()
const descOverflow = ref({})
let measureRaf = 0
let measureTimer = 0
function setDescRef(id, el) {
  if (el) descEls.set(id, el)
  else descEls.delete(id)
}
function measureDescOverflow() {
  const next = {}
  descEls.forEach((el, id) => {
    if (el && el.isConnected && el.scrollHeight > el.clientHeight + 2) next[id] = true
  })
  descOverflow.value = next
}
function scheduleMeasure() {
  if (measureRaf) cancelAnimationFrame(measureRaf)
  measureRaf = requestAnimationFrame(() => {
    measureRaf = 0
    measureDescOverflow()
  })
}

const isLandscape = ref(false)
let mq = null
function updateOrientation() {
  if (mq) isLandscape.value = mq.matches
  else isLandscape.value = window.innerWidth > window.innerHeight
  nextTick(() => {
    scheduleMeasure()
    if (measureTimer) clearTimeout(measureTimer)
    measureTimer = setTimeout(measureDescOverflow, 150)
  })
}

// ==================== 右上角菜单：导入图纸 / 编辑单位工程 ====================
const menuOpen = ref(false)
const menuItems = [
  { key: 'drawing', icon: '📐', label: '导入图纸' },
  { key: 'edit', icon: '✏️', label: '编辑' }
]
const drawingInput = ref(null)
const drawingBusy = ref(false)

function onMenuSelect(key) {
  if (key === 'drawing') pickDrawing()
  else if (key === 'edit' && unit.value) openEdit('unit', unit.value)
}

function pickDrawing() {
  if (!unit.value || !project.value || !single.value) { showToast('数据未就绪，请稍后重试'); return }
  if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); return }
  drawingInput.value?.click()
}

async function onDrawingPicked(e) {
  const file = e.target.files?.[0]
  if (file && unit.value && project.value && single.value) {
    if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); e.target.value = ''; return }
    drawingBusy.value = true
    try {
      const meta = await importDrawingFile(file, {
        projectId: project.value.id,
        singleId: single.value.id,
        unitId: unit.value.id
      })
      // 单位工程图纸自动关联到本单位工程下全部清单项
      let linked = 0
      try { linked = await autoLinkDrawingToItems(meta) } catch (err) { /* 关联失败不影响导入成功 */ }
      await reloadDrawings()
      showToast(linked ? `图纸已导入并关联 ${linked} 个清单项：${meta.name}` : `图纸已导入：${meta.name}`)
    } catch (err) {
      showToast('导入图纸失败：' + ((err && err.message) || err))
    } finally {
      drawingBusy.value = false
      e.target.value = ''
    }
  } else if (e && e.target) {
    e.target.value = ''
  }
}

// ==================== 本单位工程图纸入口 ====================
const drawings = ref([])

async function reloadDrawings() {
  if (!unit.value) return
  try {
    drawings.value = await getUnitDrawings(unit.value.id)
  } catch (e) { /* ignore */ }
}

function openDrawingBrowse() {
  if (!project.value || !single.value || !unit.value) return
  router.push({
    name: 'drawingBrowseUnit',
    params: { id: project.value.id, singleId: single.value.id, unitId: unit.value.id }
  })
}

// ==================== 折叠 / 展开 ====================
function toggle(key) {
  expanded[key] = !expanded[key]
  nextTick(() => {
    scheduleMeasure()
    setTimeout(measureDescOverflow, 80)
  })
}
function toggleDesc(id) { expandedDesc[id] = !expandedDesc[id] }
function toggleNote(id) { expandedNote[id] = !expandedNote[id] }

// ==================== 统计 ====================
function itemPhotoCount(it) { return photoCounts.value[it.id] || 0 }
function sectionPhotoCount(s) { return (s.items || []).reduce((n, it) => n + itemPhotoCount(it), 0) }
const unitPhotoCount = computed(() => (unit.value?.sections || []).reduce((n, s) => n + sectionPhotoCount(s), 0))
function itemCount(s) { return s.items?.length || 0 }

// ==================== 分部分项展示树：措施项目父分部 → 可折叠子分部 ====================
// 子分部在数据里与父分部同属 unit.sections（parentId 指向父分部 id），渲染时归入父分部下嵌套展示。
const sectionTree = computed(() => {
  const list = unit.value?.sections || []
  const ids = new Set(list.map(s => s.id))
  const kidsOf = new Map()
  for (const s of list) {
    if (s.parentId && ids.has(s.parentId) && s.parentId !== s.id) {
      if (!kidsOf.has(s.parentId)) kidsOf.set(s.parentId, [])
      kidsOf.get(s.parentId).push(s)
    }
  }
  const top = []
  for (const s of list) {
    if (s.parentId && ids.has(s.parentId) && s.parentId !== s.id) continue
    const kids = kidsOf.get(s.id) || []
    const parts = []
    if (kids.length) {
      // 父分部自身有清单项时先展示自身清单项，再依次展示各子分部
      if ((s.items || []).length) parts.push({ sec: s, header: false })
      for (const k of kids) parts.push({ sec: k, header: true })
    } else {
      parts.push({ sec: s, header: false })
    }
    top.push({ sec: s, kids, parts })
  }
  return top
})
const totalSections = computed(() => sectionTree.value.length)
function nodeParts(node) { return node.parts.map(p => p.sec) }
function nodeItemCount(node) { return nodeParts(node).reduce((n, s) => n + itemCount(s), 0) }
function nodePhotoCount(node) { return nodeParts(node).reduce((n, s) => n + sectionPhotoCount(s), 0) }
function nodeTotal(node) { return nodeParts(node).reduce((n, s) => n + sectionTotal(s), 0) }
const isFlatSections = computed(() => totalSections.value <= 1)
// 展开判定：扁平模式（0/1 个顶级分部分项）下顶级分部始终展开；子分部与多分部模式各自按折叠状态
function isNodeOpen(s) { return isFlatSections.value || !!expanded['s' + s.id] }
function isPartOpen(part) { return !part.header || !!expanded['s' + part.sec.id] }
function sectionTitle(s) {
  return (s && s.name) || project.value?.name || '分部分项工程'
}

function itemAmount(it) {
  const total = Number(it.totalPrice) || 0
  if (total) return total
  return (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0)
}
function sectionTotal(s) {
  return (s.items || []).reduce((sum, it) => sum + itemAmount(it), 0)
}
function formatMoney(n) {
  const v = Number(n) || 0
  return '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function numText(v) {
  if (v === '' || v === null || v === undefined) return '—'
  const n = Number(v)
  if (!isFinite(n)) return String(v)
  return String(Math.round(n * 10000) / 10000)
}

async function refreshPhotos() {
  if (!project.value) return
  const photos = await getPhotosByProject(project.value.id)
  const counts = {}
  photos.forEach(p => { counts[p.itemId] = (counts[p.itemId] || 0) + 1 })
  photoCounts.value = counts
}

// ==================== 拍照跳转 ====================
function takePhoto(s, item) {
  if (!project.value || !single.value || !unit.value || !s || !item) {
    showToast('数据未就绪，请稍后重试')
    return
  }
  try {
    const ret = router.push({
      name: 'item',
      params: {
        projectId: project.value.id,
        divisionId: unit.value.id,
        sectionId: s.id,
        itemId: item.id
      }
    })
    if (ret && typeof ret.catch === 'function') {
      ret.catch(err => showToast('无法打开拍照页：' + ((err && err.message) || err)))
    }
  } catch (err) {
    showToast('无法打开拍照页：' + ((err && err.message) || err))
  }
}

function backToSingle() {
  const id = project.value && project.value.id
  const sid = single.value && single.value.id
  const prev = window.history.state && window.history.state.back
  if (typeof prev === 'string' && /^\/project\/[^/]+\/single\/[^/]+$/.test(prev)) {
    router.back()
    return
  }
  if (!id || !sid) { router.push('/'); return }
  try {
    router.replace({ name: 'single', params: { id, singleId: sid } })
  } catch (err) {
    router.replace('/project/' + id + '/single/' + sid)
  }
}

// ==================== 编辑弹窗：unit / section ====================
const editModal = ref(false)
const editType = ref('')
const editTarget = ref(null)
const editName = ref('')
const editCode = ref('')
const nameInput = ref(null)

function openEdit(type, target) {
  editType.value = type
  editTarget.value = target
  editName.value = target?.name || ''
  editCode.value = target?.code || ''
  editModal.value = true
  nextTick(() => setTimeout(() => nameInput.value?.focus(), 120))
}

async function saveEdit() {
  const domName = nameInput.value && nameInput.value.value != null ? nameInput.value.value : ''
  const name = (domName || editName.value || '').trim()
  if (!name) { showToast('请输入名称'); nameInput.value?.focus(); return }
  const u = unit.value
  if (editType.value === 'unit') {
    u.name = name
    u.code = (editCode.value || '').trim()
  } else if (editType.value === 'section') {
    const s = (u.sections || []).find(x => x.id === editTarget.value.id)
    if (s) { s.name = name; s.code = (editCode.value || '').trim() }
  }
  await store.updateProject(project.value)
  editModal.value = false
  showToast('已保存')
  nextTick(() => { scheduleMeasure(); setTimeout(measureDescOverflow, 80) })
}

// ==================== 清单项快捷备注 ====================
const noteModal = ref(false)
const noteTarget = ref(null)
const noteValue = ref('')
const noteInput = ref(null)

function openNote(item) {
  noteTarget.value = item
  noteValue.value = item?.note || ''
  noteModal.value = true
  nextTick(() => setTimeout(() => noteInput.value?.focus(), 120))
}

async function saveNote() {
  const dom = noteInput.value && noteInput.value.value != null ? noteInput.value.value : noteValue.value
  const val = String(dom || '').trim()
  if (noteTarget.value) {
    noteTarget.value.note = val
    if (val) expandedNote[noteTarget.value.id] = true
  }
  await store.updateProject(project.value)
  noteModal.value = false
  showToast(val ? '备注已保存' : '备注已清除')
}

// ==================== 添加 / 删除 ====================
async function addItem(s) {
  const p = project.value
  if (!Array.isArray(s.items)) s.items = []
  const node = { id: uid(), name: '新清单项', code: '', description: '', unit: '', quantity: 0, unitPrice: 0, totalPrice: 0, note: '' }
  s.items.push(node)
  expanded['s' + s.id] = true
  await store.updateProject(p)
  nextTick(() => { scheduleMeasure(); setTimeout(measureDescOverflow, 80) })
  openNote(node)
}

async function addSection() {
  const p = project.value
  const u = unit.value
  if (!Array.isArray(u.sections)) u.sections = []
  const node = { id: uid(), name: '新分部分项工程', code: '', items: [] }
  u.sections.push(node)
  expanded['s' + node.id] = true
  await store.updateProject(p)
  openEdit('section', node)
}

async function removeCategory(type, parent, target) {
  const typeLabel = type === 'section' ? '分部分项' : '清单项'
  const name = target && target.name ? `「${target.name}」` : ''
  const ok = await askConfirm({
    title: `删除${typeLabel}`,
    message: `确定删除${typeLabel}${name}？该节点下的所有内容也会被删除。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  const p = project.value
  if (type === 'section') {
    // 删除措施项目父分部时一并删除其下子分部（避免留下悬空 parentId）
    unit.value.sections = unit.value.sections.filter(x => x.id !== target.id && x.parentId !== target.id)
  }
  else if (type === 'item') parent.items = parent.items.filter(x => x.id !== target.id)
  await store.updateProject(p)
  showToast('已删除')
  nextTick(() => { scheduleMeasure(); setTimeout(measureDescOverflow, 80) })
}

onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (menuOpen.value) { menuOpen.value = false; return true }
      if (noteModal.value) { noteModal.value = false; return true }
      if (editModal.value) { editModal.value = false; return true }
      return false
    })
  }
  if (window.matchMedia) {
    mq = window.matchMedia('(orientation: landscape)')
    updateOrientation()
    if (mq.addEventListener) mq.addEventListener('change', updateOrientation)
    else if (mq.addListener) mq.addListener(updateOrientation)
  } else {
    updateOrientation()
  }
  window.addEventListener('resize', updateOrientation)
  window.addEventListener('orientationchange', updateOrientation)

  try {
    await store.loadProject(route.params.id)
  } catch (e) { /* ignore */ }
  loaded.value = true
  if (project.value) {
    try { await refreshPhotos() } catch (e) { /* ignore */ }
  }
  try { await reloadDrawings() } catch (e) { /* ignore */ }
  await nextTick()
  scheduleMeasure()
  if (measureTimer) clearTimeout(measureTimer)
  measureTimer = setTimeout(measureDescOverflow, 300)

  const top = Number(uiState.scrollTop) || 0
  if (top > 0) {
    const restore = () => {
      try { window.scrollTo(0, top) } catch (e) { /* ignore */ }
    }
    requestAnimationFrame(restore)
    setTimeout(() => {
      const cur = window.scrollY || document.documentElement.scrollTop || 0
      if (Math.abs(cur - top) > 2) restore()
      else if (cur < top - 2) restore()
      scheduleMeasure()
    }, 160)
  }
})

onBeforeRouteLeave(() => {
  uiState.scrollTop = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  window.removeEventListener('resize', updateOrientation)
  window.removeEventListener('orientationchange', updateOrientation)
  if (mq) {
    if (mq.removeEventListener) mq.removeEventListener('change', updateOrientation)
    else if (mq.removeListener) mq.removeListener(updateOrientation)
  }
  if (measureRaf) cancelAnimationFrame(measureRaf)
  if (measureTimer) clearTimeout(measureTimer)
  if (toastTimer) clearTimeout(toastTimer)
  descEls.clear()
})
</script>

<template>
  <div class="page" v-if="loaded && project && single && unit">
    <header class="nav-bar unit-nav">
      <span class="nav-btn" @click="backToSingle">‹</span>
      <div class="unit-head">
        <div class="title unit-title">{{ unit.name || '单位工程' }}</div>
        <div v-if="unitPhotoCount" class="unit-meta">
          <span class="photo-badge" @click="showToast('本单位工程已拍 ' + unitPhotoCount + ' 张照片')">📷 已拍 {{ unitPhotoCount }} 张</span>
        </div>
      </div>
      <ActionMenu v-model:open="menuOpen" :items="menuItems" @select="onMenuSelect" />
    </header>

    <input ref="drawingInput" type="file" accept="*/*" class="hidden-file-input" @change="onDrawingPicked" />

    <div class="drawing-entry" @click="openDrawingBrowse">
      <span class="entry-icon">📐</span>
      <span class="entry-main">
        <span class="entry-title">本单位工程图纸</span>
        <span class="entry-desc">点击查看、打开、分享、删除本单位工程的图纸</span>
      </span>
      <span class="entry-count">{{ drawings.length }} 张</span>
      <span class="entry-arrow">›</span>
    </div>

    <div class="tree">
      <div v-if="!totalSections" class="empty-hint">
        <div class="empty-icon">🏗️</div>
        <div>暂无分部分项工程，点击下方「＋ 添加分部分项工程」开始创建</div>
      </div>
      <div v-for="node in sectionTree" :key="node.sec.id" class="section" :class="{ 'section-measure': node.sec.isMeasure }">
        <!-- 有多个分部分项时才折叠；0/1 个分部分项直接显示清单项 -->
        <div v-if="!isFlatSections" class="section-header" @click="toggle('s'+node.sec.id)">
          <span class="arrow">{{ expanded['s'+node.sec.id] ? '▼' : '▶' }}</span>
          <div class="node-title">{{ sectionTitle(node.sec) }}</div>
          <span v-if="node.sec.isMeasure && node.kids.length" class="tag tag-measure">含 {{ node.kids.length }} 个子分部</span>
          <span v-if="isLandscape" class="section-total">{{ formatMoney(nodeTotal(node)) }}</span>
          <span v-if="nodePhotoCount(node)" class="photo-badge">📷{{ nodePhotoCount(node) }}</span>
          <span class="tag tag-gray">{{ nodeItemCount(node) }} 项</span>
          <button class="node-btn" @click.stop="openEdit('section', node.sec)">✎</button>
          <button class="node-btn" @click.stop="removeCategory('section', null, node.sec)">✕</button>
        </div>
        <div v-else class="section-header section-header-flat">
          <div class="node-title">{{ sectionTitle(node.sec) }}</div>
          <span v-if="node.sec.isMeasure && node.kids.length" class="tag tag-measure">含 {{ node.kids.length }} 个子分部</span>
          <span v-if="isLandscape" class="section-total">{{ formatMoney(nodeTotal(node)) }}</span>
          <span v-if="nodePhotoCount(node)" class="photo-badge">📷{{ nodePhotoCount(node) }}</span>
          <span class="tag tag-gray">{{ nodeItemCount(node) }} 项</span>
          <button class="node-btn" @click.stop="openEdit('section', node.sec)">✎</button>
          <button class="node-btn" @click.stop="removeCategory('section', null, node.sec)">✕</button>
        </div>

        <template v-if="isNodeOpen(node.sec)">
          <!-- 普通分部：单一部分；措施项目：自身清单项（如有）+ 多个可折叠子分部 -->
          <template v-for="part in node.parts" :key="part.sec.id">
            <div v-if="part.header" class="sub-header" @click="toggle('s'+part.sec.id)">
              <span class="arrow">{{ expanded['s'+part.sec.id] ? '▼' : '▶' }}</span>
              <div class="node-title">{{ part.sec.name || '措施子分部' }}</div>
              <span v-if="isLandscape" class="section-total">{{ formatMoney(sectionTotal(part.sec)) }}</span>
              <span v-if="sectionPhotoCount(part.sec)" class="photo-badge">📷{{ sectionPhotoCount(part.sec) }}</span>
              <span class="tag tag-gray">{{ itemCount(part.sec) }} 项</span>
              <button class="node-btn" @click.stop="openEdit('section', part.sec)">✎</button>
              <button class="node-btn" @click.stop="removeCategory('section', null, part.sec)">✕</button>
            </div>

        <div v-if="isPartOpen(part)" class="item-list" :class="{ 'sub-item-list': part.header }">
          <div v-if="isLandscape" class="ls-head">
            <span class="ls-col name">项目名称</span>
            <span class="ls-col unit">计量单位</span>
            <span class="ls-col desc">项目特征描述</span>
            <span class="ls-col qty">工程量</span>
            <span class="ls-col price">综合单价</span>
            <span class="ls-col act"></span>
          </div>

          <template v-if="isLandscape">
            <div v-for="item in part.sec.items" :key="item.id" class="ls-item-wrap">
              <div class="item-row ls-row">
                <div class="ls-col name ls-name" @click="takePhoto(part.sec, item)">
                  {{ item.name || '—' }}
                  <span v-if="item.note" class="note-flag" title="备注" @click.stop="toggleNote(item.id)"></span>
                </div>
                <div class="ls-col unit">{{ item.unit || '—' }}</div>
                <div class="ls-col desc desc-cell">
                  <div class="desc-scroll" :ref="el => setDescRef(item.id, el)">{{ item.description || '—' }}</div>
                  <div v-if="descOverflow[item.id]" class="desc-more">↕ 上下滑动查看</div>
                </div>
                <div class="ls-col qty num">{{ numText(item.quantity) }}</div>
                <div class="ls-col price num">{{ numText(item.unitPrice) }}</div>
                <div class="ls-col act">
                  <span v-if="photoCounts[item.id]" class="photo-badge">📷{{ photoCounts[item.id] }}</span>
                  <button class="camera-btn" @click.stop="takePhoto(part.sec, item)">📷</button>
                  <button class="node-btn note-btn" title="快捷备注" @click.stop="openNote(item)">📝</button>
                </div>
              </div>
              <div v-if="item.note && expandedNote[item.id]" class="ls-note-row">备注：{{ item.note }}</div>
            </div>
          </template>

          <template v-else>
            <div v-for="item in part.sec.items" :key="item.id" class="item-row">
              <div class="item-main" @click="toggleDesc(item.id)">
                <span v-if="item.note" class="note-flag" title="备注" @click.stop="toggleNote(item.id)"></span>
                <div class="item-name-line">
                  <span class="item-name">{{ item.name || '—' }}</span>
                  <span class="desc-toggle">{{ expandedDesc[item.id] ? '收起特征 ▲' : '项目特征 ▼' }}</span>
                </div>
                <div class="item-metrics">
                  <div class="metric">
                    <span class="metric-label">计量单位</span>
                    <span class="metric-val">{{ item.unit || '—' }}</span>
                  </div>
                  <div class="metric">
                    <span class="metric-label">工程量</span>
                    <span class="metric-val">{{ numText(item.quantity) }}</span>
                  </div>
                  <div class="metric">
                    <span class="metric-label">综合单价</span>
                    <span class="metric-val">{{ numText(item.unitPrice) }}</span>
                  </div>
                </div>
                <div v-if="expandedDesc[item.id]" class="item-desc">
                  <span class="desc-label">项目特征描述</span>
                  <span>{{ item.description || '暂无项目特征描述' }}</span>
                </div>
                <div v-if="item.note && expandedNote[item.id]" class="item-note">
                  <span class="note-label">备注</span>{{ item.note }}
                </div>
              </div>
              <div class="item-actions">
                <span v-if="photoCounts[item.id]" class="photo-badge">📷{{ photoCounts[item.id] }}</span>
                <button class="camera-btn" @click.stop="takePhoto(part.sec, item)">📷</button>
                <button class="node-btn note-btn" title="快捷备注" @click.stop="openNote(item)">📝</button>
              </div>
            </div>
          </template>

          <div v-if="isLandscape && !(part.sec.items || []).length" class="empty-hint small">暂无清单项，点击下方按钮添加</div>
          <button class="add-btn" @click="addItem(part.sec)">＋ 添加清单项</button>
        </div>
          </template>
        </template>
      </div>
      <button class="add-btn block" @click="addSection">＋ 添加分部分项工程</button>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <div v-if="editModal" class="modal-mask" @click.self="editModal = false">
      <div class="modal">
        <div class="modal-title">{{ editType === 'section' ? '分部/分项工程' : '单位工程' }}</div>
        <div class="form-group">
          <label class="form-label">编码</label>
          <input :value="editCode" class="form-input" placeholder="可选" @input="editCode = $event.target.value" />
        </div>
        <div class="form-group">
          <label class="form-label">名称</label>
          <input ref="nameInput" :value="editName" class="form-input" placeholder="名称" @input="editName = $event.target.value" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="editModal = false">取消</button>
          <button class="btn btn-primary" @click="saveEdit">保存</button>
        </div>
      </div>
    </div>

    <div v-if="noteModal" class="modal-mask" @click.self="noteModal = false">
      <div class="modal">
        <div class="modal-title">清单项备注</div>
        <div class="note-target-name">{{ noteTarget?.name || '清单项' }}</div>
        <div class="form-group">
          <label class="form-label">备注内容</label>
          <textarea ref="noteInput" :value="noteValue" class="form-input" rows="4" placeholder="输入备注内容；保存后该清单项右上角显示红色角标" @input="noteValue = $event.target.value"></textarea>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="noteModal = false">取消</button>
          <button class="btn btn-primary" @click="saveNote">保存备注</button>
        </div>
      </div>
    </div>
  </div>

  <div v-else class="page">
    <header class="nav-bar unit-nav">
      <span class="nav-btn" @click="backToSingle">‹</span>
      <div class="unit-head">
        <div class="title unit-title">{{ unit && unit.name ? unit.name : '单位工程' }}</div>
      </div>
      <span class="nav-menu-placeholder" aria-hidden="true"></span>
    </header>
    <div class="empty-hint" style="margin:14px;">
      <div class="empty-icon">{{ loaded ? '⚠️' : '⏳' }}</div>
      <div>{{ loaded ? '未找到该单位工程，可能已被删除或数据未保存' : '正在加载…' }}</div>
      <button v-if="loaded" class="btn btn-primary" style="margin-top:14px;" @click="backToSingle">返回单项工程</button>
    </div>
  </div>
</template>

<style scoped>
/* 单位工程题头 */
.unit-nav {
  align-items: center;
  gap: 8px;
  padding-top: calc(var(--safe-top) + 6px);
  padding-bottom: 6px;
  min-height: calc(64px + var(--safe-top));
}
.unit-head {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 4px;
}
.nav-bar .title.unit-title {
  flex: none;
  width: 100%;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
  text-align: left;
  white-space: normal;
  word-break: break-all;
  overflow-wrap: anywhere;
}
.unit-meta { display: flex; align-items: center; gap: 6px; }
.unit-nav .photo-badge { font-size: 11px; padding: 2px 8px; }
.nav-menu-placeholder { width: 64px; height: 32px; flex-shrink: 0; }
/* 离屏隐藏的文件 input（display:none 在部分 WebView 不触发文件选择器） */
.hidden-file-input { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; overflow: hidden; }

/* 本单位工程图纸入口卡片 */
.drawing-entry {
  display: flex; align-items: center; gap: 10px;
  margin: 12px 10px 4px; padding: 12px 12px;
  background: #fff; border: 1px solid #E1EBF9; border-radius: 14px;
  box-shadow: var(--shadow-card); cursor: pointer;
}
.drawing-entry:active { background: #F4F9FF; transform: scale(.995); }
.entry-icon {
  width: 40px; height: 40px; flex-shrink: 0; border-radius: 10px;
  display: flex; align-items: center; justify-content: center; font-size: 21px;
  background: linear-gradient(135deg, #2E6FE8 0%, #1F5BB5 100%);
  box-shadow: 0 4px 10px rgba(31, 91, 181, 0.22);
}
.entry-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.entry-title { font-size: 14.5px; font-weight: 700; color: var(--text); }
.entry-desc { font-size: 11px; color: var(--text-light); line-height: 1.4; }
.entry-count { font-size: 11px; font-weight: 600; color: var(--primary); background: var(--primary-light, #EEF5FF); border-radius: 999px; padding: 2px 8px; flex-shrink: 0; }
.entry-arrow { font-size: 21px; color: #B7C7DF; flex-shrink: 0; }

.tree { padding: 8px 10px 24px; }
.tree > .section {
  background: #fff;
  overflow: hidden;
  border: 1px solid #DDE9F8;
  border-left: 4px solid var(--primary-bright);
  border-radius: 14px;
  margin-bottom: 10px;
  box-shadow: var(--shadow-card);
}
.section-header { display: flex; align-items: center; gap: 6px; padding: 12px; background: #F4F9FF; }
/* 0/1 个分部分项时的静态标题栏：不可折叠，清单项直接展开显示 */
.section-header-flat { cursor: default; }
/* 措施项目父分部：多个可折叠子分部嵌在其下 */
.section-measure { border-left-color: #3B82F6; }
.sub-header {
  display: flex; align-items: center; gap: 6px;
  padding: 10px 12px 10px 18px;
  background: #FAFCFF;
  border-top: 1px solid #E8F0FB;
  cursor: pointer;
}
.sub-header:active { background: #F0F6FF; }
.sub-header .node-title { font-size: 13px; font-weight: 600; color: #2D4268; }
.sub-header .arrow { margin-left: 2px; }
.sub-item-list { border-top: none; }
.sub-item-list .item-main { padding-left: 22px; }
.sub-item-list .ls-row { padding-left: 20px; }
.tag-measure {
  flex-shrink: 0; font-size: 10px; font-weight: 600;
  color: #1F5BB5; background: #E3EEFF; border-radius: 999px; padding: 1px 7px; white-space: nowrap;
}
.arrow { font-size: 10px; color: #7E96BC; width: 12px; flex-shrink: 0; }
.node-title { flex: 1; font-size: 14px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.node-btn { color: #8FA4C4; font-size: 15px; padding: 4px 5px; border-radius: 7px; line-height: 1; }
.node-btn:active { background: #E6F0FF; color: var(--primary); }
.section-total { font-size: 13px; font-weight: 700; color: var(--primary); white-space: nowrap; }
.item-list { border-top: 1px solid #E8F0FB; }
.item-row { display: flex; align-items: stretch; border-bottom: 1px solid #EDF3FB; background: #fff; }
.item-main { position: relative; flex: 1; min-width: 0; padding: 11px 8px 11px 14px; }
.item-name-line { display: flex; align-items: flex-start; gap: 8px; padding-right: 22px; }
.item-name { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; color: var(--text); line-height: 1.45; word-break: break-all; }
.desc-toggle {
  flex-shrink: 0; font-size: 11px; font-weight: 600;
  color: var(--primary-bright); background: #EDF4FF;
  border-radius: 6px; padding: 2px 6px; white-space: nowrap;
}
.item-metrics { display: flex; margin-top: 8px; gap: 8px; }
.metric { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.metric-label { font-size: 10px; color: var(--text-light); }
.metric-val { font-size: 13px; color: #2D4268; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item-desc {
  margin-top: 8px; padding: 8px 10px;
  background: #F4F9FF;
  border: 1px solid #E4EEFB;
  border-radius: 9px;
  font-size: 12px; line-height: 1.65; color: #3D547C;
  white-space: pre-wrap; word-break: break-all;
}
.desc-label { display: block; font-size: 10px; color: var(--primary); font-weight: 600; margin-bottom: 2px; }
.item-actions { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 4px 8px 4px 0; }
.camera-btn {
  width: 34px; height: 34px;
  display: flex; align-items: center; justify-content: center;
  font-size: 16px; padding: 0;
  border-radius: 10px;
  background: #EAF3FF;
  border: 1px solid #D0E1FA;
  box-shadow: 0 2px 6px rgba(31, 91, 181, 0.08);
}
.camera-btn:active { background: #DCEBFF; transform: scale(.95); }
.photo-badge {
  font-size: 11px; font-weight: 600;
  color: var(--primary); background: var(--primary-light);
  padding: 2px 7px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
}

/* 备注红色角标 */
.note-flag {
  position: absolute;
  top: 0;
  right: 0;
  width: 18px;
  height: 18px;
  z-index: 3;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.note-flag::after {
  content: '';
  display: block;
  width: 0;
  height: 0;
  margin-left: auto;
  border-top: 14px solid #E53935;
  border-left: 14px solid transparent;
}
.item-main > .note-flag { top: 0; right: 0; }
.item-note {
  margin-top: 6px; padding: 7px 9px;
  background: #FFF5F5; border-left: 3px solid #E53935; border-radius: 6px;
  font-size: 12px; color: #A61D1D; line-height: 1.55;
  white-space: pre-wrap; word-break: break-all;
}
.note-label { font-size: 10px; color: #E53935; font-weight: 700; margin-right: 5px; }
.ls-item-wrap { border-bottom: 1px solid #E8F0FB; }
.ls-item-wrap .ls-row { border-bottom: none; }
.ls-note-row { padding: 6px 10px; background: #FFF5F5; font-size: 12px; color: #A61D1D; line-height: 1.55; white-space: pre-wrap; word-break: break-all; }
.note-btn { color: var(--primary); font-size: 14px; }
.note-target-name {
  font-size: 13px; color: var(--text-secondary); margin-bottom: 10px; line-height: 1.5; word-break: break-all;
  background: #F4F9FF; border: 1px solid #E3EEFB; border-radius: 9px; padding: 8px 10px;
}
.add-btn {
  width: 100%; padding: 11px;
  color: var(--primary); font-size: 13px; font-weight: 600;
  background: #F5F9FF; border-top: 1px dashed #C9DBF5;
}
.add-btn:active { background: #EAF3FF; }
.add-btn.block {
  border: 1.5px dashed #A9C7F2; border-radius: 12px; margin-top: 10px;
  background: #F5F9FF; box-shadow: 0 3px 10px rgba(24, 70, 140, 0.04);
}
.empty-hint {
  text-align: center; color: var(--text-light); font-size: 13px;
  padding: 28px 16px; background: #fff;
  border: 1px solid #E1EBF9; border-radius: 13px;
  box-shadow: var(--shadow-card); line-height: 1.6;
}
.empty-hint.small {
  padding: 14px 12px; font-size: 12px; background: #FAFCFF;
  border: none; border-radius: 0; color: #93A5BF; box-shadow: none;
}
.empty-icon { font-size: 36px; margin-bottom: 8px; }

/* 横屏清单 */
.ls-head {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 10px;
  background: #DEEAFD;
  font-size: 11px; color: #2E4C7E; font-weight: 700;
  border-bottom: 1px solid #C9DAF3;
}
.ls-row { padding: 0 10px; gap: 6px; align-items: stretch; }
.ls-col { min-width: 0; }
.ls-head .ls-col, .ls-row .ls-col { padding: 6px 4px; }
.ls-row .ls-col { display: flex; flex-direction: column; justify-content: center; }
.ls-col.name { flex: 1.6; }
.ls-col.unit { flex: 0 0 64px; text-align: center; }
.ls-head .ls-col.unit { white-space: nowrap; }
.ls-col.desc { flex: 2.4; }
.ls-col.qty { flex: 0 0 76px; text-align: right; }
.ls-col.price { flex: 0 0 86px; text-align: right; }
.ls-head .ls-col.act, .ls-row .ls-col.act { flex: 0 0 100px; }
.ls-head .ls-col.act { padding: 6px 4px; }
.ls-row .ls-col.act { flex-direction: row; align-items: center; justify-content: flex-end; gap: 2px; min-width: 0; overflow: hidden; }
.ls-row .ls-col.act .photo-badge { font-size: 10px; padding: 1px 4px; line-height: 1.3; }
.ls-row .ls-col.act .camera-btn { width: 25px; height: 25px; font-size: 13px; padding: 0; border-radius: 7px; flex-shrink: 0; line-height: 1; }
.ls-row .ls-col.act .node-btn { font-size: 13px; padding: 3px; flex-shrink: 0; line-height: 1; }
.ls-row { font-size: 12px; color: #33496F; }
.ls-name { position: relative; padding-right: 18px !important; font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.45; word-break: break-all; }
.ls-row .ls-col.desc { justify-content: flex-start; }
.desc-scroll {
  width: 100%;
  max-height: 4.5em;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  touch-action: pan-y;
  font-size: 12px;
  color: #55678A;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  padding-right: 2px;
}
.desc-more { font-size: 10px; color: var(--primary-bright); font-weight: 600; line-height: 1.2; margin-top: 2px; white-space: nowrap; flex-shrink: 0; }
.num { font-variant-numeric: tabular-nums; }
.ls-col.unit, .ls-row .ls-col.unit { color: #4B628D; }
</style>
