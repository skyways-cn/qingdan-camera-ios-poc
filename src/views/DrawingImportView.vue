<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { getAllProjects } from '@/utils/db'
import { incomingState } from '@/utils/incoming'
import { inspectDrawingFile, importDrawingFile, formatDrawingSize } from '@/utils/drawing'
import { autoLinkDrawingToItems } from '@/utils/drawingLink'

const router = useRouter()
const loading = ref(true)
const errorMsg = ref('')
const file = ref(null)
const drawingInfo = ref(null)
const projects = ref([])
const projectId = ref('')
const singleId = ref('')
const unitId = ref('')   // 单位工程 id（非空时图纸归属该单位工程及其下所有清单项）
const importing = ref(false)
const toast = ref('')
let toastTimer = null
let offBack = null
let lastSeq = 0

const selectedProject = computed(() => projects.value.find(p => p.id === projectId.value) || null)

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2400)
}

function statsText(p) {
  let singles = (p.singles || []).length
  let units = 0
  for (const sp of p.singles || []) units += (sp.units || []).length
  return `${singles} 个单项工程 · ${units} 个单位工程`
}

function selectProject(p) {
  projectId.value = p.id
  singleId.value = ''
  unitId.value = ''
}

/** 选择归属范围：工程级 / 单项工程 / 单位工程（选单位工程时同时记住父单项） */
function selectScope(sid, uid) {
  singleId.value = sid || ''
  unitId.value = uid || ''
}

function goHome() {
  router.replace('/')
}

/** 读取外部传入的图纸文件并校验，随后加载工程列表供选择归属 */
async function loadFromState() {
  const seq = incomingState.seq
  const f = incomingState.file
  if (seq && seq === lastSeq && file.value) return
  lastSeq = seq
  incomingState.file = null
  loading.value = true
  errorMsg.value = ''
  drawingInfo.value = null
  file.value = null
  try {
    if (!f) throw new Error('未收到待导入的图纸文件，请从微信 / QQ 重新选择「用清单相机打开」')
    file.value = f
    drawingInfo.value = await inspectDrawingFile(f)
    projects.value = await getAllProjects()
    if (projects.value.length) projectId.value = projects.value[0].id
  } catch (e) {
    errorMsg.value = (e && e.message) || String(e)
  } finally {
    loading.value = false
  }
}

async function confirmImport() {
  if (importing.value || !file.value || !drawingInfo.value) return
  if (!projectId.value) { showToast('请选择图纸所属工程'); return }
  importing.value = true
  try {
    const pid = projectId.value
    const sid = singleId.value
    const uid = unitId.value
    const meta = await importDrawingFile(file.value, { projectId: pid, singleId: sid, unitId: uid })
    // 仅单位工程图纸自动关联到本单位工程下所有清单项；单项/工程级图纸只归入图纸列表
    let linked = 0
    if (uid) {
      try { linked = await autoLinkDrawingToItems(meta) } catch (e) { /* 关联失败不影响导入成功 */ }
    }
    // 按导入时的归属层级返回对应页面：单位工程 → 单位工程页，单项 → 单项页，工程 → 工程页
    if (uid) router.replace({ path: `/project/${pid}/single/${sid}/unit/${uid}`, query: { drawing: '1', linked: linked || undefined } })
    else if (sid) router.replace({ path: `/project/${pid}/single/${sid}`, query: { drawing: '1', linked: linked || undefined } })
    else router.replace({ path: `/project/${pid}`, query: { drawing: '1', linked: linked || undefined } })
  } catch (e) {
    showToast('导入图纸失败：' + ((e && e.message) || e))
  } finally {
    importing.value = false
  }
}

watch(() => incomingState.seq, () => {
  if (incomingState.seq && incomingState.seq !== lastSeq) loadFromState()
})

