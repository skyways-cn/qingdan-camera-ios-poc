<script setup>
import { onMounted, onUnmounted, computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { isNative, hasAskedPermission, requestMediaPermissions } from '@/utils/camera'
import { confirmState, resolveConfirm } from '@/utils/confirm'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { checkVersionUpgrade } from '@/utils/versionNotice'
import { backfillUnitDrawingLinks } from '@/utils/drawingLink'
import UpgradeDialog from '@/components/UpgradeDialog.vue'
import { initIncomingFile, checkIncomingFile, incomingState } from '@/utils/incoming'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const showTabBar = computed(() => ['/', '/gallery', '/settings'].includes(route.path))

// 首次启动权限引导
const showPermissionGuide = ref(false)
const requesting = ref(false)

// 覆盖安装升级提示（旧版本 → 新版本）
const upgradeInfo = ref(null)

// ---------- 硬件返回键（MainActivity 拦截后回调 window.__gcHandleBack） ----------
const backToast = ref('')
let backToastTimer = null
let lastBackAt = 0
const BACK_DOUBLE_MS = 2000
const backInterceptors = new Set()

function showBackToast(msg) {
  backToast.value = msg
  if (backToastTimer) clearTimeout(backToastTimer)
  backToastTimer = setTimeout(() => { backToast.value = '' }, 1600)
}

function registerBackInterceptor(fn) {
  backInterceptors.add(fn)
  return () => { backInterceptors.delete(fn) }
}

/** 没有应用内历史时的层级兜底：按业务层级返回父页面 */
function fallbackParent(path) {
  let target = '/'
  if (/^\/item\//.test(path)) {
    const seg = path.split('/')
    const projectId = seg[2]
    if (projectId) {
      target = '/project/' + projectId
      const cur = store.current
      if (cur && cur.id === projectId) {
        const unitId = seg[3]
        const sp = (cur.singles || []).find(x => (x.units || []).some(u => u.id === unitId))
        if (sp) target = `/project/${projectId}/single/${sp.id}`
      }
    }
  } else if (/^\/project\/[^/]+\/single\/[^/]+$/.test(path)) {
    target = '/project/' + path.split('/')[2]
  } else if (/^\/project\/[^/]+$/.test(path)) {
    target = '/'
  } else if (/^\/photo\//.test(path)) {
    target = '/gallery'
  }
  router.replace(target)
}

/**
 * 返回键处理：
 *  - 弹窗/浮层优先关闭；
 *  - 图库、设置 → 工程首页；
 *  - 其它页面逐级返回上一页（无历史时按层级回父页面）；
 *  - 最外层首页：第一次提示“再按一次退出程序”，2 秒内第二次按返回 'exit' 由原生退出。
 */
function handleBack() {
  // 升级提示弹窗处于最上层：返回键等同点击「知道了」
  if (upgradeInfo.value) {
    upgradeInfo.value = null
    return 'handled'
  }
  // 中文确认弹窗：返回键等同点击「取消」
  if (confirmState.visible) {
    resolveConfirm(false)
    return 'handled'
  }
  if (showPermissionGuide.value) {
    showPermissionGuide.value = false
    return 'handled'
  }
  for (const fn of Array.from(backInterceptors)) {
    try {
      if (fn && fn() === true) return 'handled'
    } catch (e) { /* ignore */ }
  }
  const path = route.path
  if (path === '/gallery' || path === '/settings') {
    router.replace('/')
    return 'handled'
  }
  if (path === '/') {
    const now = Date.now()
    if (now - lastBackAt <= BACK_DOUBLE_MS) {
      lastBackAt = 0
      if (backToastTimer) clearTimeout(backToastTimer)
      backToast.value = ''
      return 'exit'
    }
    lastBackAt = now
    showBackToast('再按一次退出程序')
    return 'handled'
  }
  const prev = window.history.state && window.history.state.back
  if (typeof prev === 'string' && prev !== path && prev !== '') {
    try {
      const ret = router.back()
      if (ret && typeof ret.catch === 'function') ret.catch(() => fallbackParent(path))
      return 'handled'
    } catch (e) { /* fall through */ }
  }
  fallbackParent(path)
  return 'handled'
}

// 收到外部打开的文件（微信 / QQ 用本应用打开）时，关闭首次权限引导以免遮挡导入流程
watch(() => incomingState.seq, () => {
  showPermissionGuide.value = false
})

onMounted(async () => {
  window.__gcHandleBack = handleBack
  window.__gcRegisterBackInterceptor = registerBackInterceptor
  // 覆盖安装升级提示：独立检测，不阻塞其他启动流程
  try { upgradeInfo.value = await checkVersionUpgrade() } catch (e) { /* ignore */ }
  // 历史图纸补关联：一次性迁移，归属单项/单位工程的图纸关联到其下全部清单项
  try { await backfillUnitDrawingLinks() } catch (e) { /* ignore */ }
  // 先检查是否由外部文件打开（ACTION_VIEW / ACTION_SEND）启动：有则直接进入导入流程
  initIncomingFile(router)
  store.loadSettings()
  try { await router.isReady() } catch (e) { /* ignore */ }
  let handledIncoming = false
  try { handledIncoming = await checkIncomingFile(router) } catch (e) { /* ignore */ }
  if (handledIncoming) {
    showPermissionGuide.value = false
    return
  }
  if (isNative) {
    const asked = await hasAskedPermission()
    if (!asked) showPermissionGuide.value = true
  }
})

onUnmounted(() => {
  if (window.__gcHandleBack === handleBack) delete window.__gcHandleBack
  if (window.__gcRegisterBackInterceptor === registerBackInterceptor) delete window.__gcRegisterBackInterceptor
  if (backToastTimer) clearTimeout(backToastTimer)
})

async function grantPermissions() {
  if (requesting.value) return
  requesting.value = true
  try {
    await requestMediaPermissions()
  } finally {
    requesting.value = false
    showPermissionGuide.value = false
  }
}

function skipPermissions() {
  showPermissionGuide.value = false
}
</script>

<template>
  <div class="app-shell">
    <!-- 图纸查看页按图纸 id 重新挂载，避免从一张图纸直接切到另一张时复用旧实例 -->
    <!-- 页面转场：淡入淡出（符合华为 UX 2.1.5.1.1.2 / 2.1.5.2.2，时长 320ms ≥ 300ms，弹簧收敛曲线，无位移） -->
    <router-view v-slot="{ Component, route }">
      <Transition name="page-fade" mode="out-in">
        <component :is="Component" :key="route.name === 'cad' ? route.fullPath : route.name" />
      </Transition>
    </router-view>
    <div v-if="showPermissionGuide" class="perm-mask">
      <div class="perm-card">
        <div class="perm-icon">📷</div>
        <div class="perm-title">欢迎使用清单相机</div>
        <div class="perm-desc">为方便现场拍照留证，需要您授权以下权限：</div>
        <ul class="perm-list">
          <li>📷 相机权限 —— 用于打开应用内相机现场拍照</li>
          <li>🖼️ 照片/媒体权限 —— 用于保存、读取现场照片（Android 13+ 为照片和视频权限）</li>
          <li>📍 位置信息权限 —— 用于在照片水印中记录拍摄位置（可在水印设置中开启或关闭）</li>
        </ul>
        <div class="perm-note">这些权限仅在本机使用，不会上传任何数据。拒绝授权后可在“系统设置 → 应用 → 清单相机 → 权限”中重新开启。</div>
        <button class="perm-btn" :disabled="requesting" @click="grantPermissions">
          {{ requesting ? '正在申请…' : '允许并继续' }}
        </button>
        <button class="perm-skip" @click="skipPermissions">暂不授权</button>
      </div>
    </div>
    <nav v-if="showTabBar" class="tab-bar">
      <router-link to="/" class="tab-item" :class="{ active: route.path === '/' }">
        <span class="tab-icon">📁</span><span>工程</span>
      </router-link>
      <router-link to="/gallery" class="tab-item" :class="{ active: route.path === '/gallery' }">
        <span class="tab-icon">🖼️</span><span>图库</span>
      </router-link>
      <router-link to="/settings" class="tab-item" :class="{ active: route.path === '/settings' }">
        <span class="tab-icon">⚙️</span><span>设置</span>
      </router-link>
    </nav>
    <div v-if="backToast" class="back-toast">{{ backToast }}</div>
    <ConfirmDialog />
    <UpgradeDialog v-if="upgradeInfo" :info="upgradeInfo" @close="upgradeInfo = null" />
  </div>
</template>

<style scoped>
.tab-bar {
  position: fixed;
  bottom: 0; left: 0; right: 0;
  height: calc(60px + var(--safe-bottom));
  padding-bottom: var(--safe-bottom);
  background: rgba(255, 255, 255, 0.98);
  border-top: 1px solid #D9E5F6;
  box-shadow: 0 -4px 18px rgba(24, 70, 140, 0.08);
  display: flex;
  z-index: 100;
  padding-left: var(--safe-left);
  padding-right: var(--safe-right);
}
.tab-item {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  color: #8A9AB5;
  font-size: 11px;
  font-weight: 500;
  text-decoration: none;
  transition: color .15s;
}
.tab-item.active { color: var(--primary); font-weight: 700; }
.tab-item.active::before {
  content: '';
  position: absolute;
  top: 0;
  width: 30px;
  height: 3px;
  border-radius: 0 0 3px 3px;
  background: var(--primary-gradient);
}
.tab-icon { font-size: 21px; line-height: 1; }
.tab-item.active .tab-icon { transform: translateY(-1px); }
.perm-mask {
  position: fixed; inset: 0;
  background: rgba(12, 30, 60, 0.58);
  display: flex; align-items: center; justify-content: center;
  z-index: 999;
  padding: calc(24px + var(--safe-top)) calc(24px + var(--safe-right)) calc(24px + var(--safe-bottom)) calc(24px + var(--safe-left));
}
.perm-card {
  background: #fff;
  border-radius: 22px;
  padding: 26px 22px 20px;
  width: 100%;
  max-width: 346px;
  text-align: center;
  border: 1px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 22px 54px rgba(12, 38, 84, 0.32);
}
.perm-icon {
  width: 68px; height: 68px; margin: 0 auto 12px;
  border-radius: 22px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 34px;
  box-shadow: 0 8px 20px rgba(31, 91, 181, 0.3);
}
.perm-title { font-size: 19px; font-weight: 700; color: var(--text); margin-bottom: 8px; letter-spacing: .3px; }
.perm-desc { font-size: 13px; color: var(--text-secondary); margin-bottom: 14px; }
.perm-list { text-align: left; list-style: none; padding: 0; margin: 0 0 14px; }
.perm-list li {
  font-size: 13.5px;
  color: var(--text);
  padding: 9px 11px;
  background: #F4F9FF;
  border: 1px solid #E1ECFA;
  border-radius: 11px;
  margin-bottom: 8px;
  line-height: 1.5;
}
.perm-note { font-size: 11px; color: var(--text-light); margin-bottom: 18px; line-height: 1.6; }
.perm-btn {
  width: 100%;
  background: var(--primary-gradient);
  color: #fff;
  border-radius: 12px;
  padding: 14px;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: .5px;
  box-shadow: var(--shadow-blue);
}
.perm-btn:disabled { opacity: .6; }
.perm-skip { width: 100%; background: none; color: var(--text-light); padding: 12px; font-size: 13px; margin-top: 4px; }
.back-toast {
  position: fixed;
  left: 50%;
  bottom: calc(82px + var(--safe-bottom));
  transform: translateX(-50%);
  background: rgba(18, 42, 82, 0.9);
  color: #fff;
  font-size: 13px;
  padding: 9px 18px;
  border-radius: 999px;
  white-space: nowrap;
  box-shadow: 0 6px 18px rgba(14, 40, 86, 0.24);
  z-index: 3000;
  pointer-events: none;
}
</style>
