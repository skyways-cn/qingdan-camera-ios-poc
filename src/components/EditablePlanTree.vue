<script setup>
/**
 * 可编辑清单预览树（导入确认前使用）
 * - 默认（pendingOnly=false）：展示 单项/单位/分部/清单项 完整层级树；
 * - pendingOnly=true（PDF 识别后的默认展示）：只展示「待核对」项（confidence==='low'），
 *   其余识别正常的项不再列出，只保留汇总数量。
 * 支持：单项/单位/分部/清单项改名、清单项改分部归属、删除清单项。
 * 直接修改传入的 plan 对象（Vue 响应式引用），并通过 emit('change') 通知父级刷新统计。
 */
import { ref, computed } from 'vue'

const props = defineProps({
  plan: { type: Object, required: true },
  // 仅展示待核对项（低置信度），其余不显示
  pendingOnly: { type: Boolean, default: false }
})
const emit = defineEmits(['change'])

const collapsed = ref({})          // key -> bool
const editing = ref(null)          // { node, field, draft } 改名的对象
const moving = ref(null)           // { item, unit, fromSec } 移动分部的项
const confirmDel = ref(null)       // { item, sec } 待删除确认

const nodeKey = (prefix, i, j, k) => `${prefix}-${i}-${j}-${k == null ? '' : k}`
function toggle(key) { collapsed.value[key] = !collapsed.value[key] }
function isOpen(key) { return !collapsed.value[key] }

function isLow(it) { return it && it.confidence === 'low' }
function itemCountUnit(u) { return (u.sections || []).reduce((n, s) => n + (s.items || []).length, 0) }
function itemCountSingle(sp) { return (sp.units || []).reduce((n, u) => n + itemCountUnit(u), 0) }
function totalItems() { return (props.plan.singleProjects || []).reduce((n, sp) => n + itemCountSingle(sp), 0) }

const lowCount = computed(() => {
  let n = 0
  for (const sp of (props.plan.singleProjects || [])) for (const u of (sp.units || [])) for (const s of (u.sections || [])) for (const it of (s.items || [])) {
    if (isLow(it)) n++
  }
  return n
})

/**
 * 归一化展示树：模板只渲染这一份数据。
 * 每层都带 *Count 字段，pendingOnly 时按待核对项计数，否则按全部项计数。
 */
const viewSingles = computed(() => {
  const sps = props.plan.singleProjects || []
  const out = []
  for (const sp of sps) {
    const units = []
    for (const u of (sp.units || [])) {
      const sections = []
      let curMeasure = null
      for (const sec of (u.sections || [])) {
        const items = props.pendingOnly ? (sec.items || []).filter(isLow) : (sec.items || [])
        // 措施项目：父分部（isMeasure）+ 子分部（subOfMeasure）在预览树中嵌套展示
        if (sec.isMeasure) {
          const node = { sec, items, count: items.length, children: [], _measure: true }
          curMeasure = node
          sections.push(node)
          continue
        }
        if (sec.subOfMeasure) {
          if (!items.length) continue
          const node = { sec, items, count: items.length, children: [] }
          if (curMeasure) {
            curMeasure.children.push(node)
            curMeasure.count += node.count
          } else {
            sections.push(node)
          }
          continue
        }
        curMeasure = null
        if (!items.length) continue
        sections.push({ sec, items, count: items.length, children: [] })
      }
      // 措施项目父分部：自身无待展示项且无子分部时隐藏
      const visible = sections.filter(n => !n._measure || n.count > 0)
      if (!visible.length) continue
      units.push({ u, sections: visible, count: visible.reduce((n, s) => n + s.count, 0) })
    }
    if (!units.length) continue
    out.push({ sp, units, count: units.reduce((n, u) => n + u.count, 0) })
  }
  return out
})

const toolbarSummary = computed(() => {
  const total = totalItems()
  if (props.pendingOnly) return `共识别 ${total} 项 · 仅显示待核对 ${lowCount.value} 项`
  return `共 ${total} 项 · ${(props.plan.singleProjects || []).length} 单项`
})

function startEdit(node, field) {
  editing.value = { node, field, draft: String(node[field] || '') }
}
function commitEdit() {
  if (!editing.value) return
  const { node, field, draft } = editing.value
  const v = String(draft || '').trim()
  if (v) node[field] = v
  editing.value = null
  emit('change')
}
function cancelEdit() { editing.value = null }

