<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { uid, getPhotosByProject, getDrawingsByProjectAll, getDrawingsWithDataByProject, deleteDrawingsBySingle } from '@/utils/db'
import { buildPhotosZip, buildKcExport, saveAndShareExport } from '@/utils/exporter'
import { importDrawingFile } from '@/utils/drawing'
import { askConfirm } from '@/utils/confirm'
import ActionMenu from '@/components/ActionMenu.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const toast = ref('')
const itemPhotoCounts = ref({})
const projectPhotos = ref([])

const project = computed(() => store.current)

// ==================== 右上角折叠菜单：导入图纸 / 导出 / 编辑 ====================
const menuOpen = ref(false)
const menuItems = [
  { key: 'drawing', icon: '📐', label: '导入图纸' },
  { key: 'export', icon: '📤', label: '导出' },
  { key: 'edit', icon: '✏️', label: '编辑' }
]
const drawingInput = ref(null)
const drawings = ref([])
const drawingBusy = ref(false)

function onMenuSelect(key) {
  if (key === 'drawing') pickDrawing()
  else if (key === 'export') openExport()
  else if (key === 'edit' && project.value) openEdit('project', project.value)
}

function pickDrawing() {
  if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); return }
  drawingInput.value?.click()
}

async function reloadDrawings() {
  if (!project.value) return
  try {
    // 入口卡片显示工程下全部图纸张数（与二级图纸页范围一致）
    drawings.value = await getDrawingsByProjectAll(project.value.id)
  } catch (e) { /* ignore */ }
}

function openDrawingBrowse() {
  if (!project.value) return
  router.push({ name: 'drawingBrowse', params: { id: project.value.id } })
}

