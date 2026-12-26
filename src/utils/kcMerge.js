import { uid, normalizeProject } from './db'

// ==================== 多个同项目 .KC 文件合并为一个工程 ====================
// 背景：同一工程可能按单项/单位工程范围分批导出多个 .kc，或不同设备各自拍照后导出 .kc。
// 本模块把这些 .kc 按「语义键」对齐合并成一个工程：层级去重、清单项去重、照片/图纸按内容去重，
// 并重新分配全部 ID（避免与设备现有工程冲突），同时保留措施项目父子分部与图纸跨层级引用关系。
// 纯数据处理，不写数据库；由 exporter.js 的 importMergedKc 负责落库。

function normKey(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '').trim()
}

/** 轻量内容指纹：避免 photos/drawings 中大 base64 字符串整体参与 Map 键比较 */
function fingerprint(str) {
  const s = String(str || '')
  return `${s.length}:${s.slice(0, 72)}:${s.slice(-40)}`
}

function itemScore(it) {
  return String(it.description || '').length + String(it.note || '').length
    + (it.unitPrice != null ? 1 : 0) + (it.quantity != null ? 1 : 0)
}

function pickRicher(a, b) {
  return itemScore(b) > itemScore(a) ? b : a
}

/**
 * 合并多个同项目 .KC 文件为一个工程。
 * kcs: 已由 parseKcText 解析的单个工程 .KC 数组（不含 backup 型）。
 * options: { projectName?: string }
 * 返回 { project, photos, drawings, stats }（纯数据，可直接交给 importMergedKc 落库）。
 */