function allSections(unit) { return unit.sections || [] }
function openMove(item, unit, sec) { moving.value = { item, unit, fromSec: sec } }
function moveTo(targetName) {
  const m = moving.value
  if (!m) return
  const idx = m.fromSec.items.indexOf(m.item)
  if (idx >= 0) m.fromSec.items.splice(idx, 1)
  let target = m.unit.sections.find(s => s.name === targetName)
  if (!target) {
    target = { name: targetName, code: '', items: [] }
    m.unit.sections.push(target)
  }
  target.items.push(m.item)
  moving.value = null
  emit('change')
}
function askDelete(item, sec) { confirmDel.value = { item, sec } }
function doDelete() {
  const d = confirmDel.value
  if (!d) return
  const idx = d.sec.items.indexOf(d.item)
  if (idx >= 0) d.sec.items.splice(idx, 1)
  confirmDel.value = null
  emit('change')
}
</script>

<template>
  <div class="plan-tree">
    <div class="pt-toolbar">
      <span class="pt-summary">{{ toolbarSummary }}</span>
      <span v-if="pendingOnly && lowCount" class="pt-low-tip">{{ lowCount }} 项待核对</span>
    </div>

    <!-- 待核对模式且无低置信度项：识别结果正常，直接确认导入即可 -->
    <div v-if="pendingOnly && !viewSingles.length" class="pt-allok">
      ✓ 未发现待核对项，其余 {{ totalItems() }} 项识别正常，可直接确认导入。
    </div>

    <div v-for="(snode, si) in viewSingles" :key="'s' + si" class="pt-single">
      <div class="pt-row pt-l1">
        <span class="pt-arrow" @click="toggle(nodeKey('s', si, -1))">{{ isOpen(nodeKey('s', si, -1)) ? '▾' : '▸' }}</span>
        <template v-if="editing && editing.node === snode.sp">
          <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
        </template>
        <template v-else>
          <span class="pt-name" @click="startEdit(snode.sp, 'name')">{{ snode.sp.name || '单项工程' }}</span>
          <span class="pt-edit" @click="startEdit(snode.sp, 'name')">✎</span>
        </template>
        <span class="pt-count">{{ snode.count }} 项</span>
      </div>

      <div v-if="isOpen(nodeKey('s', si, -1))" class="pt-children">
        <div v-for="(unode, ui) in snode.units" :key="'u' + ui" class="pt-unit">
          <div class="pt-row pt-l2">
            <span class="pt-arrow" @click="toggle(nodeKey('u', si, ui, -1))">{{ isOpen(nodeKey('u', si, ui, -1)) ? '▾' : '▸' }}</span>
            <template v-if="editing && editing.node === unode.u">
              <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
            </template>
            <template v-else>
              <span class="pt-name" @click="startEdit(unode.u, 'name')">{{ unode.u.name || '单位工程' }}</span>
              <span class="pt-edit" @click="startEdit(unode.u, 'name')">✎</span>
            </template>
            <span class="pt-count">{{ unode.count }} 项</span>
          </div>

          <div v-if="isOpen(nodeKey('u', si, ui, -1))" class="pt-children">
            <div v-for="(cnode, ci) in unode.sections" :key="'c' + ci" class="pt-sec">
              <div class="pt-row pt-l3">
                <span class="pt-arrow" @click="toggle(nodeKey('c', si, ui, ci))">{{ isOpen(nodeKey('c', si, ui, ci)) ? '▾' : '▸' }}</span>
                <template v-if="editing && editing.node === cnode.sec">
                  <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
                </template>
                <template v-else>
                  <span class="pt-name" @click="startEdit(cnode.sec, 'name')">{{ cnode.sec.name || '分部分项工程' }}</span>
                  <span class="pt-edit" @click="startEdit(cnode.sec, 'name')">✎</span>
                </template>
                <span class="pt-count">{{ cnode.count }} 项</span>
              </div>

              <div v-if="isOpen(nodeKey('c', si, ui, ci))" class="pt-items">
                <div v-for="(it, ii) in cnode.items" :key="'i' + ii"
                     class="pt-item" :class="{ 'pt-item-low': isLow(it) }">
                  <div class="pt-item-main">
                    <span class="pt-code">{{ it.code }}</span>
                    <template v-if="editing && editing.node === it">
                      <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
                    </template>
                    <template v-else>
                      <span class="pt-item-name" @click="startEdit(it, 'name')">{{ it.name || '（未命名，点此填写）' }}</span>
                    </template>
                    <span class="pt-unit">{{ it.unit }}</span>
                  </div>
                  <div class="pt-item-ops">
                    <span v-if="isLow(it)" class="pt-badge">待核对</span>
                    <span class="pt-op" @click="startEdit(it, 'name')">✎</span>
                    <span class="pt-op" @click="openMove(it, unode.u, cnode.sec)">⇄</span>
                    <span class="pt-op pt-op-danger" @click="askDelete(it, cnode.sec)">✕</span>
                  </div>
                  <!-- 移动分部 -->
                  <div v-if="moving && moving.item === it" class="pt-move">
                    <span>移到分部：</span>
                    <select class="pt-select" @change="moveTo($event.target.value)">
                      <option value="" disabled>选择分部</option>
                      <option v-for="s2 in allSections(unode.u)" :key="s2.name" :value="s2.name">{{ s2.name }}</option>
                      <option value="__new__">＋ 新建分部</option>
                    </select>
                    <span class="pt-cancel" @click="moving = null">取消</span>
                  </div>
                  <!-- 删除确认 -->
                  <div v-if="confirmDel && confirmDel.item === it" class="pt-del">
                    <span>删除清单项「{{ it.name }}」？</span>
                    <button class="pt-btn-danger" @click="doDelete">删除</button>
                    <span class="pt-cancel" @click="confirmDel = null">取消</span>
                  </div>
                </div>
              </div>

              <!-- 措施项目子分部：嵌套在「措施项目」父分部下，各自可折叠 -->
              <div v-if="cnode.children && cnode.children.length" class="pt-subs">
                <div v-for="(subnode, sci) in cnode.children" :key="'sc' + sci" class="pt-sec pt-sub">
                  <div class="pt-row pt-l4">
                    <span class="pt-arrow" @click="toggle(nodeKey('c', si, ui, ci + '_' + sci))">{{ isOpen(nodeKey('c', si, ui, ci + '_' + sci)) ? '▾' : '▸' }}</span>
                    <template v-if="editing && editing.node === subnode.sec">
                      <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
                    </template>
                    <template v-else>
                      <span class="pt-name" @click="startEdit(subnode.sec, 'name')">{{ subnode.sec.name || '措施子分部' }}</span>
                      <span class="pt-edit" @click="startEdit(subnode.sec, 'name')">✎</span>
                    </template>
                    <span class="pt-count">{{ subnode.count }} 项</span>
                  </div>
                  <div v-if="isOpen(nodeKey('c', si, ui, ci + '_' + sci))" class="pt-items">
                    <div v-for="(it, ii) in subnode.items" :key="'si' + ii"
                         class="pt-item" :class="{ 'pt-item-low': isLow(it) }">
                      <div class="pt-item-main">
                        <span class="pt-code">{{ it.code }}</span>
                        <template v-if="editing && editing.node === it">
                          <input v-model="editing.draft" class="pt-input" autofocus @blur="commitEdit" @keydown.enter="commitEdit" @keydown.esc="cancelEdit" />
                        </template>
                        <template v-else>
                          <span class="pt-item-name" @click="startEdit(it, 'name')">{{ it.name || '（未命名，点此填写）' }}</span>
                        </template>
                        <span class="pt-unit">{{ it.unit }}</span>
                      </div>
                      <div class="pt-item-ops">
                        <span v-if="isLow(it)" class="pt-badge">待核对</span>
                        <span class="pt-op" @click="startEdit(it, 'name')">✎</span>
                        <span class="pt-op" @click="openMove(it, unode.u, subnode.sec)">⇄</span>
                        <span class="pt-op pt-op-danger" @click="askDelete(it, subnode.sec)">✕</span>
                      </div>
                      <div v-if="moving && moving.item === it" class="pt-move">
                        <span>移到分部：</span>
                        <select class="pt-select" @change="moveTo($event.target.value)">
                          <option value="" disabled>选择分部</option>
                          <option v-for="s2 in allSections(unode.u)" :key="s2.name" :value="s2.name">{{ s2.name }}</option>
                          <option value="__new__">＋ 新建分部</option>
                        </select>
                        <span class="pt-cancel" @click="moving = null">取消</span>
                      </div>
                      <div v-if="confirmDel && confirmDel.item === it" class="pt-del">
                        <span>删除清单项「{{ it.name }}」？</span>
                        <button class="pt-btn-danger" @click="doDelete">删除</button>
                        <span class="pt-cancel" @click="confirmDel = null">取消</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plan-tree { font-size: 13px; color: var(--text); }
