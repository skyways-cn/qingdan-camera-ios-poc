<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { uid, getPhotosByProject, getSingleDrawings } from '@/utils/db'
import { getSingleViewState } from '@/utils/viewState'
import { askConfirm } from '@/utils/confirm'
import { importDrawingFile } from '@/utils/drawing'
import ActionMenu from '@/components/ActionMenu.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const photoCounts = ref({})
// 滚动位置存入跨页面缓存：进入单位工程/拍照页再返回时保持原样
const uiState = getSingleViewState(route.params.singleId)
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

// ==================== 右上角折叠菜单：导入图纸 / 编辑 ====================
const menuOpen = ref(false)
const menuItems = [
  { key: 'drawing', icon: '📐', label: '导入图纸' },
  { key: 'edit', icon: '✏️', label: '编辑' }
]
const drawingInput = ref(null)
const drawings = ref([])
const drawingBusy = ref(false)

function onMenuSelect(key) {
  if (key === 'drawing') pickDrawing()
  else if (key === 'edit' && single.value) openEdit('single', single.value)
}

function pickDrawing() {
  if (!single.value || !project.value) { showToast('数据未就绪，请稍后重试'); return }
  if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); return }
  drawingInput.value?.click()
}

async function reloadDrawings() {
  if (!single.value) return
  try {
    drawings.value = await getSingleDrawings(single.value.id)
  } catch (e) { /* ignore */ }
}

function openDrawingBrowse() {
  if (!project.value || !single.value) return
  router.push({ name: 'drawingBrowseSingle', params: { id: project.value.id, singleId: single.value.id } })
}

async function onDrawingPicked(e) {
  const file = e.target.files?.[0]
  if (file && single.value && project.value) {
    if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); e.target.value = ''; return }
    drawingBusy.value = true
    try {
      const meta = await importDrawingFile(file, { projectId: project.value.id, singleId: single.value.id })
      await reloadDrawings()
      showToast(`图纸已导入本单项工程：${meta.name}`)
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

// ==================== 统计 ====================
function itemPhotoCount(it) { return photoCounts.value[it.id] || 0 }
function sectionPhotoCount(s) { return (s.items || []).reduce((n, it) => n + itemPhotoCount(it), 0) }
function unitPhotoCount(u) { return (u.sections || []).reduce((n, s) => n + sectionPhotoCount(s), 0) }
const singlePhotoCount = computed(() => (single.value?.units || []).reduce((n, u) => n + unitPhotoCount(u), 0))

/** 单位工程统计：分部分项数（措施项目的子分部不重复计数）/ 清单项数 */
function unitStats(u) {
  let sections = 0, items = 0
  const list = u.sections || []
  const ids = new Set(list.map(s => s.id))
  for (const s of list) {
    if (!s.parentId || !ids.has(s.parentId)) sections++
    items += (s.items || []).length
  }
  return { sections, items }
}

async function refreshPhotos() {
  if (!project.value) return
  const photos = await getPhotosByProject(project.value.id)
  const counts = {}
  photos.forEach(p => { counts[p.itemId] = (counts[p.itemId] || 0) + 1 })
  photoCounts.value = counts
}

// ==================== 进入单位工程 ====================
function openUnit(u) {
  if (!project.value || !single.value || !u) {
    showToast('数据未就绪，请稍后重试')
    return
  }
  try {
    const ret = router.push({
      name: 'unit',
      params: { id: project.value.id, singleId: single.value.id, unitId: u.id }
    })
    if (ret && typeof ret.catch === 'function') {
      ret.catch(err => showToast('无法打开单位工程：' + ((err && err.message) || err)))
    }
  } catch (err) {
    showToast('无法打开单位工程：' + ((err && err.message) || err))
  }
}

function backToProject() {
  const id = project.value && project.value.id
  const prev = window.history.state && window.history.state.back
  if (typeof prev === 'string' && /^\/project\/[^/]+$/.test(prev)) {
    router.back()
    return
  }
  if (!id) { router.replace('/'); return }
  try {
    router.replace({ name: 'project', params: { id } })
  } catch (err) {
    router.replace('/project/' + id)
  }
}

// ==================== 编辑弹窗：single / unit ====================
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
  const sp = single.value
  if (editType.value === 'single') {
    sp.name = name
    sp.code = (editCode.value || '').trim()
  } else if (editType.value === 'unit') {
    const u = (sp.units || []).find(x => x.id === editTarget.value.id)
    if (u) { u.name = name; u.code = (editCode.value || '').trim() }
  }
  await store.updateProject(project.value)
  editModal.value = false
  showToast('已保存')
}

