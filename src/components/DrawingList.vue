<script setup>
import { ref } from 'vue'
import { formatDrawingSize, formatDrawingTime, shareDrawingExternal, openDrawingExternal } from '@/utils/drawing'
import { deleteDrawing } from '@/utils/db'
import { askConfirm } from '@/utils/confirm'

const props = defineProps({
  drawings: { type: Array, default: () => [] },
  title: { type: String, default: '图纸' },
  scope: { type: Object, default: () => ({}) },
  // 判断图纸是否由当前层级原生拥有；返回 false 时删除按钮改为「取消引用」
  isOwned: { type: Function, default: null }
})
const emit = defineEmits(['notify', 'changed', 'remove'])
const busyId = ref('')

function isReference(d) {
  if (!props.isOwned) return false
  try { return !props.isOwned(d) } catch (e) { return false }
}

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

function tip(msg) { emit('notify', msg) }

/** 用系统已安装的 CAD 看图应用打开图纸（首次选择后将默认使用该应用） */
async function onOpen(d) {
  if (!d || !d.id) return
  if (busyId.value) return
  busyId.value = d.id
  try {
    await openDrawingExternal(d)
  } catch (e) {
    tip('打开图纸失败：' + ((e && e.message) || e))
  } finally {
    busyId.value = ''
  }
}

async function onShare(d) {
  if (busyId.value) return
  busyId.value = d.id
  try {
    const res = await shareDrawingExternal(d)
    if (res && res.shared) tip('已打开分享面板，可发送图纸到 QQ / 微信或保存到文件管理')
  } catch (e) {
    tip('分享图纸失败：' + ((e && e.message) || e))
  } finally {
    busyId.value = ''
  }
}