onMounted(() => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (importing.value) return true
      return false
    })
  }
  loadFromState()
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn" @click="goHome">‹</span>
      <span class="title">导入图纸</span>
      <span class="nav-btn"></span>
    </header>

    <div class="content">
      <div v-if="loading" class="status-card">正在读取图纸文件，请稍候…</div>

      <div v-else-if="errorMsg" class="status-card error">
        <div class="err-title">无法导入图纸</div>
        <div class="err-text">{{ errorMsg }}</div>
        <button class="btn btn-primary btn-block" style="margin-top: 14px;" @click="goHome">返回首页</button>
      </div>

      <template v-else>
        <div class="file-card">
          <div class="dwg-badge" :class="{ dxf: drawingInfo.ext === 'dxf' }">{{ (drawingInfo.ext || 'dwg').toUpperCase() }}</div>
          <div class="file-info">
            <div class="file-name">{{ drawingInfo.name }}</div>
            <div class="file-tags">
              <span class="tag-blue">{{ drawingInfo.versionLabel || drawingInfo.formatLabel || '图纸' }}</span>
              <span class="tag-gray">{{ formatDrawingSize(drawingInfo.size) }}</span>
            </div>
          </div>
        </div>

        <div class="section-card">
          <div class="section-label">选择图纸所属工程</div>
          <div v-if="!projects.length" class="empty-box">
            <div class="empty-icon">📂</div>
            <div class="empty-text">还没有工程，请先导入工程清单，再通过「导入图纸」归档图纸</div>
            <button class="btn btn-primary btn-block" @click="router.push('/import')">去导入工程清单</button>
          </div>
          <div v-else class="pick-list">
            <button
              v-for="p in projects"
              :key="p.id"
              type="button"
              class="pick-card"
              :class="{ active: projectId === p.id }"
              @click="selectProject(p)"
            >
              <span class="radio"><i></i></span>
              <span class="pick-main">
                <b>{{ p.name || '未命名工程' }}</b>
                <em>{{ statsText(p) }}</em>
              </span>
              <span class="pick-check">✓</span>
            </button>
          </div>
        </div>

        <div v-if="selectedProject" class="section-card">
          <div class="section-label">图纸归属范围</div>
          <div class="pick-list">
            <button type="button" class="pick-card" :class="{ active: singleId === '' && unitId === '' }" @click="selectScope('', '')">
              <span class="radio"><i></i></span>
              <span class="pick-main">
                <b>整个工程（工程图纸）</b>
                <em>在工程页「本工程图纸」中查看，整个工程共用</em>
              </span>
              <span class="pick-check">✓</span>
            </button>

            <template v-for="sp in selectedProject.singles || []" :key="sp.id">
              <button
                type="button"
                class="pick-card"
                :class="{ active: singleId === sp.id && unitId === '' }"
                @click="selectScope(sp.id, '')"
              >
                <span class="radio"><i></i></span>
                <span class="pick-main">
                  <b>{{ sp.name || '单项工程' }}</b>
                  <em>归入本单项工程图纸列表，不自动关联清单项</em>
                </span>
                <span class="pick-check">✓</span>
              </button>
              <div v-if="(sp.units || []).length" class="unit-list">
                <button
                  v-for="u in sp.units || []"
                  :key="u.id"
                  type="button"
                  class="pick-card unit-card"
                  :class="{ active: unitId === u.id }"
                  @click="selectScope(sp.id, u.id)"
                >
                  <span class="radio"><i></i></span>
                  <span class="pick-main">
                    <b>{{ u.name || '单位工程' }}</b>
                    <em>自动关联到本单位工程下全部清单项</em>
                  </span>
                  <span class="pick-check">✓</span>
                </button>
              </div>
            </template>
          </div>
        </div>

        <template v-if="projects.length">
          <button type="button" class="btn btn-primary btn-block submit-btn" :disabled="!projectId || importing" @click="confirmImport">
            {{ importing ? '正在导入图纸…' : '确认导入图纸' }}
          </button>
          <p class="foot-tip">仅单位工程图纸会自动关联到本单位工程下全部清单项；单项工程 / 工程级图纸归入图纸列表，按需在清单项内手动关联。打开图纸需手机已安装 CAD 看图应用。</p>
        </template>
      </template>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.content { padding: 14px 14px calc(26px + var(--safe-bottom)); }
