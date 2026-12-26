<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { getDrawingsByProjectAll, getSingleDrawings, getUnitDrawings } from '@/utils/db'
import { unlinkDrawingFromAllItems } from '@/utils/drawingLink'
import {
  getReferenceCandidates, referenceDrawingToScope, unreferenceDrawingFromScope,
  isOwnedAtScope, candidateSourceLabel
} from '@/utils/drawingScope'
import DrawingList from '@/components/DrawingList.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectStore()
const drawings = ref([])
const toast = ref('')
const pageTitle = ref('图纸')
const loaded = ref(false)
let offBack = null
let toastTimer = null

const projectId = computed(() => route.params.id)
const singleId = computed(() => route.params.singleId || '')
const unitId = computed(() => route.params.unitId || '')
const isUnit = computed(() => !!unitId.value)
const isSingle = computed(() => !!singleId.value)
const canReference = computed(() => isUnit.value || isSingle.value)
const scope = computed(() => ({
  projectId: projectId.value,
  singleId: singleId.value,
  unitId: unitId.value
}))

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2400)
}

async function reloadDrawings() {
  try {
    // 范围优先级：单位工程 > 单项工程 > 整个工程
    if (isUnit.value) drawings.value = await getUnitDrawings(unitId.value)
    else if (isSingle.value) drawings.value = await getSingleDrawings(singleId.value)
    else drawings.value = await getDrawingsByProjectAll(projectId.value)
  } catch (e) { /* ignore */ }
}

/** 图纸被全局删除后，清理所有清单项里对该图纸的失效引用 */
async function onDrawingChanged(deletedId) {
  if (deletedId && projectId.value) {
    try { await unlinkDrawingFromAllItems(projectId.value, deletedId) } catch (e) { /* ignore */ }
  }
  await reloadDrawings()
}

// ==================== 引用上级图纸 ====================
const refModal = ref(false)
const refGroups = ref([])
const refSelected = ref([])
const refBusy = ref(false)

async function openReference() {
  if (!canReference.value || refBusy.value) return
  refBusy.value = true
  try {
    refGroups.value = await getReferenceCandidates(scope.value)
    refSelected.value = []
    const total = refGroups.value.reduce((n, g) => n + g.list.length, 0)
    if (!total) { showToast('当前没有可引用的上级图纸'); return }
    refModal.value = true
  } catch (e) {
    showToast('加载可引用图纸失败：' + ((e && e.message) || e))
  } finally {
    refBusy.value = false
  }
}

function toggleRef(id) {
  const i = refSelected.value.indexOf(id)
  if (i >= 0) refSelected.value.splice(i, 1)
  else refSelected.value.push(id)
}

async function confirmReference() {
  if (refBusy.value || !refSelected.value.length) return
  refBusy.value = true
  const s = scope.value
  let added = 0
  let linked = 0
  try {
    for (const id of refSelected.value) {
      const res = await referenceDrawingToScope(id, s)
      if (res.ok && !res.already) added++
      linked += res.linked || 0
    }
    refModal.value = false
    await reloadDrawings()
    showToast(added
      ? `已引用 ${added} 张图纸${linked ? `，并关联 ${linked} 个清单项` : ''}`
      : '所选图纸已在本层级列表中')
  } catch (e) {
    showToast('引用图纸失败：' + ((e && e.message) || e))
  } finally {
    refBusy.value = false
  }
}

/**
 * 图纸行删除：原生拥有的图纸走全局删除（DrawingList 内部处理）；
 * 引用进来的图纸只取消当前层级引用，不删除图纸文件与其它层级。
 */
async function onDrawingRemove(d) {
  if (!d || !d.id) return
  try {
    // 同单项工程下的单位工程列表：判断是否还有其它单位工程引用该图纸
    let siblingUnitIds = []
    if (isUnit.value) {
      const sp = (store.current?.singles || []).find(s => s.id === singleId.value)
      siblingUnitIds = (sp?.units || []).map(u => u.id)
    }
    const res = await unreferenceDrawingFromScope(d.id, scope.value, { siblingUnitIds })
    showToast(res ? '已取消本层级对该图纸的引用' : '取消引用失败')
  } catch (e) {
    showToast('取消引用失败：' + ((e && e.message) || e))
  }
  await reloadDrawings()
}

function goBack() {
  const id = projectId.value
  const sid = singleId.value
  const prev = window.history.state && window.history.state.back
  // 优先返回来源页；否则兜底回列表父页
  if (typeof prev === 'string' && prev && prev.indexOf('/drawing') === -1) {
    router.back()
    return
  }
  if (isUnit.value) router.replace({ name: 'unit', params: { id, singleId: sid, unitId: unitId.value } })
  else if (sid) router.replace({ name: 'single', params: { id, singleId: sid } })
  else router.replace({ name: 'project', params: { id } })
}

onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (refModal.value) { refModal.value = false; return true }
      goBack()
      return true
    })
  }
  try { await store.loadProject(projectId.value) } catch (e) { /* ignore */ }
  const p = store.current
  if (isUnit.value) {
    const sp = (p?.singles || []).find(s => s.id === singleId.value)
    const u = (sp?.units || []).find(x => x.id === unitId.value)
    pageTitle.value = (u?.name ? u.name + ' · 图纸' : '本单位工程图纸')
  } else if (isSingle.value) {
    const sp = (p?.singles || []).find(s => s.id === singleId.value)
    pageTitle.value = (sp?.name ? sp.name + ' · 图纸' : '本单项工程图纸')
  } else {
    pageTitle.value = '本工程图纸'
  }
  await reloadDrawings()
  loaded.value = true
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn" @click="goBack">‹</span>
      <span class="title">{{ pageTitle }}</span>
      <button v-if="canReference" type="button" class="ref-btn" :disabled="refBusy" @click="openReference">引用上级图纸</button>
      <span v-else class="nav-menu-placeholder" aria-hidden="true"></span>
    </header>

    <div v-if="loaded" class="browse-body">
      <div class="browse-tip">
        {{ isUnit ? '此处显示本单位工程的图纸（含从单项工程 / 工程引用的图纸）。' : isSingle ? '此处显示本单项工程的图纸（含其下单位工程图纸及从工程引用的图纸）。' : '此处显示本工程下的全部图纸（工程级、各单项工程、各单位工程）。' }}
        点击图纸用 CAD 看图应用打开；分享可发送到 QQ / 微信或另存。
      </div>
      <DrawingList
        :drawings="drawings"
        :title="pageTitle"
        :scope="scope"
        :is-owned="d => isOwnedAtScope(d, scope)"
        @notify="showToast"
        @changed="onDrawingChanged"
        @remove="onDrawingRemove"
      />
      <div v-if="!drawings.length" class="empty-board">
        <div class="icon">📐</div>
        <div>暂无图纸，可在菜单中导入，或点右上角「引用上级图纸」直接引用已导入的图纸</div>
      </div>
    </div>
    <div v-else class="browse-tip">正在加载图纸…</div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <!-- 引用上级图纸弹窗 -->
    <div v-if="refModal" class="modal-mask" @click.self="refModal = false">
      <div class="modal ref-modal">
        <div class="modal-title">引用上级图纸</div>
        <div class="ref-hint">选择已导入的高层级图纸，直接加入本层级图纸列表，无需重复选择文件。引用到单位工程的图纸会自动关联本单位工程下全部清单项。</div>
        <div class="ref-body">
          <template v-for="g in refGroups" :key="g.key">
            <div v-if="g.list.length" class="ref-group">
              <div class="ref-group-title">{{ g.label }}（{{ g.list.length }}）</div>
              <button
                v-for="d in g.list"
                :key="d.id"
                type="button"
                class="ref-row"
                :class="{ active: refSelected.includes(d.id) }"
                @click="toggleRef(d.id)"
              >
                <span class="ref-check"><i></i></span>
                <span class="ref-main">
                  <b>{{ d.name || '未命名图纸' }}</b>
                  <em>{{ candidateSourceLabel(d) }} · {{ d.version || d.format || '图纸' }}</em>
                </span>
              </button>
            </div>
          </template>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" :disabled="refBusy" @click="refModal = false">取消</button>
          <button class="btn btn-primary" :disabled="refBusy || !refSelected.length" @click="confirmReference">
            {{ refBusy ? '正在引用…' : `引用选中（${refSelected.length}）` }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.browse-body { padding-top: 2px; }
.browse-tip {
  margin: 10px 12px 2px;
  padding: 9px 11px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-light);
  background: var(--primary-light, #EEF5FF);
  border-radius: 10px;
}
.nav-menu-placeholder { width: 64px; height: 32px; flex-shrink: 0; }
.ref-btn {
  flex-shrink: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--primary);
  background: #EEF5FF;
  border: 1px solid #D8E7FB;
  white-space: nowrap;
}
.ref-btn:active { background: #DCEBFF; }
.ref-btn:disabled { opacity: .5; }

/* 引用弹窗 */
.ref-modal { width: min(520px, 92vw); }
.ref-hint {
  font-size: 11.5px; color: var(--text-secondary); line-height: 1.65;
  background: #F4F9FF; border: 1px solid #E3EEFB; border-radius: 10px;
  padding: 9px 11px; margin-bottom: 10px;
}
.ref-body { max-height: 52vh; overflow-y: auto; -webkit-overflow-scrolling: touch; }
.ref-group + .ref-group { margin-top: 12px; }
.ref-group-title {
  font-size: 12px; font-weight: 700; color: var(--text-secondary);
  margin: 4px 2px 7px; display: flex; align-items: center; gap: 6px;
}
.ref-group-title::before {
  content: ''; width: 3px; height: 12px; border-radius: 2px; background: var(--primary-gradient);
}
.ref-row {
  display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
  padding: 9px 10px; margin-bottom: 6px; border-radius: 11px;
  background: #F8FBFF; border: 1.5px solid #E1ECFA;
}
.ref-row.active { border-color: var(--primary-bright); background: #EEF5FF; }
.ref-check {
  width: 17px; height: 17px; flex-shrink: 0; border-radius: 5px;
  border: 1.5px solid #C3D4EC; background: #fff;
  display: flex; align-items: center; justify-content: center;
}
.ref-row.active .ref-check { border-color: var(--primary-bright); background: var(--primary-bright); }
.ref-check i { width: 8px; height: 5px; border-left: 2px solid #fff; border-bottom: 2px solid #fff; transform: rotate(-45deg) translateY(-1px); opacity: 0; }
.ref-row.active .ref-check i { opacity: 1; }
.ref-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ref-main b { font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.4; word-break: break-all; }
.ref-main em { font-style: normal; font-size: 10.5px; color: var(--text-light); line-height: 1.45; }
</style>