async function onDrawingPicked(e) {
  const file = e.target.files?.[0]
  if (file && project.value) {
    if (drawingBusy.value) { showToast('正在导入图纸，请稍候…'); e.target.value = ''; return }
    drawingBusy.value = true
    try {
      const meta = await importDrawingFile(file, { projectId: project.value.id, singleId: '' })
      await reloadDrawings()
      showToast(`图纸已导入：${meta.name}`)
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

// ==================== 导出（照片 ZIP / 工程 .KC） ====================
const showExport = ref(false)
const exportTab = ref('zip')
const exportScope = ref('project')
const exportSingleId = ref('')
const exportUnitId = ref('')
const exportBusy = ref(false)
const exportBusyText = ref('')

const exportUnits = computed(() => {
  const out = []
  for (const sp of project.value?.singles || []) {
    for (const u of sp.units || []) {
      out.push({
        id: u.id,
        singleName: sp.name || '单项工程',
        unitName: u.name || '单位工程',
        label: `${sp.name || '单项工程'} / ${u.name || '单位工程'}`
      })
    }
  }
  return out
})

const kcPreview = computed(() => {
  const p = project.value
  if (!p) return { items: 0, photos: 0 }
  let singles = p.singles || []
  if (exportScope.value === 'single') {
    singles = singles.filter(sp => sp.id === exportSingleId.value)
  } else if (exportScope.value === 'unit') {
    singles = singles
      .map(sp => ({ ...sp, units: (sp.units || []).filter(u => u.id === exportUnitId.value) }))
      .filter(sp => sp.units.length)
  }
  let items = 0
  const itemIds = new Set()
  for (const sp of singles) {
    for (const u of sp.units || []) {
      for (const s of u.sections || []) {
        for (const it of s.items || []) {
          items++
          itemIds.add(it.id)
        }
      }
    }
  }
  const photos = exportScope.value === 'project'
    ? projectPhotos.value.length
    : projectPhotos.value.filter(ph => itemIds.has(ph.itemId)).length
  return { items, photos }
})

function openExport() {
  if (!project.value) return
  const singles = project.value.singles || []
  if (!exportSingleId.value || !singles.some(sp => sp.id === exportSingleId.value)) {
    exportSingleId.value = singles[0]?.id || ''
  }
  const units = exportUnits.value
  if (!exportUnitId.value || !units.some(u => u.id === exportUnitId.value)) {
    exportUnitId.value = units[0]?.id || ''
  }
  exportScope.value = 'project'
  exportTab.value = 'zip'
  showExport.value = true
}

function closeExport() {
  if (exportBusy.value) return
  showExport.value = false
}

function yieldUi(ms = 50) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function doExportZip() {
  if (exportBusy.value || !project.value) return
  if (!projectPhotos.value.length) {
    showToast('该工程暂无照片，请先拍照')
    return
  }
  exportBusy.value = true
  exportBusyText.value = `正在生成 ZIP（${projectPhotos.value.length} 张）…`
  try {
    await yieldUi(80)
    const { bytes, fileName } = buildPhotosZip(project.value, projectPhotos.value)
    exportBusyText.value = '正在写入文件并打开分享…'
    await yieldUi(60)
    const res = await saveAndShareExport({
      fileName,
      bytes,
      mimeType: 'application/zip',
      title: '分享工程照片压缩包'
    })
    showToast(res && res.shared ? 'ZIP 已生成，请在分享面板选择 QQ / 微信' : 'ZIP 已生成并下载')
  } catch (e) {
    showToast('导出失败：' + ((e && e.message) || e))
  } finally {
    exportBusy.value = false
    exportBusyText.value = ''
  }
}

async function doExportKc() {
  if (exportBusy.value || !project.value) return
  const scope = { type: exportScope.value }
  if (scope.type === 'single') {
    if (!exportSingleId.value) { showToast('请选择要导出的单项工程'); return }
    scope.singleId = exportSingleId.value
  } else if (scope.type === 'unit') {
    if (!exportUnitId.value) { showToast('请选择要导出的单位工程'); return }
    scope.unitId = exportUnitId.value
  }
  exportBusy.value = true
  exportBusyText.value = '正在生成 .KC 工程文件…'
  try {
    await yieldUi(80)
    const projectDrawings = await getDrawingsWithDataByProject(project.value.id)
    const { text, fileName, photoCount, drawingCount = 0 } = buildKcExport(project.value, projectPhotos.value, scope, projectDrawings)
    exportBusyText.value = '正在写入文件并打开分享…'
    await yieldUi(60)
    const res = await saveAndShareExport({
      fileName,
      text,
      mimeType: 'application/octet-stream',
      title: '分享工程文件(.KC)'
    })
    const extra = drawingCount ? `、${drawingCount} 张图纸` : ''
    showToast(res && res.shared
      ? `.KC 已生成（含 ${photoCount} 张照片${extra}），请选择 QQ / 微信发送`
      : '工程文件已生成并下载')
  } catch (e) {
    showToast('导出失败：' + ((e && e.message) || e))
  } finally {
    exportBusy.value = false
    exportBusyText.value = ''
  }
}

// 单个单项工程已拍照片数 = 其下清单项照片数之和
function singlePhotos(sp) {
  let n = 0
  for (const u of sp.units || []) {
    for (const s of u.sections || []) {
      for (const it of s.items || []) n += itemPhotoCounts.value[it.id] || 0
    }
  }
  return n
}

function showToast(msg) { toast.value = msg; setTimeout(() => { toast.value = '' }, 1800) }

function singleStats(sp) {
  let units = 0, sections = 0, items = 0, amount = 0
  for (const u of sp.units || []) {
    units++
    const list = u.sections || []
    const ids = new Set(list.map(s => s.id))
    for (const s of list) {
      // 措施项目子分部不重复计入分部分项数
      if (!s.parentId || !ids.has(s.parentId)) sections++
      for (const it of s.items || []) {
        items++
        const t = Number(it.totalPrice) || 0
        amount += t || (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0)
      }
    }
  }
  return { units, sections, items, amount }
}
function formatMoney(n) {
  const v = Number(n) || 0
  return '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// 编辑弹窗：type = project | single
const editModal = ref(false)
const editType = ref('project')
const editTarget = ref(null)
const editName = ref('')
const editCode = ref('')
const nameInput = ref(null)

function openEdit(type, target) {
  editType.value = type
  editTarget.value = target || null
  editName.value = target?.name || ''
  editCode.value = target?.code || ''
  editModal.value = true
  nextTick(() => setTimeout(() => nameInput.value?.focus(), 120))
}
function openAddSingle() {
  openEdit('single', null)
}

async function saveEdit() {
  // 直接读取输入框 DOM，规避安卓输入法合成态 v-model 不更新
  const domName = nameInput.value && nameInput.value.value != null ? nameInput.value.value : ''
  const name = (domName || editName.value || '').trim()
  if (!name) { showToast('请输入名称'); nameInput.value?.focus(); return }
  const p = project.value
  if (editType.value === 'project') {
    p.name = name
  } else if (editType.value === 'single') {
    if (editTarget.value) {
      editTarget.value.name = name
      editTarget.value.code = (editCode.value || '').trim()
    } else {
      p.singles = p.singles || []
      p.singles.push({ id: uid(), code: (editCode.value || '').trim(), name, units: [] })
    }
  }
  await store.updateProject(p)
  editModal.value = false
  showToast('已保存')
}

async function removeSingle(sp) {
  const ok = await askConfirm({
    title: '删除单项工程',
    message: `确定删除单项工程「${sp.name}」？其下的单位工程与清单项也会被删除。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  const p = project.value
  p.singles = (p.singles || []).filter(x => x.id !== sp.id)
  await store.updateProject(p)
  await deleteDrawingsBySingle(sp.id)
  showToast('已删除')
}

function openSingle(sp) {
  router.push({ name: 'single', params: { id: project.value.id, singleId: sp.id } })
}

let offBack = null
onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (menuOpen.value) { menuOpen.value = false; return true }
      if (showExport.value) { closeExport(); return true }
      if (editModal.value) { editModal.value = false; return true }
      return false
    })
  }
  try {
    await store.loadProject(route.params.id)
    if (project.value) {
      const photos = await getPhotosByProject(project.value.id)
      projectPhotos.value = photos
      const counts = {}
      photos.forEach(p => { counts[p.itemId] = (counts[p.itemId] || 0) + 1 })
      itemPhotoCounts.value = counts
      await reloadDrawings()
      if (route.query.imported) showToast('文件已导入，已创建工程')
      else if (route.query.drawing) showToast('图纸已导入')
      if (route.query.imported || route.query.drawing) {
        try { router.replace({ path: route.path, query: {} }) } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
})
</script>

<template>
  <div class="page" v-if="project">
    <header class="nav-bar">
      <span class="nav-btn" @click="router.push('/')">‹</span>
      <span class="title">{{ project.name }}</span>
      <ActionMenu v-model:open="menuOpen" :items="menuItems" @select="onMenuSelect" />
    </header>

    <input ref="drawingInput" type="file" accept="*/*" class="hidden-file-input" @change="onDrawingPicked" />

    <div class="drawing-entry" @click="openDrawingBrowse">
      <span class="entry-icon">📐</span>
      <span class="entry-main">
        <span class="entry-title">本工程图纸</span>
        <span class="entry-desc">工程级 / 各单项 / 各单位工程图纸，点击查看、打开、分享、删除</span>
      </span>
      <span class="entry-count">{{ drawings.length }} 张</span>
      <span class="entry-arrow">›</span>
    </div>

    <div class="board-list">
      <div class="board-title">单项工程</div>
      <div v-for="(sp, si) in project.singles" :key="sp.id" class="board" @click="openSingle(sp)">
        <div class="board-index">{{ si + 1 }}</div>
        <div class="board-main">
          <div class="board-name-line">
            <div class="board-name">{{ sp.name || '单项工程' }}</div>
            <span v-if="singlePhotos(sp)" class="photo-badge" @click.stop="showToast('本单项工程已拍 ' + singlePhotos(sp) + ' 张照片')">📷{{ singlePhotos(sp) }}</span>
          </div>
          <div class="board-meta">
            <span>{{ singleStats(sp).units }} 个单位工程</span>
            <span>·</span>
            <span>{{ singleStats(sp).sections }} 个分部分项</span>
            <span>·</span>
            <span>{{ singleStats(sp).items }} 个清单项</span>
          </div>
        </div>
        <div class="board-actions">
          <button class="node-btn" @click.stop="openEdit('single', sp)">✎</button>
          <button class="node-btn" @click.stop="removeSingle(sp)">✕</button>
          <span class="board-arrow">›</span>
        </div>
      </div>
      <div v-if="!(project.singles || []).length" class="empty-board">
        <div class="icon">🏗️</div>
        <div>暂无单项工程，点击下方按钮添加</div>
      </div>
      <button class="add-btn block" @click="openAddSingle">＋ 添加单项工程</button>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <!-- 导出弹窗：照片 ZIP 批量导出 / 工程 .KC 文件导出 -->
    <div v-if="showExport" class="modal-mask export-mask" @click.self="closeExport">
      <div class="modal export-modal">
        <div class="export-head">
          <div class="export-head-icon">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14a2 2 0 0 0 2-2v-3H3v3a2 2 0 0 0 2 2Z" /></svg>
          </div>
          <div class="export-head-text">
            <div class="export-head-title">导出工程</div>
            <div class="export-head-sub">{{ project.name }}</div>
          </div>
          <button type="button" class="export-close" :disabled="exportBusy" aria-label="关闭" @click="closeExport">✕</button>
        </div>

        <div class="export-body">
          <div class="export-tabs">
            <button type="button" class="export-tab" :class="{ active: exportTab === 'zip' }" :disabled="exportBusy" @click="exportTab = 'zip'">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8" /><path d="M3 8l2.4-4h13.2L21 8" /><path d="M3 8h18" /><path d="M10 12h4" /></svg>
              <span class="tab-text"><b>照片 ZIP</b><em>按层级打包照片</em></span>
            </button>
            <button type="button" class="export-tab" :class="{ active: exportTab === 'kc' }" :disabled="exportBusy" @click="exportTab = 'kc'">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" /><path d="M14 2v6h6" /><path d="M8 13h8" /><path d="M8 17h5" /></svg>
              <span class="tab-text"><b>工程 .KC</b><em>完整备份与迁移</em></span>
            </button>
          </div>

          <template v-if="exportTab === 'zip'">
            <div class="export-card">
              <div class="card-label">压缩包目录结构</div>
              <div class="tree">
                <div class="tree-row lv1">
                  <span class="tree-node">工程</span>
                  <span class="tree-name">{{ project.name || '工程名称' }}</span>
                </div>
                <div class="tree-row lv2">
                  <span class="tree-line">└</span>
                  <span class="tree-node">单项工程</span>
                  <span class="tree-desc">按单项工程分文件夹</span>
                </div>
                <div class="tree-row lv3">
                  <span class="tree-line">└</span>
                  <span class="tree-node">单位工程</span>
                  <span class="tree-desc">按单位工程分文件夹</span>
                </div>
                <div class="tree-row lv4">
                  <span class="tree-line">└</span>
                  <span class="tree-node">分部分项</span>
                  <span class="tree-desc">按分部分项分文件夹</span>
                </div>
                <div class="tree-row lv5">
                  <span class="tree-line">└</span>
                  <span class="tree-node">照片</span>
                  <span class="tree-desc">序号_清单项_拍摄时间.jpg</span>
                </div>
              </div>
            </div>
            <div class="export-stat-grid">
              <div class="stat-cell">
                <strong>{{ projectPhotos.length }}</strong>
                <span>可导出照片（张）</span>
              </div>
              <div class="stat-cell">
                <strong>{{ (project.singles || []).length }}</strong>
                <span>单项工程（个）</span>
              </div>
            </div>
            <div v-if="!projectPhotos.length" class="export-warn">该工程还没有照片，请先拍照后再导出。</div>
            <button type="button" class="export-submit" :disabled="exportBusy || !projectPhotos.length" @click="doExportZip">
              <span v-if="exportBusy" class="export-spinner"></span>
              {{ exportBusy ? exportBusyText : '生成 ZIP 并分享' }}
            </button>
            <div class="export-tip">生成后自动打开系统分享面板，可发送给 QQ / 微信，或保存到文件管理。</div>
          </template>

          <template v-else>
            <div class="export-card">
              <div class="card-label">选择导出范围</div>
              <div class="scope-list">
                <button type="button" class="scope-card" :class="{ active: exportScope === 'project' }" :disabled="exportBusy" @click="exportScope = 'project'">
                  <span class="scope-radio"><i></i></span>
                  <span class="scope-info">
                    <b>整个工程</b>
                    <em>全部单项工程、单位工程、清单项与照片</em>
                  </span>
                </button>
                <button type="button" class="scope-card" :class="{ active: exportScope === 'single' }" :disabled="exportBusy" @click="exportScope = 'single'">
                  <span class="scope-radio"><i></i></span>
                  <span class="scope-info">
                    <b>单个单项工程</b>
                    <em>仅所选单项工程及其下全部内容</em>
                  </span>
                </button>
                <button type="button" class="scope-card" :class="{ active: exportScope === 'unit' }" :disabled="exportBusy" @click="exportScope = 'unit'">
                  <span class="scope-radio"><i></i></span>
                  <span class="scope-info">
                    <b>单个单位工程</b>
                    <em>仅所选单位工程及其下全部内容</em>
                  </span>
                </button>
              </div>
            </div>

            <div v-if="exportScope === 'single'" class="export-card">
              <div class="card-label">
                <span>选择单项工程</span>
                <span class="card-count">{{ (project.singles || []).length }} 个</span>
              </div>
              <div v-if="!(project.singles || []).length" class="pick-empty">暂无单项工程</div>
              <div v-else class="pick-list">
                <button
                  v-for="(sp, idx) in project.singles || []"
                  :key="sp.id"
                  type="button"
                  class="pick-item"
                  :class="{ active: exportSingleId === sp.id }"
                  :disabled="exportBusy"
                  @click="exportSingleId = sp.id"
                >
                  <span class="pick-index">{{ idx + 1 }}</span>
                  <span class="pick-name">{{ sp.name || '单项工程' }}</span>
                  <span class="pick-check">✓</span>
                </button>
              </div>
            </div>

            <div v-if="exportScope === 'unit'" class="export-card">
              <div class="card-label">
                <span>选择单位工程</span>
                <span class="card-count">{{ exportUnits.length }} 个</span>
              </div>
              <div v-if="!exportUnits.length" class="pick-empty">暂无单位工程</div>
              <div v-else class="pick-list">
                <button
                  v-for="u in exportUnits"
                  :key="u.id"
                  type="button"
                  class="pick-item unit-item"
                  :class="{ active: exportUnitId === u.id }"
                  :disabled="exportBusy"
                  @click="exportUnitId = u.id"
                >
                  <span class="pick-text">
                    <b>{{ u.unitName }}</b>
                    <em>{{ u.singleName }}</em>
                  </span>
                  <span class="pick-check">✓</span>
                </button>
              </div>
            </div>

            <div class="export-stat-grid">
              <div class="stat-cell">
                <strong>{{ kcPreview.items }}</strong>
                <span>包含清单项（项）</span>
              </div>
              <div class="stat-cell">
                <strong>{{ kcPreview.photos }}</strong>
                <span>包含照片（张）</span>
              </div>
            </div>
            <button type="button" class="export-submit" :disabled="exportBusy" @click="doExportKc">
              <span v-if="exportBusy" class="export-spinner"></span>
              {{ exportBusy ? exportBusyText : '生成 .KC 并分享' }}
            </button>
            <div class="export-tip">对方在本软件「导入清单」中选择 .KC 文件即可还原工程；即使聊天软件将后缀改为 .bin，也可直接导入。</div>
          </template>
        </div>
      </div>
    </div>

    <div v-if="editModal" class="modal-mask" @click.self="editModal = false">
      <div class="modal">
        <div class="modal-title">{{ editType === 'project' ? '编辑工程' : (editTarget ? '编辑单项工程' : '添加单项工程') }}</div>
        <div class="form-group" v-if="editType === 'single'">
          <label class="form-label">单项工程编码</label>
          <input :value="editCode" class="form-input" placeholder="如 1" @input="editCode = $event.target.value" />
        </div>
        <div class="form-group">
          <label class="form-label">单项工程名称</label>
          <input ref="nameInput" :value="editName" class="form-input" placeholder="如 1#楼" @input="editName = $event.target.value" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="editModal = false">取消</button>
          <button class="btn btn-primary" @click="saveEdit">保存</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 离屏隐藏的文件选择器（display:none 在部分 WebView 不触发文件选择） */
.hidden-file-input { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; overflow: hidden; }

/* ===== 导出弹窗 ===== */
.export-mask { padding: calc(14px + var(--safe-top)) 14px calc(14px + var(--safe-bottom)); }
.export-modal {
  padding: 0;
  max-width: 420px;
  border-radius: 20px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  max-height: 88vh;
  background: #fff;
  border: 1px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 22px 54px rgba(12, 38, 84, 0.34);
}
.export-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 16px 14px;
  background:
    radial-gradient(90% 140% at 100% 0%, rgba(255, 166, 74, 0.18) 0%, rgba(255, 166, 74, 0) 60%),
    linear-gradient(135deg, #EDF4FF 0%, #FFFFFF 75%);
  border-bottom: 1px solid #E6EFFB;
  flex-shrink: 0;
}
.export-head-icon {
  width: 42px; height: 42px; border-radius: 13px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 6px 14px rgba(31, 91, 181, 0.3);
  flex-shrink: 0;
}
.export-head-text { flex: 1; min-width: 0; }
.export-head-title { font-size: 17px; font-weight: 700; color: var(--text); line-height: 1.3; letter-spacing: .2px; }
.export-head-sub {
  font-size: 12px; color: var(--text-light); margin-top: 3px; line-height: 1.4;
  word-break: break-all;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.export-close {
  width: 30px; height: 30px; border-radius: 50%; flex-shrink: 0;
  background: #EDF3FC; color: #7487A6; font-size: 13px;
  display: flex; align-items: center; justify-content: center;
}
.export-close:active { background: #DCE8FA; }
.export-body { padding: 14px 16px 16px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
.export-tabs {
  display: flex; gap: 6px; padding: 4px;
  background: #EDF3FC; border-radius: 14px; margin-bottom: 14px;
}
.export-tab {
  flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 9px 6px; border-radius: 11px; color: #64799C;
  transition: background .18s, color .18s, box-shadow .18s;
}
.export-tab svg { flex-shrink: 0; }
.tab-text { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; line-height: 1.25; }
.export-tab b { font-size: 13px; font-weight: 700; white-space: nowrap; }
.export-tab em { font-style: normal; font-size: 10px; opacity: .78; white-space: nowrap; margin-top: 2px; }
.export-tab.active {
  background: var(--primary-gradient);
  color: #fff;
  box-shadow: 0 5px 12px rgba(31, 91, 181, 0.28);
}
.export-tab:disabled { opacity: .72; }
.export-card {
  background: #F6FAFF; border: 1px solid #E1ECFA;
  border-radius: 14px; padding: 12px; margin-bottom: 12px;
}
.card-label { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 10px; }
.card-count {
  font-size: 10px; font-weight: 600; color: var(--primary);
  background: var(--primary-light); border-radius: 999px; padding: 1px 7px;
}
.tree { display: flex; flex-direction: column; gap: 6px; }
.tree-row { display: flex; align-items: baseline; gap: 6px; font-size: 12px; line-height: 1.45; min-width: 0; }
.tree-row.lv2 { padding-left: 12px; }
.tree-row.lv3 { padding-left: 24px; }
.tree-row.lv4 { padding-left: 36px; }
.tree-row.lv5 { padding-left: 48px; }
.tree-line { color: #B7C9E4; flex-shrink: 0; }
.tree-node { color: var(--primary); font-weight: 600; flex-shrink: 0; }
.tree-row.lv1 .tree-node { color: var(--text); }
.tree-name, .tree-desc { color: var(--text-light); min-width: 0; word-break: break-all; }
.tree-row.lv1 .tree-name { color: var(--text); font-weight: 600; }
.export-stat-grid { display: flex; gap: 10px; margin-bottom: 12px; }
.stat-cell {
  flex: 1; min-width: 0;
  background: linear-gradient(180deg, #F5F9FF 0%, #E9F2FF 100%);
  border: 1px solid #DDE9FB;
  border-radius: 12px; padding: 10px 8px;
  display: flex; flex-direction: column; align-items: center; gap: 2px;
}
.stat-cell strong { font-size: 19px; font-weight: 700; color: var(--primary); line-height: 1.2; }
.stat-cell span { font-size: 11px; color: #6E84AA; line-height: 1.35; text-align: center; }
.export-warn {
  font-size: 12px; color: #B4232A; background: #FFF2F2;
  border: 1px solid #FFD5D7; border-radius: 10px;
  padding: 9px 10px; margin-bottom: 10px; line-height: 1.5;
}
.export-submit {
  width: 100%; min-height: 46px; border-radius: 12px;
  background: var(--primary-gradient); color: #fff;
  font-size: 15px; font-weight: 700; letter-spacing: .3px;
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 10px 14px; line-height: 1.35;
  box-shadow: 0 6px 15px rgba(31, 91, 181, 0.3);
}
.export-submit:active { opacity: .88; transform: translateY(1px); }
.export-submit:disabled { background: #E6EDF7; color: #9AAAC2; box-shadow: none; }
.export-spinner {
  width: 15px; height: 15px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff;
  animation: export-spin .8s linear infinite; flex-shrink: 0;
}
@keyframes export-spin { to { transform: rotate(360deg); } }
.export-tip { font-size: 11px; color: var(--text-light); line-height: 1.65; margin-top: 10px; text-align: center; }
.scope-list { display: flex; flex-direction: column; gap: 8px; }
.scope-card {
  display: flex; align-items: flex-start; gap: 10px; width: 100%; text-align: left;
  padding: 10px 11px; border-radius: 12px; background: #fff;
  border: 1.5px solid #E0EAF8; transition: border-color .15s, background .15s, box-shadow .15s;
}
.scope-card.active { border-color: var(--primary-bright); background: #F0F6FF; box-shadow: 0 3px 10px rgba(46, 111, 232, 0.1); }
.scope-radio {
  width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid #C3D4EC;
  flex-shrink: 0; margin-top: 1px;
  display: flex; align-items: center; justify-content: center; background: #fff;
}
.scope-card.active .scope-radio { border-color: var(--primary-bright); }
.scope-radio i { width: 9px; height: 9px; border-radius: 50%; background: transparent; }
.scope-card.active .scope-radio i { background: var(--primary-bright); }
.scope-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.scope-info b { font-size: 14px; color: var(--text); line-height: 1.4; font-weight: 600; }
.scope-info em { font-style: normal; font-size: 11px; color: var(--text-light); line-height: 1.45; word-break: break-all; }
.scope-card.active .scope-info b { color: var(--primary); }
.scope-card:disabled, .pick-item:disabled { opacity: .75; }
.pick-list {
  max-height: 168px; overflow-y: auto; -webkit-overflow-scrolling: touch;
  display: flex; flex-direction: column; gap: 6px; padding-right: 2px;
}
.pick-item {
  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  padding: 9px 10px; border-radius: 11px; background: #fff; border: 1px solid #E0EAF8;
  flex-shrink: 0;
}
.pick-item.active { border-color: var(--primary-bright); background: #EAF3FF; }
.pick-index {
  width: 21px; height: 21px; border-radius: 7px; background: #EDF3FC; color: #7B8FAD;
  font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.pick-item.active .pick-index { background: var(--primary-gradient); color: #fff; }
.pick-name { flex: 1; min-width: 0; font-size: 13px; color: var(--text); line-height: 1.4; word-break: break-all; }
.pick-item.active .pick-name { color: var(--primary); font-weight: 600; }
.pick-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pick-text b { font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.4; word-break: break-all; }
.pick-text em { font-style: normal; font-size: 11px; color: var(--text-light); line-height: 1.4; word-break: break-all; }
.pick-item.active .pick-text b { color: var(--primary); }
.pick-check { width: 18px; flex-shrink: 0; text-align: center; font-size: 13px; font-weight: 700; color: transparent; }
.pick-item.active .pick-check { color: var(--primary-bright); }
.pick-empty { font-size: 12px; color: var(--text-light); padding: 6px 2px; line-height: 1.5; }

/* ===== 工程页 ===== */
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
.board-list { padding: 8px 12px 26px; }
.board-title {
  display: flex; align-items: center; gap: 7px;
  font-size: 13px; font-weight: 700; color: var(--text-secondary);
  margin: 4px 2px 10px; letter-spacing: .3px;
}
.board-title::before {
  content: ''; width: 4px; height: 14px; border-radius: 3px; background: var(--primary-gradient);
}
.board {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  background: #fff;
  border-radius: 14px;
  padding: 14px 12px 14px 17px;
  margin-bottom: 10px;
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
  overflow: hidden;
  transition: background .15s, transform .12s;
}
.board::before {
  content: '';
  position: absolute;
  left: 0; top: 0; bottom: 0;
  width: 4px;
  background: var(--primary-gradient);
}
.board:active { background: #F4F9FF; transform: scale(.995); }
.board-index {
  width: 36px; height: 36px; border-radius: 11px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 15px; font-weight: 700; flex-shrink: 0;
  box-shadow: 0 4px 10px rgba(31, 91, 181, 0.26);
}
.board-main { flex: 1; min-width: 0; }
.board-name-line { display: flex; align-items: center; gap: 8px; }
.board-name { flex: 1; min-width: 0; font-size: 15px; font-weight: 700; color: var(--text); line-height: 1.45; word-break: break-all; }
.photo-badge {
  font-size: 11px; font-weight: 600;
  color: var(--primary); background: var(--primary-light);
  padding: 2px 7px; border-radius: 999px; white-space: nowrap; flex-shrink: 0;
}
.board-meta { font-size: 11.5px; color: var(--text-light); margin-top: 5px; display: flex; gap: 5px; flex-wrap: wrap; }
.board-actions { display: flex; align-items: center; gap: 1px; flex-shrink: 0; }
.node-btn {
  color: #8FA4C4; font-size: 15px; padding: 6px;
  border-radius: 8px; line-height: 1;
}
.node-btn:active { background: #EAF2FF; color: var(--primary); }
.board-arrow { font-size: 21px; color: #B7C7DF; margin-left: 1px; }
.empty-board { text-align: center; color: var(--text-light); font-size: 13px; padding: 30px 0 18px; }
.empty-board .icon { font-size: 40px; margin-bottom: 8px; }
.add-btn {
  width: 100%; padding: 13px;
  color: var(--primary); font-size: 14px; font-weight: 600;
  background: #F5F9FF;
  border-top: 1px dashed #C9DBF5;
}
.add-btn.block {
  border: 1.5px dashed #A9C7F2;
  border-radius: 13px;
  margin-top: 10px;
  background: #F5F9FF;
  box-shadow: 0 3px 10px rgba(24, 70, 140, 0.04);
}
.add-btn:active { background: #EAF3FF; }
</style>