async function addUnit() {
  const p = project.value
  if (!Array.isArray(single.value.units)) single.value.units = []
  const node = { id: uid(), name: '新单位工程', code: '', sections: [] }
  single.value.units.push(node)
  await store.updateProject(p)
  openEdit('unit', node)
}

async function removeUnit(u) {
  const ok = await askConfirm({
    title: '删除单位工程',
    message: `确定删除单位工程「${u.name || ''}」？其下的分部分项与清单项也会被删除。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  single.value.units = (single.value.units || []).filter(x => x.id !== u.id)
  await store.updateProject(project.value)
  showToast('已删除')
}

onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (menuOpen.value) { menuOpen.value = false; return true }
      if (editModal.value) { editModal.value = false; return true }
      return false
    })
  }
  try {
    await store.loadProject(route.params.id)
  } catch (e) { /* ignore */ }
  loaded.value = true
  if (project.value) {
    try { await refreshPhotos() } catch (e) { /* ignore */ }
    try { await reloadDrawings() } catch (e) { /* ignore */ }
    if (route.query.drawing) {
      showToast('图纸已导入本单项工程')
      try { router.replace({ path: route.path, query: {} }) } catch (e) { /* ignore */ }
    }
  }

  // 恢复进入单位工程/拍照页之前的滚动位置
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
    }, 160)
  }
})

onBeforeRouteLeave(() => {
  uiState.scrollTop = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <div class="page" v-if="loaded && project && single">
    <header class="nav-bar single-nav">
      <span class="nav-btn" @click="backToProject">‹</span>
      <div class="single-head">
        <div class="title single-title">{{ single.name || '单项工程' }}</div>
        <div v-if="singlePhotoCount" class="single-meta">
          <span class="photo-badge" @click="showToast('本单项工程已拍 ' + singlePhotoCount + ' 张照片')">📷 已拍 {{ singlePhotoCount }} 张</span>
        </div>
      </div>
      <ActionMenu v-model:open="menuOpen" :items="menuItems" @select="onMenuSelect" />
    </header>

    <input ref="drawingInput" type="file" accept="*/*" class="hidden-file-input" @change="onDrawingPicked" />

    <div class="drawing-entry" @click="openDrawingBrowse">
      <span class="entry-icon">📐</span>
      <span class="entry-main">
        <span class="entry-title">本单项工程图纸</span>
        <span class="entry-desc">点击查看、打开、分享、删除本单项工程的图纸</span>
      </span>
      <span class="entry-count">{{ drawings.length }} 张</span>
      <span class="entry-arrow">›</span>
    </div>

    <div class="board-list">
      <div class="board-title">单位工程</div>
      <div v-for="(u, ui) in single.units" :key="u.id" class="board" @click="openUnit(u)">
        <div class="board-index">{{ ui + 1 }}</div>
        <div class="board-main">
          <div class="board-name-line">
            <div class="board-name">{{ u.name || '单位工程' }}</div>
            <span v-if="unitPhotoCount(u)" class="photo-badge" @click.stop="showToast('本单位工程已拍 ' + unitPhotoCount(u) + ' 张照片')">📷{{ unitPhotoCount(u) }}</span>
          </div>
          <div class="board-meta">
            <span>{{ unitStats(u).sections }} 个分部分项</span>
            <span>·</span>
            <span>{{ unitStats(u).items }} 个清单项</span>
          </div>
        </div>
        <div class="board-actions">
          <button class="node-btn" @click.stop="openEdit('unit', u)">✎</button>
          <button class="node-btn" @click.stop="removeUnit(u)">✕</button>
          <span class="board-arrow">›</span>
        </div>
      </div>
      <div v-if="!(single.units || []).length" class="empty-board">
        <div class="icon">🏗️</div>
        <div>暂无单位工程，点击下方按钮添加</div>
      </div>
      <button class="add-btn block" @click="addUnit">＋ 添加单位工程</button>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <div v-if="editModal" class="modal-mask" @click.self="editModal = false">
      <div class="modal">
        <div class="modal-title">{{ editType === 'unit' ? '单位工程' : '单项工程' }}</div>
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
  </div>

  <div v-else class="page">
    <header class="nav-bar single-nav">
      <span class="nav-btn" @click="backToProject">‹</span>
      <div class="single-head">
        <div class="title single-title">{{ single && single.name ? single.name : '单项工程' }}</div>
      </div>
      <span class="nav-menu-placeholder" aria-hidden="true"></span>
    </header>
    <div class="empty-hint" style="margin:14px;">
      <div class="empty-icon">{{ loaded ? '⚠️' : '⏳' }}</div>
      <div>{{ loaded ? '未找到该单项工程，可能已被删除或数据未保存' : '正在加载…' }}</div>
      <button v-if="loaded" class="btn btn-primary" style="margin-top:14px;" @click="backToProject">返回工程</button>
    </div>
  </div>
</template>

<style scoped>
/* 单项工程题头：名称独立成行，可完整换行显示；照片数量放名称下方 */
.single-nav {
  align-items: center;
  gap: 8px;
  padding-top: calc(var(--safe-top) + 6px);
  padding-bottom: 6px;
  min-height: calc(64px + var(--safe-top));
}
.single-head {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 4px;
}
.nav-bar .title.single-title {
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
.single-meta { display: flex; align-items: center; gap: 6px; }
.single-nav .photo-badge { font-size: 11px; padding: 2px 8px; }
.nav-menu-placeholder { width: 64px; height: 32px; flex-shrink: 0; }
.hidden-file-input { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; overflow: hidden; }

/* 图纸入口卡片 */
.drawing-entry {
  display: flex; align-items: center; gap: 10px;
  margin: 12px 12px 4px; padding: 12px 12px;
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

.photo-badge {
  font-size: 11px; font-weight: 600;
  color: var(--primary); background: var(--primary-light);
  padding: 2px 7px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
}

/* ===== 单位工程卡片列表（与工程页单项工程卡片一致） ===== */
.board-list { padding: 8px 12px 26px; }
.board-title {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; font-weight: 700; color: var(--text-secondary);
  padding: 6px 2px 10px;
}
.board-title::before {
  content: ''; width: 4px; height: 13px; border-radius: 2px;
  background: var(--primary-gradient);
}
.board {
  position: relative;
  display: flex; align-items: center; gap: 11px;
  padding: 13px 12px;
  margin-bottom: 9px;
  background: linear-gradient(115deg, #FFFFFF 0%, #F4F8FF 100%);
  border: 1px solid #DCE8FA;
  border-radius: 14px;
  box-shadow: var(--shadow-card);
  transition: transform .12s, background .12s;
}
.board::before {
  content: ''; position: absolute; left: 0; top: 12px; bottom: 12px;
  width: 3px; border-radius: 0 3px 3px 0;
  background: var(--primary-gradient);
}
.board:active { background: #F4F9FF; transform: scale(.995); }
.board-index {
  width: 30px; height: 30px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: 9px;
  font-size: 13px; font-weight: 700; color: var(--primary);
  background: var(--primary-light);
  border: 1px solid #D2E3FC;
}
.board-main { flex: 1; min-width: 0; }
.board-name-line { display: flex; align-items: center; gap: 8px; }
.board-name { flex: 1; min-width: 0; font-size: 15px; font-weight: 700; color: var(--text); line-height: 1.45; word-break: break-all; }
.board-meta { font-size: 11.5px; color: var(--text-light); margin-top: 5px; display: flex; gap: 5px; flex-wrap: wrap; }
.board-actions { display: flex; align-items: center; gap: 1px; flex-shrink: 0; }
.node-btn { color: #8FA4C4; font-size: 15px; padding: 4px 5px; border-radius: 7px; line-height: 1; }
.node-btn:active { background: #E6F0FF; color: var(--primary); }
.board-arrow { font-size: 21px; color: #B7C7DF; margin-left: 1px; }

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
.empty-board { text-align: center; color: var(--text-light); font-size: 13px; padding: 24px 12px; }
.empty-board .icon { font-size: 34px; margin-bottom: 8px; }
.empty-hint {
  text-align: center; color: var(--text-light); font-size: 13px;
  padding: 28px 16px; background: #fff;
  border: 1px solid #E1EBF9; border-radius: 13px;
  box-shadow: var(--shadow-card); line-height: 1.6;
}
.empty-icon { font-size: 36px; margin-bottom: 8px; }
</style>