.status-card {
  background: #fff;
  border-radius: 14px;
  padding: 18px 16px;
  font-size: 13.5px;
  color: var(--text-secondary);
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
  line-height: 1.65;
}
.status-card.error { color: var(--danger); background: #FFF6F6; border-color: #FFD6D8; }
.err-title { font-size: 15px; font-weight: 700; margin-bottom: 6px; }
.err-text { font-size: 13px; line-height: 1.65; word-break: break-all; }

.file-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  background:
    radial-gradient(120% 120% at 100% 0%, rgba(255, 166, 74, 0.12) 0%, rgba(255, 166, 74, 0) 55%),
    linear-gradient(150deg, #FFFFFF 0%, #EEF5FF 100%);
  border: 1px solid #DCE9FB;
  border-radius: 16px;
  box-shadow: var(--shadow-card);
  margin-bottom: 12px;
}
.dwg-badge {
  width: 50px;
  height: 50px;
  border-radius: 14px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: .3px;
  background: linear-gradient(135deg, #2E6FE8 0%, #1F5BB5 100%);
  box-shadow: 0 6px 14px rgba(31, 91, 181, 0.28);
}
.dwg-badge.dxf {
  background: linear-gradient(135deg, #16A36A 0%, #0E7F51 100%);
  box-shadow: 0 6px 14px rgba(22, 163, 106, 0.26);
}
.file-info { flex: 1; min-width: 0; }
.file-name { font-size: 14.5px; font-weight: 700; color: var(--text); line-height: 1.45; word-break: break-all; }
.file-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.tag-blue {
  font-size: 10.5px; font-weight: 600; color: var(--primary);
  background: var(--primary-light); border: 1px solid #D2E3FC;
  border-radius: 999px; padding: 2px 8px; line-height: 1.5;
}
.tag-gray {
  font-size: 10.5px; font-weight: 600; color: var(--text-secondary);
  background: #F2F6FC; border: 1px solid #E0E9F6;
  border-radius: 999px; padding: 2px 8px; line-height: 1.5;
}

.section-card {
  background: #fff;
  border: 1px solid #E1EBF9;
  border-radius: 15px;
  padding: 12px;
  margin-bottom: 12px;
  box-shadow: var(--shadow-card);
}
.section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  margin-bottom: 10px;
}
.section-label::before {
  content: '';
  width: 4px; height: 13px; border-radius: 2px;
  background: var(--primary-gradient);
}
.pick-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 252px;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding-right: 2px;
}
.pick-card {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  width: 100%;
  text-align: left;
  padding: 10px 10px;
  border-radius: 12px;
  background: #F8FBFF;
  border: 1.5px solid #E1ECFA;
  flex-shrink: 0;
  transition: border-color .15s, background .15s;
}
.pick-card.active { border-color: var(--primary-bright); background: #EEF5FF; }
.radio {
  width: 17px; height: 17px; margin-top: 1px;
  border-radius: 50%; border: 1.5px solid #C3D4EC;
  background: #fff; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.pick-card.active .radio { border-color: var(--primary-bright); }
.radio i { width: 9px; height: 9px; border-radius: 50%; background: transparent; }
.pick-card.active .radio i { background: var(--primary-bright); }
.pick-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pick-main b { font-size: 13.5px; font-weight: 600; color: var(--text); line-height: 1.45; word-break: break-all; }
.pick-card.active .pick-main b { color: var(--primary); }
.pick-main em { font-style: normal; font-size: 11px; color: var(--text-light); line-height: 1.5; word-break: break-all; }
.pick-check { width: 16px; text-align: center; font-size: 13px; font-weight: 700; color: transparent; flex-shrink: 0; margin-top: 1px; }
.pick-card.active .pick-check { color: var(--primary-bright); }

/* 单位工程子列表：相对单项工程缩进，左侧引导线 */
.unit-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: -2px 0 2px 14px;
  padding-left: 12px;
  border-left: 2px solid #D8E6FA;
}
.unit-card { background: #F4F8FE; }
.unit-card .pick-main b { font-size: 12.8px; }
.unit-card .pick-main em { font-size: 10.5px; }

.empty-box { text-align: center; padding: 10px 4px 4px; }
.empty-icon { font-size: 34px; margin-bottom: 6px; }
.empty-text { font-size: 13px; color: var(--text-secondary); line-height: 1.65; margin-bottom: 12px; }

.submit-btn { margin-top: 4px; padding: 14px; font-size: 15px; border-radius: 13px; }
.submit-btn:disabled { opacity: .55; }
.foot-tip { margin: 10px 4px 0; font-size: 11px; color: var(--text-light); line-height: 1.65; text-align: center; }
</style>