export function mergeKcProjects(kcs, options = {}) {
  const list = (Array.isArray(kcs) ? kcs : []).filter(k => k && k.project)
  if (!list.length) throw new Error('没有可合并的 .KC 工程文件')
  if (list.length === 1) throw new Error('请至少选择 2 个 .KC 工程文件进行合并')

  const projectNames = []
  for (const kc of list) {
    const n = String((kc.project && kc.project.name) || (kc.scope && kc.scope.projectName) || '').trim()
    if (n) projectNames.push(n)
  }
  const distinctProjectNames = [...new Set(projectNames)]
  const sameProject = distinctProjectNames.length <= 1

  const mergedProject = {
    ...JSON.parse(JSON.stringify(list[0].project)),
    id: uid(),
    name: String(options.projectName || distinctProjectNames[0] || '合并工程').trim() || '合并工程',
    singles: []
  }
  if (!Array.isArray(mergedProject.singles)) mergedProject.singles = []
  delete mergedProject.divisions

  const mergedPhotos = []
  const mergedDrawings = []
  const photoSeen = new Set()
  const drawingSeen = new Map() // fingerprint -> merged drawing

  // 每个来源 kc 的旧 ID → 合并后新 ID 映射
  const perKc = []
  // 待解析的措施子分部 parentId：{ section, oldParentId, kcIdx }
  const pendingParents = []
  let duplicateItems = 0
  let duplicatePhotos = 0
  let duplicateDrawings = 0
  let skippedPhotos = 0
  let skippedDrawings = 0
  let createdAtMin = Infinity

  list.forEach((kc, kcIdx) => {
    const src = JSON.parse(JSON.stringify(kc.project))
    if (!Array.isArray(src.singles) && Array.isArray(src.divisions)) normalizeProject(src)
    delete src.divisions
    src.singles = Array.isArray(src.singles) ? src.singles : []
    const ca = Number(src.createdAt) || 0
    if (ca && ca < createdAtMin) createdAtMin = ca

    const maps = { singleMap: new Map(), unitMap: new Map(), sectionMap: new Map(), itemMap: new Map() }
    perKc.push(maps)

    for (const sp of src.singles || []) {
      const sKey = normKey(sp.name) || normKey(sp.code) || `__single_${kcIdx}`
      let mSp = mergedProject.singles.find(x => x.__key === sKey)
      if (!mSp) {
        mSp = { ...sp, id: uid(), __key: sKey, units: [] }
        delete mSp.divisions
        mergedProject.singles.push(mSp)
      } else {
        // 补充更丰富的单项工程元信息（编码等）
        if (!mSp.code && sp.code) mSp.code = sp.code
      }
      maps.singleMap.set(sp.id, mSp.id)

      for (const u of sp.units || []) {
        const uKey = normKey(u.name) || normKey(u.code) || `__unit_${kcIdx}`
        let mU = (mSp.units || []).find(x => x.__key === uKey)
        if (!mU) {
          mU = { ...u, id: uid(), __key: uKey, sections: [] }
          mSp.units.push(mU)
        } else if (!mU.code && u.code) mU.code = u.code
        maps.unitMap.set(u.id, mU.id)

        for (const s of u.sections || []) {
          const cKey = `${normKey(s.code)}|${normKey(s.name)}` === '|'
            ? `__sec_${kcIdx}_${(mU.sections || []).length}`
            : `${normKey(s.code)}|${normKey(s.name)}`
          let mS = (mU.sections || []).find(x => x.__key === cKey)
          if (!mS) {
            mS = { ...s, id: uid(), __key: cKey, items: [] }
            delete mS.parentId
            mU.sections.push(mS)
          } else {
            if (s.isMeasure) mS.isMeasure = true
            if (s.subOfMeasure) mS.subOfMeasure = true
          }
          maps.sectionMap.set(s.id, mS.id)
          if (s.parentId) pendingParents.push({ section: mS, oldParentId: s.parentId, kcIdx })

          for (const it of s.items || []) {
            const code = String(it.code || '').trim()
            const iKey = code
              ? `C:${code}`
              : `N:${normKey(it.name)}|${normKey(it.unit)}|${String(it.description || '').slice(0, 60)}`
            const exist = (mS.items || []).find(x => x.__key === iKey)
            if (exist) {
              duplicateItems++
              const richer = pickRicher(exist, it)
              // 位置保持首次出现，字段取更完整者；备注只要任一方有即保留
              // 注意：排除来源旧 id / __key，避免覆盖合并后已分配的新 id（否则照片 itemId 悬空）
              const note = exist.note || it.note || ''
              const keepId = exist.id
              const keepKey = exist.__key
              const mergedFields = JSON.parse(JSON.stringify(richer))
              delete mergedFields.id
              delete mergedFields.__key
              Object.keys(exist).forEach(k => { if (k !== 'id' && k !== '__key') delete exist[k] })
              Object.assign(exist, mergedFields, { id: keepId, __key: keepKey, note })
              maps.itemMap.set(it.id, exist.id)
            } else {
              const mIt = { ...it, id: uid(), __key: iKey }
              mS.items.push(mIt)
              maps.itemMap.set(it.id, mIt.id)
            }
          }
        }
      }
    }

  })

  // 解析措施子分部 parentId（同单位内按来源 kc 的 sectionMap 重映射）
  for (const p of pendingParents) {
    if (!p.section.__parentResolved) {
      const nid = perKc[p.kcIdx].sectionMap.get(p.oldParentId)
      if (nid) {
        p.section.parentId = nid
        p.section.__parentResolved = true
      }
    }
  }

  // 清理临时语义键；措施子分部只保留能解析到本单位内父分部的 parentId
  const clean = (arr) => {
    for (const node of arr || []) {
      delete node.__key
      delete node.__parentResolved
      if (Array.isArray(node.units)) clean(node.units)
      if (Array.isArray(node.sections)) clean(node.sections)
    }
  }
  clean(mergedProject.singles)
  normalizeProject(mergedProject)
  if (createdAtMin !== Infinity) mergedProject.createdAt = createdAtMin
  mergedProject.updatedAt = Date.now()

  // 合并照片：按 itemId 重映射，内容指纹去重（同清单项同一张照片只保留一次）
  const now = Date.now()
  // itemId → 所属层级反查表（兼容照片缺 singleId/divisionId/sectionId 的情况）
  const itemLoc = new Map()
  for (const sp of mergedProject.singles || []) {
    for (const u of sp.units || []) {
      for (const s of u.sections || []) {
        for (const it of s.items || []) itemLoc.set(it.id, { singleId: sp.id, divisionId: u.id, sectionId: s.id })
      }
    }
  }
  list.forEach((kc, kcIdx) => {
    const maps = perKc[kcIdx]
    for (const ph of kc.photos || []) {
      if (!ph || !ph.dataUrl) { skippedPhotos++; continue }
      const newItemId = maps.itemMap.get(ph.itemId)
      if (!newItemId) { skippedPhotos++; continue }
      const fp = `${newItemId}|${fingerprint(ph.dataUrl)}`
      if (photoSeen.has(fp)) { duplicatePhotos++; continue }
      photoSeen.add(fp)
      const loc = itemLoc.get(newItemId) || {}
      mergedPhotos.push({
        ...ph,
        id: uid(),
        projectId: mergedProject.id,
        singleId: maps.singleMap.get(ph.singleId) || loc.singleId || '',
        divisionId: maps.unitMap.get(ph.divisionId || ph.unitId) || loc.divisionId || '',
        sectionId: maps.sectionMap.get(ph.sectionId) || loc.sectionId || '',
        itemId: newItemId,
        thumbnail: ph.thumbnail || ph.dataUrl,
        watermarkText: ph.watermarkText || '',
        note: ph.note || '',
        createdAt: Number(ph.createdAt) || now
      })
    }
  })

  // 合并图纸：按文件内容指纹去重，重复图纸合并跨层级可见索引
  const remapIds = (raw, map) => {
    const arr = Array.isArray(raw) ? raw : []
    const out = []
    for (const id of arr) {
      const nid = map.get(id)
      if (nid && !out.includes(nid)) out.push(nid)
    }
    return out
  }
  list.forEach((kc, kcIdx) => {
    const maps = perKc[kcIdx]
    for (const d of kc.drawings || []) {
      if (!d || !d.data) { skippedDrawings++; continue }
      const fp = `${d.name || ''}|${fingerprint(d.data)}`
      const oldSingleIds = Array.isArray(d.singleIds) ? d.singleIds : (d.singleId ? [d.singleId] : [])
      const oldUnitIds = Array.isArray(d.unitIds) ? d.unitIds : (d.unitId ? [d.unitId] : [])
      const newSingleIds = remapIds(oldSingleIds, maps.singleMap)
      const newUnitIds = remapIds(oldUnitIds, maps.unitMap)
      const newSingleId = d.singleId ? (maps.singleMap.get(d.singleId) || '') : ''
      const newUnitId = d.unitId ? (maps.unitMap.get(d.unitId) || '') : ''
      if (newSingleId && !newSingleIds.includes(newSingleId)) newSingleIds.push(newSingleId)
      if (newUnitId && !newUnitIds.includes(newUnitId)) newUnitIds.push(newUnitId)

      const exist = drawingSeen.get(fp)
      if (exist) {
        duplicateDrawings++
        for (const id of newSingleIds) if (!exist.singleIds.includes(id)) exist.singleIds.push(id)
        for (const id of newUnitIds) if (!exist.unitIds.includes(id)) exist.unitIds.push(id)
        continue
      }
      const nd = {
        ...d,
        id: uid(),
        projectId: mergedProject.id,
        singleId: newSingleId,
        unitId: newUnitId,
        singleIds: newSingleIds,
        unitIds: newUnitIds,
        name: d.name || '图纸',
        ext: d.ext || 'dwg',
        mime: d.mime || 'image/vnd.dwg',
        version: d.version || '',
        versionCode: d.versionCode || '',
        format: d.format || 'DWG 图纸',
        size: Number(d.size) || 0,
        importedAt: Number(d.importedAt) || now,
        data: d.data
      }
      drawingSeen.set(fp, nd)
      mergedDrawings.push(nd)
    }
  })

  let singleCount = 0, unitCount = 0, sectionCount = 0, itemCount = 0
  for (const sp of mergedProject.singles || []) {
    singleCount++
    for (const u of sp.units || []) {
      unitCount++
      for (const s of u.sections || []) {
        sectionCount++
        itemCount += (s.items || []).length
      }
    }
  }
  return {
    project: mergedProject,
    photos: mergedPhotos,
    drawings: mergedDrawings,
    stats: {
      kcCount: list.length,
      projectNames: distinctProjectNames,
      sameProject,
      singleCount, unitCount, sectionCount, itemCount,
      photoCount: mergedPhotos.length,
      drawingCount: mergedDrawings.length,
      duplicateItems, duplicatePhotos, duplicateDrawings,
      skippedPhotos, skippedDrawings
    }
  }
}
