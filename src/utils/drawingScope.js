// 图纸跨层级引用：
// - 高层级图纸（工程级 / 单项级）可被低层级（单项 / 单位工程）「引用」进自己的图纸列表，
//   复用同一份图纸文件与索引，不重复导入、不产生文件副本。
// - 引用只改图纸 meta 的 singleIds / unitIds 索引；删除原图纸时所有层级的列表同时消失。
// - 低层级导入图纸时，saveDrawing 会把原归属层级写入索引，实现「高层级同步更新」。
import {
  getDrawingsByProjectAll, getProjectDrawings, getSingleDrawings,
  isDrawingVisibleAt, getDrawingMeta, updateDrawingScopeIndex
} from '@/utils/db'
import { autoLinkDrawingToItems, unlinkDrawingFromScope } from '@/utils/drawingLink'

/** 图纸是否由该层级「原生拥有」（在该层级导入），而非从上级引用进来 */
export function isOwnedAtScope(d, scope = {}) {
  if (!d) return false
  if (scope.unitId) return d.unitId === scope.unitId
  if (scope.singleId) return d.singleId === scope.singleId
  return true // 工程页：工程下全部图纸都算本工程拥有
}

/**
 * 取得可引用到目标层级的图纸候选，按来源分组。
 * - 单位工程：可引用「本单项工程图纸」（含其下各单位工程导入的图纸）与「本工程图纸」（工程级）
 * - 单项工程：可引用「本工程图纸」（工程级）
 * - 工程：无更高层级，返回空
 * 已经在本层级可见的图纸会被排除。
 */
export async function getReferenceCandidates({ projectId, singleId = '', unitId = '' } = {}) {
  const groups = []
  if (!projectId) return groups
  if (unitId) {
    if (singleId) {
      groups.push({
        key: 'single',
        label: '本单项工程图纸',
        list: (await getSingleDrawings(singleId)).filter(d => !isDrawingVisibleAt(d, { unitId }))
      })
    }
    groups.push({
      key: 'project',
      label: '本工程图纸（工程级）',
      list: (await getProjectDrawings(projectId)).filter(d => !isDrawingVisibleAt(d, { unitId }))
    })
  } else if (singleId) {
    groups.push({
      key: 'project',
      label: '本工程图纸（工程级）',
      list: (await getProjectDrawings(projectId)).filter(d => !isDrawingVisibleAt(d, { singleId }))
    })
  }
  return groups
}

/**
 * 引用一张图纸到目标层级。
 * - 单位工程：写入 unitIds，并同步把父单项工程加入 singleIds（保持「单位工程图纸在单项列表可见」不变式）
 * - 单项工程：写入 singleIds
 * - 引用到单位工程时，按现有规则自动关联到该单位工程下全部清单项
 * @returns {Promise<{ok, linked, already, name}>}
 */
export async function referenceDrawingToScope(drawingId, scope = {}) {
  const meta = await getDrawingMeta(drawingId)
  if (!meta) return { ok: false, linked: 0, already: false, name: '' }
  const already = isDrawingVisibleAt(meta, scope)
  const add = {}
  if (scope.unitId) {
    add.unitId = scope.unitId
    // 保持不变式：单位工程可见的图纸，其父单项工程列表也可见
    if (scope.singleId) add.singleId = scope.singleId
  } else if (scope.singleId) {
    add.singleId = scope.singleId
  }
  const updated = await updateDrawingScopeIndex(drawingId, { add })
  let linked = 0
  // 引用到单位工程：与直接导入单位工程一致，自动关联本单位工程下全部清单项
  if (scope.unitId && updated && !already) {
    try { linked = await autoLinkDrawingToItems({ ...updated, unitId: scope.unitId }) } catch (e) { /* 关联失败不影响引用 */ }
  }
  return { ok: true, linked, already, name: meta.name || '图纸' }
}

/**
 * 取消目标层级对该图纸的引用（只移除索引，不删除图纸文件）。
 * 对原生拥有的图纸调用无意义，调用方应先判断 isOwnedAtScope。
 * 单位工程取消引用时，同步清理该单位工程清单项里自动关联的图纸 id。
 */
export async function unreferenceDrawingFromScope(drawingId, scope = {}, options = {}) {
  const meta = await getDrawingMeta(drawingId)
  if (!meta) return null
  const remove = {}
  if (scope.unitId) {
    remove.unitId = scope.unitId
    // 若父单项工程下没有其它单位工程仍引用该图纸，且图纸并非原生归属该单项，
    // 则同步移除父单项的索引，避免单项列表残留已无来源的引用。
    const siblings = Array.isArray(options.siblingUnitIds) ? options.siblingUnitIds : []
    const remainUnits = (Array.isArray(meta.unitIds) ? meta.unitIds : (meta.unitId ? [meta.unitId] : []))
      .filter(u => u !== scope.unitId && siblings.includes(u))
    if (scope.singleId && !remainUnits.length && meta.singleId !== scope.singleId) {
      remove.singleId = scope.singleId
    }
  } else if (scope.singleId) {
    remove.singleId = scope.singleId
  }
  const updated = await updateDrawingScopeIndex(drawingId, { remove })
  if (scope.unitId) {
    try { await unlinkDrawingFromScope(scope.projectId || meta.projectId, drawingId, { unitId: scope.unitId }) } catch (e) { /* ignore */ }
  }
  return updated
}

/** 候选图纸的来源说明（展示在引用弹窗里） */
export function candidateSourceLabel(d) {
  if (!d) return ''
  if (d.unitId) return '单位工程图纸'
  if (d.singleId) return '单项工程图纸'
  return '工程级图纸'
}