async function onDelete(d) {
  if (busyId.value) return
  // 从上级引用的图纸：仅取消本层级引用，不删除图纸文件与其它层级
  if (isReference(d)) {
    const ok = await askConfirm({
      title: '取消引用',
      message: `确定将图纸「${d.name || '图纸'}」从本层级移除？图纸本身和其它层级不受影响。`,
      confirmText: '取消引用',
      cancelText: '返回',
      danger: false
    })
    if (!ok) return
    busyId.value = d.id
    try {
      emit('remove', d)
      tip('已取消引用')
    } finally {
      busyId.value = ''
    }
    return
  }
  const ok = await askConfirm({
    title: '删除图纸',
    message: `确定删除图纸「${d.name || '图纸'}」？删除后所有层级都无法恢复。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  busyId.value = d.id
  try {
    await deleteDrawing(d.id)
    tip('图纸已删除')
    emit('changed', d.id)
  } catch (e) {
    tip('删除图纸失败：' + ((e && e.message) || e))
  } finally {
    busyId.value = ''
  }
}
</script>

<template>
  <div v-if="props.drawings.length" class="drawing-card">
    <div class="drawing-head">
      <span class="drawing-title">{{ props.title }}</span>
      <span class="drawing-count">{{ props.drawings.length }} 张</span>
    </div>
    <div v-for="d in props.drawings" :key="d.id" class="drawing-row">
      <!-- E2：有缩略图时显示 SVG 线框预览，否则 fallback 文字图标 -->
      <svg v-if="d.thumb" class="dwg-thumb" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" @click="onOpen(d)">
        <rect width="100" height="100" fill="#0d141c" />
        <line v-for="(seg, i) in thumbLines(d.thumb)" :key="i"
          :x1="seg.x1 * 100" :y1="seg.y1 * 100" :x2="seg.x2 * 100" :y2="seg.y2 * 100"
          :stroke="seg.color" stroke-width="0.6" stroke-linecap="round" />
      </svg>
      <div v-else class="dwg-badge" :class="d.ext === 'dxf' ? 'dxf' : 'dwg'" @click="onOpen(d)">{{ (d.ext || 'dwg').toUpperCase() }}</div>
      <div class="d-info" @click="onOpen(d)">
        <div class="d-name">{{ d.name || '未命名图纸' }}</div>
        <div class="d-meta">
          <span>{{ d.version || d.format || '图纸' }}</span>
          <span>·</span>
          <span>{{ formatDrawingSize(d.size) }}</span>
          <span>·</span>
          <span>{{ formatDrawingTime(d.importedAt) }} 导入</span>
        </div>
      </div>
      <div class="d-actions">
        <button type="button" class="d-btn" :disabled="busyId === d.id" @click="onOpen(d)">打开</button>
        <button type="button" class="d-btn" :disabled="busyId === d.id" @click="onShare(d)">分享</button>
        <button v-if="isReference(d)" type="button" class="d-btn unlink" :disabled="busyId === d.id" aria-label="取消引用" @click="onDelete(d)">取消引用</button>
        <button v-else type="button" class="d-btn danger" :disabled="busyId === d.id" aria-label="删除图纸" @click="onDelete(d)">✕</button>
      </div>
    </div>
    <div class="drawing-tip">点击图纸用 CAD 看图应用打开（首次选择后将默认使用该应用）；「分享」可发送到 QQ / 微信或另存。</div>
  </div>
</template>

<style scoped>
.drawing-card {
  margin: 10px 12px 6px;
  background: #fff;
  border: 1px solid #E1EBF9;
  border-radius: 15px;
  padding: 12px 12px 10px;
  box-shadow: var(--shadow-card);
}
.drawing-head { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; }
.drawing-title {
  display: flex;
  align-items: center;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  letter-spacing: .2px;
}
.drawing-title::before {
  content: '';
  display: inline-block;
  width: 4px;
  height: 13px;
  border-radius: 2px;
  background: var(--primary-gradient);
  margin-right: 6px;
}
.drawing-count {
  font-size: 10px;
  font-weight: 600;
  color: var(--primary);
  background: var(--primary-light);
  border-radius: 999px;
  padding: 1px 7px;
}
.drawing-row { display: flex; align-items: center; gap: 9px; padding: 9px 0; }
.drawing-row + .drawing-row { border-top: 1px solid #EDF3FB; }
.dwg-badge, .dwg-thumb {
  width: 42px;
  height: 42px;
  border-radius: 10px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: .2px;
  color: #fff;
  background: linear-gradient(135deg, #2E6FE8 0%, #1F5BB5 100%);
  box-shadow: 0 4px 10px rgba(31, 91, 181, 0.22);
  overflow: hidden;
}
.dwg-thumb {
  background: #0d141c;
  cursor: pointer;
}
.dwg-badge.dxf {
  background: linear-gradient(135deg, #16A36A 0%, #0E7F51 100%);
  box-shadow: 0 4px 10px rgba(22, 163, 106, 0.22);
}
.dwg-badge { cursor: pointer; }
.d-info { flex: 1; min-width: 0; }
.d-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.4;
  word-break: break-all;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.d-meta {
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--text-light);
  line-height: 1.45;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  word-break: break-all;
}
.d-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.d-btn {
  min-width: 36px;
  height: 28px;
  padding: 0 7px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--primary);
  background: #EEF5FF;
  border: 1px solid #D8E7FB;
  white-space: nowrap;
}
.d-btn:active { background: #DCEBFF; }
.d-btn.danger {
  min-width: 28px;
  padding: 0 6px;
  color: #C93A3F;
  background: #FFF3F3;
  border-color: #FFD9DB;
}
.d-btn.unlink {
  min-width: 56px;
  padding: 0 6px;
  color: #B4761B;
  background: #FFF8EA;
  border-color: #F5DFB6;
}
.d-btn:disabled { opacity: .45; }
.drawing-tip {
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px dashed #E6EEFA;
  font-size: 10.5px;
  color: var(--text-light);
  line-height: 1.6;
}
.d-progress {
  margin-top: 3px;
  font-size: 11px;
  color: #2E6FE8;
}
</style>
