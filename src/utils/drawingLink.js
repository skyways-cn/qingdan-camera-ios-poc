// 图纸自动关联到清单项：
// - 单位工程图纸（unitId）→ 该单位工程下所有清单项（唯一会自动关联的图纸类型）
// - 单项工程图纸（仅有 singleId）→ 不自动关联（图纸归图纸列表管理，清单项按需手动关联）
// - 工程级图纸（两者皆空）→ 不自动关联到清单项
// 关联以追加方式写入 item.drawingIds，去重、不覆盖用户已有的手动关联。
// 历史补关联：仅补单位工程图纸；历史单项图纸已关联的保持不动（不清理旧数据）。
import { Preferences } from '@capacitor/preferences'
import { getProject, saveProject, getAllProjects, getAllDrawings } from '@/utils/db'

const BACKFILL_KEY = 'gcxc_unit_drawing_backfill_v1'

/** 按范围遍历工程下清单项，对每项调用 mutate；返回是否有变更 */
function visitItems(project, scope, mutate) {
  let changed = false
  for (const sp of (project.singles || [])) {
    if (scope.singleId && sp.id !== scope.singleId) continue
    for (const u of (sp.units || [])) {
      if (scope.unitId && u.id !== scope.unitId) continue
      for (const s of (u.sections || [])) {
        for (const it of (s.items || [])) {
          if (mutate(it)) changed = true
        }
      }
    }
  }
  return changed
}

/** 把图纸 id 追加到清单项 drawingIds（去重） */
function addLink(item, drawingId) {
  if (!Array.isArray(item.drawingIds)) item.drawingIds = []
  if (item.drawingIds.includes(drawingId)) return false
  item.drawingIds.push(drawingId)
  return true
}

/** 由图纸 meta 得到关联范围；仅单位工程图纸自动关联，单项/工程级返回 null */
function scopeOf(d) {
  if (d.unitId) return { unitId: d.unitId }
  return null
}

/**
 * 导入图纸后自动关联：按 meta 归属找到目标清单项，追加图纸 id 并落库。
 * 跨层级引用到单位工程时会传入带 unitId 的 meta，同样按单位工程范围自动关联。
 * @returns {Promise<number>} 关联到的清单项数量
 */
export async function autoLinkDrawingToItems(meta) {
  if (!meta || !meta.projectId) return 0
  const scope = scopeOf(meta)
  if (!scope) return 0
  const project = await getProject(meta.projectId)
  if (!project) return 0
  let count = 0
  const changed = visitItems(project, scope, (it) => {
    if (addLink(it, meta.id)) { count++; return true }
    return false
  })
  if (changed) await saveProject(project)
  return count
}

/**
 * 删除图纸时：从所有工程的所有清单项移除该图纸 id（避免失效引用）。
 * 注意需在 deleteDrawing 之后调用（此处仅清理工程数据，不删图纸本身）。
 */
export async function unlinkDrawingFromAllItems(projectId, drawingId) {
  const project = await getProject(projectId)
  if (!project) return
  const changed = visitItems(project, {}, (it) => {
    if (Array.isArray(it.drawingIds) && it.drawingIds.includes(drawingId)) {
      it.drawingIds = it.drawingIds.filter(x => x !== drawingId)
      return true
    }
    return false
  })
  if (changed) await saveProject(project)
}

/**
 * 取消某层级对图纸的引用时：只移除该层级范围内清单项里的图纸 id。
 * 目前仅单位工程引用会触发自动关联，故只按 unitId 范围清理，避免影响其它单位工程的手动关联。
 */
export async function unlinkDrawingFromScope(projectId, drawingId, scope = {}) {
  if (!projectId || !scope.unitId) return
  const project = await getProject(projectId)
  if (!project) return
  const changed = visitItems(project, { unitId: scope.unitId }, (it) => {
    if (Array.isArray(it.drawingIds) && it.drawingIds.includes(drawingId)) {
      it.drawingIds = it.drawingIds.filter(x => x !== drawingId)
      return true
    }
    return false
  })
  if (changed) await saveProject(project)
}

/**
 * 历史图纸一次性补关联（升级后首次启动执行）：
 * - 单位工程图纸 → 该单位工程下所有清单项
 * - 单项 / 工程级图纸 → 跳过（不再自动关联）
 * 用 Preferences 标记只执行一次；追加去重，重复调用安全。
 * 注：标记已落库的历史单项图纸关联保持原样，不主动清理。
 */
export async function backfillUnitDrawingLinks() {
  try {
    const { value } = await Preferences.get({ key: BACKFILL_KEY })
    if (value === '1') return { done: true, drawings: 0, skipped: true }
    const drawings = await getAllDrawings()
    const projects = await getAllProjects()
    // 按工程分组图纸，每个工程只保存一次
    const byProject = new Map()
    for (const d of drawings) {
      const scope = scopeOf(d)
      if (!scope || !d.projectId) continue
      if (!byProject.has(d.projectId)) byProject.set(d.projectId, [])
      byProject.get(d.projectId).push({ id: d.id, scope })
    }
    let linkedDrawings = 0
    for (const project of projects) {
      const list = byProject.get(project.id)
      if (!list || !list.length) continue
      let changed = false
      for (const { id, scope } of list) {
        if (visitItems(project, scope, (it) => addLink(it, id))) {
          changed = true
          linkedDrawings++
        }
      }
      if (changed) await saveProject(project)
    }
    await Preferences.set({ key: BACKFILL_KEY, value: '1' })
    return { done: true, drawings: linkedDrawings, skipped: false }
  } catch (e) {
    return { done: false, error: (e && e.message) || String(e) }
  }
}