.pt-toolbar { display: flex; justify-content: space-between; align-items: center; padding: 6px 0 10px; gap: 8px; }
.pt-summary { color: var(--text-secondary); font-size: 12px; }
.pt-low-tip { color: #C93A3F; background: #FFF0F0; border: 1px solid #FFD9DB; border-radius: 999px; padding: 2px 10px; font-size: 12px; flex-shrink: 0; }
.pt-allok {
  font-size: 12.5px; color: #1F7A46; background: #F0FBF4;
  border: 1px solid #B9EBD0; border-radius: 10px; padding: 9px 11px; line-height: 1.6;
}
.pt-single { margin-bottom: 6px; }
.pt-row { display: flex; align-items: center; gap: 6px; padding: 7px 8px; border-radius: 8px; }
.pt-l1 { background: #EAF2FF; margin-bottom: 2px; }
.pt-l2 { background: #F3F7FE; margin: 2px 0 2px 14px; }
.pt-l3 { background: #F8FAFE; margin: 2px 0 2px 28px; }
/* 措施项目子分部：嵌套在父分部下再缩进一级 */
.pt-l4 { background: #F6F9FF; margin: 2px 0 2px 42px; border-left: 2px solid #C9DDFB; }
.pt-subs { margin-left: 2px; }
.pt-sub .pt-items { margin-left: 54px; }
.pt-arrow { width: 16px; color: var(--primary); cursor: pointer; flex-shrink: 0; text-align: center; }
.pt-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.pt-l1 .pt-name { font-weight: 600; color: var(--primary-dark); }
.pt-edit { color: var(--primary); cursor: pointer; padding: 0 4px; flex-shrink: 0; }
.pt-count { color: var(--text-light); font-size: 11px; flex-shrink: 0; }
.pt-input { flex: 1; min-width: 0; border: 1px solid var(--primary); border-radius: 6px; padding: 3px 6px; font-size: 13px; }
.pt-children { margin-left: 6px; }
.pt-items { margin: 2px 0 4px 40px; }
.pt-item { border: 1px solid #E6F0FC; border-radius: 8px; padding: 6px 8px; margin-bottom: 4px; background: #fff; }
.pt-item-low { border-color: #FFD9DB; background: #FFFAFA; }
.pt-item-main { display: flex; align-items: center; gap: 8px; }
.pt-code { color: var(--primary-bright); font-size: 11px; flex-shrink: 0; font-weight: 600; }
.pt-item-name { flex: 1; min-width: 0; cursor: pointer; color: var(--text-secondary); }
.pt-unit { color: var(--text-light); font-size: 11px; flex-shrink: 0; }
.pt-item-ops { display: flex; align-items: center; gap: 10px; margin-top: 4px; justify-content: flex-end; }
.pt-badge { color: #C93A3F; font-size: 11px; margin-right: auto; }
.pt-op { color: var(--primary); cursor: pointer; font-size: 12px; }
.pt-op-danger { color: #C93A3F; }
.pt-move, .pt-del { display: flex; align-items: center; gap: 6px; margin-top: 6px; padding-top: 6px; border-top: 1px dashed #E1EBF9; font-size: 12px; color: var(--text-secondary); flex-wrap: wrap; }
.pt-select { border: 1px solid var(--border); border-radius: 6px; padding: 3px 6px; font-size: 12px; max-width: 160px; }
.pt-cancel { color: var(--text-light); cursor: pointer; }
.pt-btn-danger { background: #C93A3F; color: #fff; border: none; border-radius: 6px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
</style>
