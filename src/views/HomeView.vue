<script setup>
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { getAllPhotos } from '@/utils/db'
import { createEmptyProject } from '@/utils/importer'
import { applyWatermark } from '@/utils/watermark'
import {
  isNative, ensureCameraPermission, openAppSettings, takePictureNative,
  saveImageToGalleryNative, getCurrentLocation, formatLocation, readFileAsDataUrl
} from '@/utils/camera'
import dayjs from 'dayjs'
import { askConfirm } from '@/utils/confirm'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const keyword = ref('')
const showCreate = ref(false)
const newName = ref('')
const newNameInput = ref(null)
const photoCounts = ref({})
const toast = ref('')
let toastTimer = null

// 右上角可折叠菜单（具体功能后续添加）
const menuOpen = ref(false)

// 右下角快速拍照
const quickBusy = ref(false)
const quickInput = ref(null)

const filtered = computed(() => {
  if (!keyword.value) return store.projects
  const k = keyword.value.toLowerCase()
  return store.projects.filter(p => p.name.toLowerCase().includes(k))
})

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}

function toggleMenu() {
  menuOpen.value = !menuOpen.value
}

function statOf(p) {
  let singles = 0, units = 0, sections = 0, items = 0
  for (const sp of p.singles || []) {
    singles++
    for (const u of sp.units || []) {
      units++
      const list = u.sections || []
      const ids = new Set(list.map(s => s.id))
      for (const s of list) {
        // 措施项目子分部不重复计入分部分项数
        if (!s.parentId || !ids.has(s.parentId)) sections++
        items += (s.items || []).length
      }
    }
  }
  return { singles, units, sections, items }
}

async function refreshCounts() {
  const photos = await getAllPhotos()
  const counts = {}
  photos.forEach(p => { counts[p.projectId] = (counts[p.projectId] || 0) + 1 })
  photoCounts.value = counts
}

function openCreate() {
  menuOpen.value = false
  newName.value = ''
  showCreate.value = true
  // 弹窗打开后自动聚焦输入框，确保软键盘弹出、可直接输入
  nextTick(() => { setTimeout(() => newNameInput.value?.focus(), 120) })
}

// 安卓 WebView 中文输入法（composition）下 v-model 可能不更新：改用 input 事件显式赋值
function onNameInput(e) {
  newName.value = e.target.value
}

async function createProject() {
  // 以输入框 DOM 中的实际文本为准（双保险，避免输入法合成态未提交）
  const domVal = newNameInput.value && newNameInput.value.value != null ? newNameInput.value.value : ''
  const name = (domVal || newName.value || '').trim()
  if (!name) { showToast('请输入工程名称'); newNameInput.value?.focus(); return }
  const project = createEmptyProject(name)
  await store.addProject(project)
  showCreate.value = false
  newName.value = ''
  router.push(`/project/${project.id}`)
}

async function deleteProject(p) {
  const ok = await askConfirm({
    title: '删除工程',
    message: `确定删除工程「${p.name}」？该工程下的所有照片也会被删除。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  await store.removeProject(p.id)
  showToast('已删除')
}

// ==================== 快速拍照（首页右下角 📷） ====================
function quickFileName() {
  return `快速拍照_${dayjs().format('YYYYMMDD_HHmmss')}.jpg`
}

/** 快速拍照水印：没有关联工程/清单项，只带时间、自定义文字及（开启时的）位置信息 */
async function buildQuickWatermarked(dataUrl) {
  let gps = ''
  if (store.watermarkConfig.showGps) {
    try {
      gps = formatLocation(await getCurrentLocation(12000))
    } catch (e) {
      gps = ''
    }
  }
  return applyWatermark(dataUrl, { gps }, store.watermarkConfig)
}

async function quickPhoto() {
  if (quickBusy.value) return
  menuOpen.value = false
  if (!isNative) {
    // 浏览器调试：用文件选择器模拟拍照
    quickInput.value?.click()
    return
  }
  quickBusy.value = true
  try {
    const granted = await ensureCameraPermission()
    if (!granted) {
      showToast('未获得相机权限')
      const go = await askConfirm({
        title: '需要相机权限',
        message: '未获得相机权限，是否前往系统设置开启？',
        confirmText: '去设置',
        cancelText: '取消'
      })
      if (go) openAppSettings()
      return
    }
    const dataUrl = await takePictureNative()
    const wmUrl = await buildQuickWatermarked(dataUrl)
    const fileName = quickFileName()
    const res = await saveImageToGalleryNative(wmUrl, fileName)
    showToast(`已保存到相册：${res.name || fileName}（相册 → 清单相机）`)
  } catch (err) {
    if (err && err.code === 'USER_CANCELLED') return
    const msg = (err && err.message) || '未知错误'
    showToast('快速拍照失败：' + msg)
  } finally {
    quickBusy.value = false
  }
}

async function onQuickFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file || quickBusy.value) return
  quickBusy.value = true
  try {
    const dataUrl = await readFileAsDataUrl(file)
    const wmUrl = await buildQuickWatermarked(dataUrl)
    const fileName = quickFileName()
    const a = document.createElement('a')
    a.href = wmUrl
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    showToast(`已生成照片：${fileName}`)
  } catch (err) {
    showToast('快速拍照失败：' + ((err && err.message) || err))
  } finally {
    quickBusy.value = false
  }
}

let offBack = null
onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (menuOpen.value) { menuOpen.value = false; return true }
      if (showCreate.value) { showCreate.value = false; return true }
      return false
    })
  }
  try {
    await store.loadSettings()
    await store.loadProjects()
    await refreshCounts()
    if (route.query.imported) {
      const n = Number(route.query.imported) || 0
      showToast(n > 1 ? `已导入 ${n} 个工程` : '文件已导入，已创建工程')
      try { router.replace({ path: '/', query: {} }) } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <div class="page">
    <header class="nav-bar home-nav">
      <span class="nav-btn nav-placeholder"></span>
      <span class="title">我的工程</span>
      <div class="menu-wrap">
        <button
          type="button"
          class="nav-btn menu-toggle"
          :class="{ open: menuOpen }"
          aria-label="菜单"
          @click.stop="toggleMenu"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M4 7h16" /><path d="M4 12h16" /><path d="M4 17h16" />
          </svg>
        </button>
        <div v-if="menuOpen" class="home-menu" @click.stop>
          <div class="home-menu-title">更多功能</div>
          <div class="home-menu-empty">菜单功能待添加，敬请期待</div>
        </div>
      </div>
    </header>
    <div v-if="menuOpen" class="menu-backdrop" @click="menuOpen = false"></div>

    <div class="search-box">
      <div class="search-input-wrap">
        <svg class="search-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" />
        </svg>
        <input :value="keyword" class="form-input" placeholder="搜索工程名称" @input="keyword = $event.target.value" />
      </div>
    </div>

    <div class="quick-actions">
      <button class="action-btn" @click="router.push('/import')">
        <span class="action-icon">📥</span><span>导入清单</span>
      </button>
      <button class="action-btn" @click="openCreate">
        <span class="action-icon">➕</span><span>新建工程</span>
      </button>
    </div>

    <div v-if="filtered.length" class="project-list">
      <div v-for="p in filtered" :key="p.id" class="project-card" @click="router.push(`/project/${p.id}`)">
        <div class="project-avatar">{{ p.name.charAt(0) }}</div>
        <div class="project-info">
          <div class="project-name">{{ p.name }}</div>
          <div class="project-meta">
            <span>{{ statOf(p).singles }} 个单项工程</span>
            <span>·</span>
            <span>{{ statOf(p).units }} 个单位工程</span>
            <span>·</span>
            <span>{{ statOf(p).items }} 个清单项</span>
            <span v-if="photoCounts[p.id]" class="photo-count">📷 {{ photoCounts[p.id] }}</span>
          </div>
        </div>
        <span class="delete-btn" @click.stop="deleteProject(p)">🗑</span>
      </div>
    </div>

    <div v-else class="empty-state">
      <div class="icon">📂</div>
      <div class="desc">还没有工程<br>导入清单或新建一个工程开始吧</div>
      <button class="btn btn-primary" @click="router.push('/import')">导入清单</button>
    </div>

    <button
      class="fab fab-quick"
      :class="{ busy: quickBusy }"
      :disabled="quickBusy"
      aria-label="快速拍照"
      @click="quickPhoto"
    >📷</button>
    <input ref="quickInput" type="file" accept="image/*" capture="environment" style="display:none" @change="onQuickFile" />

    <div v-if="toast" class="toast">{{ toast }}</div>

    <div v-if="showCreate" class="modal-mask" @click.self="showCreate = false">
      <div class="modal">
        <div class="modal-title">新建工程</div>
        <div class="form-group">
          <label class="form-label">工程名称</label>
          <input ref="newNameInput" :value="newName" class="form-input" placeholder="例如：XX学校智能化安装工程"
            autofocus @input="onNameInput" @keyup.enter="createProject" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" @click="showCreate = false">取消</button>
          <button class="btn btn-primary" @click="createProject">确定</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home-nav { position: relative; z-index: 55; }
.nav-placeholder { min-width: 34px; width: 34px; }
.menu-wrap { position: relative; display: flex; align-items: center; flex-shrink: 0; }
.menu-toggle {
  width: 34px; height: 34px; padding: 0; border-radius: 11px;
  display: flex; align-items: center; justify-content: center;
  color: #fff; background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.18);
  transition: background .15s;
}
.menu-toggle.open { background: rgba(255, 255, 255, 0.3); }
.menu-backdrop { position: fixed; inset: 0; z-index: 50; background: transparent; }
.home-menu {
  position: absolute; top: calc(100% + 14px); right: -4px;
  width: 200px; background: #fff; border-radius: 16px;
  box-shadow: 0 14px 34px rgba(16, 46, 100, 0.24);
  padding: 13px 15px; z-index: 70;
  border: 1px solid #E1ECFA;
}
.home-menu::before {
  content: ''; position: absolute; top: -6px; right: 14px;
  width: 12px; height: 12px; background: #fff;
  transform: rotate(45deg); border-left: 1px solid #E1ECFA;
  border-top: 1px solid #E1ECFA;
}
.home-menu-title {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; font-weight: 700; color: var(--text); line-height: 1.4;
}
.home-menu-title::before {
  content: ''; width: 6px; height: 6px; border-radius: 50%;
  background: var(--primary-bright);
}
.home-menu-empty {
  font-size: 12px; color: var(--text-light); line-height: 1.6;
  margin-top: 8px; padding-top: 9px; border-top: 1px solid #EDF3FB;
}
.search-box, .quick-actions { padding: 12px 14px 0; }
.search-input-wrap { position: relative; }
.search-icon {
  position: absolute; left: 13px; top: 50%; transform: translateY(-50%);
  color: #8EA3C4; pointer-events: none;
}
.search-input-wrap .form-input {
  padding: 11px 14px 11px 38px;
  border-radius: 13px;
  background: #fff;
  border-color: #DDE8F8;
  box-shadow: 0 3px 10px rgba(24, 70, 140, 0.05);
  font-size: 14px;
}
.quick-actions { display: flex; gap: 10px; }
.action-btn {
  flex: 1;
  background: #fff;
  border: 1px solid #DDE8F8;
  border-radius: 14px;
  padding: 12px 10px;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 9px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  box-shadow: var(--shadow-card);
  transition: transform .12s, background .15s;
}
.action-btn:active { transform: scale(.98); background: #F5F9FF; }
.action-icon {
  width: 36px; height: 36px; border-radius: 11px;
  display: flex; align-items: center; justify-content: center;
  font-size: 19px;
  background: linear-gradient(135deg, #EDF4FF 0%, #D9E9FF 100%);
  border: 1px solid #D2E2FA;
}
.action-btn:last-child .action-icon {
  background: linear-gradient(135deg, #FFF4E6 0%, #FFE2BD 100%);
  border-color: #FFD9AA;
}
.project-list { padding: 12px 14px 24px; }
.project-card {
  display: flex;
  align-items: center;
  gap: 12px;
  background: #fff;
  border-radius: 14px;
  padding: 13px 12px;
  margin-bottom: 10px;
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
  transition: background .15s, transform .12s;
}
.project-card:active { background: #F4F9FF; transform: scale(.995); }
.project-avatar {
  width: 46px; height: 46px;
  border-radius: 13px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 18px; font-weight: 700;
  flex-shrink: 0;
  box-shadow: 0 5px 12px rgba(30, 91, 190, 0.28);
}
.project-info { flex: 1; min-width: 0; }
.project-name { font-size: 15px; font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-meta { font-size: 11.5px; color: var(--text-light); margin-top: 5px; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; line-height: 1.5; }
.photo-count {
  color: var(--primary); background: var(--primary-light);
  padding: 1px 7px; border-radius: 999px; font-weight: 600;
}
.delete-btn {
  width: 32px; height: 32px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: 50%;
  background: #F3F7FD;
  font-size: 14px; opacity: .7;
}
.delete-btn:active { background: #FFE9EA; opacity: 1; }
.fab-quick { font-size: 23px; padding: 0; line-height: 1; }
.fab-quick.busy { opacity: .7; animation: fab-pulse 1s ease-in-out infinite; }
@keyframes fab-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(.94); } }
</style>
