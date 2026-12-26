import { zipSync } from 'fflate'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import { uid, normalizeProject, saveProject, savePhoto, saveDrawing, replaceProjectsAndPhotos } from './db'
import { isNative, shareFileNative, isHarmonyRuntime, writeHarmonyExportFile } from './camera'
import { mergeKcProjects } from './kcMerge'

export { mergeKcProjects }

// ==================== .KC 工程文件格式定义 ====================
// .KC 是一个 UTF-8 JSON 文本文件，包含工程完整层级、清单项与全部照片（dataURL）。
// 其他安装了本软件的手机在「导入清单」中选择 .kc 文件即可还原为新的工程。
export const KC_FORMAT = 'GCXC_KC'
export const KC_VERSION = 1

/** 清理文件名/文件夹名中的非法字符 */
export function sanitizeName(raw, fallback = '未命名', maxLen = 50) {
  let s = String(raw == null ? '' : raw).trim()
  s = s.replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim()
  while (s.startsWith('.')) s = s.slice(1)
  s = s.replace(/[. ]+$/g, '')
  if (!s) s = fallback
  if (s.length > maxLen) s = s.slice(0, maxLen)
  return s
}

function uniqueName(base, used) {
  let name = base
  let i = 2
  while (used.has(name)) {
    const suffix = `_${i++}`
    name = (base.length + suffix.length > 50 ? base.slice(0, 50 - suffix.length) : base) + suffix
  }
  used.add(name)
  return name
}

function pad2(n) { return n < 10 ? '0' + n : String(n) }
function formatDateTime(ms) {
  const d = new Date(Number(ms) || Date.now())
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

/** dataURL → 二进制字节 */
export function dataUrlToBytes(dataUrl) {
  const s = String(dataUrl || '')
  const comma = s.indexOf(',')
  if (comma < 0) return new Uint8Array(0)
  const meta = s.slice(0, comma)
  if (!/;base64/i.test(meta)) return new TextEncoder().encode(decodeURIComponent(s.slice(comma + 1)))
  const b64 = s.slice(comma + 1).replace(/\s/g, '')
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 二进制字节 → base64（分块避免大文件爆栈） */
export function bytesToBase64(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  }
  return btoa(binary)
}

function photoExt(photo) {
  const head = String(photo && photo.dataUrl || '').slice(0, 40).toLowerCase()
  if (head.includes('image/png')) return '.png'
  if (head.includes('image/webp')) return '.webp'
  return '.jpg'
}

/**
 * 生成工程照片 ZIP 压缩包（Uint8Array）。
 * 目录结构：工程名称/单项工程名称/单位工程名称/分部分项名称/序号_清单项名称_时间.jpg
 * 使用 level 0（仅打包不重新压缩），JPEG 本身已压缩，速度更快、内存更省。
 */
export function buildPhotosZip(project, photos) {
  if (!project) throw new Error('工程不存在')
  const list = (photos || []).filter(p => p && p.dataUrl)
  if (!list.length) throw new Error('该工程暂无照片可导出')

  const singleFolder = new Map()
  const unitFolder = new Map()
  const sectionFolder = new Map()
  const itemInfo = new Map()

  const usedSingles = new Set()
  for (const sp of project.singles || []) {
    const sf = uniqueName(sanitizeName(sp.name, '未命名单项工程', 50), usedSingles)
    singleFolder.set(sp.id, sf)
    const usedUnits = new Set()
    for (const u of sp.units || []) {
      const uf = uniqueName(sanitizeName(u.name, '未命名单位工程', 50), usedUnits)
      unitFolder.set(u.id, uf)
      const usedSections = new Set()
      for (const s of u.sections || []) {
        const secF = uniqueName(sanitizeName(s.name, '未命名分部分项', 50), usedSections)
        sectionFolder.set(s.id, secF)
        for (const it of s.items || []) {
          itemInfo.set(it.id, { spId: sp.id, unitId: u.id, sectionId: s.id, item: it })
        }
      }
    }
  }

  const rootFolder = sanitizeName(project.name, '工程', 50)
  const files = {}
  const usedPaths = new Set()
  const sorted = [...list].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))

  sorted.forEach((p, idx) => {
    const info = itemInfo.get(p.itemId)
    let spF = info ? singleFolder.get(info.spId) : singleFolder.get(p.singleId)
    let unitF = info ? unitFolder.get(info.unitId) : unitFolder.get(p.divisionId)
    let secF = info ? sectionFolder.get(info.sectionId) : sectionFolder.get(p.sectionId)
    if (!spF) spF = '未关联清单项'
    if (!unitF) unitF = '未关联清单项'
    if (!secF) secF = '未关联清单项'

    const itemName = info && info.item.name ? info.item.name : '照片'
    const itemCode = info && info.item.code ? String(info.item.code) : ''
    const seq = String(idx + 1).padStart(3, '0')
    const base = sanitizeName(`${seq}_${itemCode ? itemCode + '_' : ''}${itemName}_${formatDateTime(p.createdAt)}`, '照片', 70)
    const ext = photoExt(p)
    let fileName = base + ext
    let fullPath = `${rootFolder}/${spF}/${unitF}/${secF}/${fileName}`
    let n = 2
    while (usedPaths.has(fullPath)) {
      fileName = `${base}_${n++}${ext}`
      fullPath = `${rootFolder}/${spF}/${unitF}/${secF}/${fileName}`
    }
    usedPaths.add(fullPath)
    const bytes = dataUrlToBytes(p.dataUrl)
    if (bytes.length) files[fullPath] = bytes
  })

  if (!Object.keys(files).length) throw new Error('照片数据无效，无法导出')
  const bytes = zipSync(files, { level: 0 })
  const zipName = `${sanitizeName(project.name, '工程', 40)}_照片_${formatDateTime(Date.now())}.zip`
  return { fileName: zipName, bytes, photoCount: Object.keys(files).length }
}

function collectItemIds(project) {
  const ids = new Set()
  for (const sp of project.singles || []) {
    for (const u of sp.units || []) {
      for (const s of u.sections || []) {
        for (const it of s.items || []) ids.add(it.id)
      }
    }
  }
  return ids
}

/**
 * 生成 .KC 工程文件内容（UTF-8 JSON 文本）。
 * scope: { type: 'project' | 'single' | 'unit', singleId?, unitId? }
 *  - project：整个工程
 *  - single ：仅该单项工程（含其下全部单位工程、分部分项、清单项、照片）
 *  - unit   ：仅该单位工程（含其下全部分部分项、清单项、照片）
 */
export function buildKcExport(project, photos, scope, drawings = []) {
  if (!project) throw new Error('工程不存在')
  const type = (scope && scope.type) || 'project'
  const allSingles = project.singles || []
  let selectedSingles = allSingles
  let singleName = ''
  let unitName = ''
  let unitSingleId = ''
  let label = '整个工程'

  if (type === 'single') {
    const sp = allSingles.find(x => x.id === scope.singleId)
    if (!sp) throw new Error('请选择要导出的单项工程')
    selectedSingles = [sp]
    singleName = sp.name || '单项工程'
    label = `单项工程：${singleName}`
  } else if (type === 'unit') {
    let foundSp = null
    let foundUnit = null
    for (const sp of allSingles) {
      const u = (sp.units || []).find(x => x.id === scope.unitId)
      if (u) { foundSp = sp; foundUnit = u; break }
    }
    if (!foundSp || !foundUnit) throw new Error('请选择要导出的单位工程')
    selectedSingles = [{ ...foundSp, units: [foundUnit] }]
    unitSingleId = foundSp.id
    singleName = foundSp.name || '单项工程'
    unitName = foundUnit.name || '单位工程'
    label = `单位工程：${singleName} / ${unitName}`
  } else if (type !== 'project') {
    throw new Error('不支持的导出范围')
  }

  // 深拷贝，剥离 Vue 响应式 Proxy 并避免修改原工程
  const clonedProject = JSON.parse(JSON.stringify(project))
  clonedProject.singles = JSON.parse(JSON.stringify(selectedSingles))

  const itemIds = collectItemIds(clonedProject)
  const allPhotos = (photos || []).filter(p => p && p.dataUrl)
  const selectedPhotos = type === 'project'
    ? allPhotos
    : allPhotos.filter(p => itemIds.has(p.itemId))

  const cleanedPhotos = JSON.parse(JSON.stringify(selectedPhotos)).map(p => ({
    ...p,
    projectId: clonedProject.id,
    thumbnail: p.thumbnail || p.dataUrl,
    createdAt: Number(p.createdAt) || Date.now()
  }))

  // 图纸随工程一起导出：整个工程含全部图纸；单项工程含本单项工程图纸；单位工程含所属单项工程图纸
  const allDrawings = (Array.isArray(drawings) ? drawings : []).filter(d => d && d.data && d.projectId === project.id)
  // 6.6：按可见索引选图纸，保证「引用进来的上级图纸」也随下级范围一起导出
  const dIds = (d, key) => (Array.isArray(d[key]) ? d[key] : (d[key.replace(/s$/, '')] ? [d[key.replace(/s$/, '')]] : []))
  let selectedDrawings = []
  if (type === 'project') selectedDrawings = allDrawings
  else if (type === 'single') selectedDrawings = allDrawings.filter(d => d.singleId === scope.singleId || dIds(d, 'singleIds').includes(scope.singleId))
  else if (type === 'unit') selectedDrawings = allDrawings.filter(d =>
    d.singleId === unitSingleId || dIds(d, 'singleIds').includes(unitSingleId) || dIds(d, 'unitIds').includes(scope.unitId))
  // 6.6：图纸跨层级引用索引只保留在导出范围内真实存在的层级 id，避免导入后产生悬空引用
  const exportedSingleIds = new Set()
  const exportedUnitIds = new Set()
  for (const sp of clonedProject.singles || []) {
    exportedSingleIds.add(sp.id)
    for (const u of sp.units || []) exportedUnitIds.add(u.id)
  }
  const cleanedDrawings = JSON.parse(JSON.stringify(selectedDrawings)).map(d => {
    const singleIds = Array.isArray(d.singleIds) ? d.singleIds : (d.singleId ? [d.singleId] : [])
    const unitIds = Array.isArray(d.unitIds) ? d.unitIds : (d.unitId ? [d.unitId] : [])
    return {
      ...d,
      projectId: clonedProject.id,
      singleId: d.singleId || '',
      unitId: d.unitId || '',
      singleIds: singleIds.filter(id => exportedSingleIds.has(id)),
      unitIds: unitIds.filter(id => exportedUnitIds.has(id)),
      name: d.name || '图纸',
      ext: d.ext || 'dwg',
      mime: d.mime || 'image/vnd.dwg',
      version: d.version || '',
      versionCode: d.versionCode || '',
      format: d.format || 'DWG 图纸',
      size: Number(d.size) || 0,
      importedAt: Number(d.importedAt) || Date.now()
    }
  })

  const kc = {
    format: KC_FORMAT,
    version: KC_VERSION,
    app: '清单相机',
    exportedAt: new Date().toISOString(),
    scope: {
      type,
      label,
      projectName: project.name || '',
      singleName,
      unitName
    },
    project: clonedProject,
    photos: cleanedPhotos,
    drawings: cleanedDrawings
  }

  const baseName = sanitizeName(project.name, '工程', 24)
  let suffix = ''
  if (type === 'single') suffix = '_' + sanitizeName(singleName, '单项工程', 20)
  else if (type === 'unit') suffix = '_' + `${sanitizeName(singleName, '单项工程', 14)}_${sanitizeName(unitName, '单位工程', 20)}`
  const fileName = `${baseName}${suffix}.kc`
  return {
    fileName,
    text: JSON.stringify(kc),
    photoCount: cleanedPhotos.length,
    drawingCount: cleanedDrawings.length,
    scopeLabel: label
  }
}

/** 解析并校验 .KC 文件文本（兼容单个工程 .KC 与全部工程备份 .KC） */
export function parseKcText(text) {
  let raw = String(text == null ? '' : text)
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1)
  raw = raw.trim()
  if (!raw) throw new Error('.KC 文件内容为空')
  let obj
  try {
    obj = JSON.parse(raw)
  } catch (e) {
    throw new Error('不是有效的 .KC 工程文件（内容无法解析）')
  }
  if (!obj || typeof obj !== 'object') throw new Error('不是有效的 .KC 工程文件')
  if (obj.format !== KC_FORMAT) throw new Error('不是本软件导出的 .KC 工程文件（格式标识不匹配）')
  if (obj.project) {
    if (typeof obj.project !== 'object') throw new Error('.KC 文件缺少工程数据')
    if (!Array.isArray(obj.project.singles)) obj.project.singles = []
  } else if (Array.isArray(obj.projects)) {
    obj.projects = obj.projects.filter(p => p && typeof p === 'object')
    for (const p of obj.projects) {
      if (!Array.isArray(p.singles)) p.singles = []
    }
  } else {
    throw new Error('.KC 文件缺少工程数据')
  }
  if (!Array.isArray(obj.photos)) obj.photos = []
  if (!Array.isArray(obj.drawings)) obj.drawings = []
  return obj
}

/** 是否为“全部工程”备份型 .KC 文件 */
export function isBackupKc(kc) {
  return !!(kc && (kc.kind === 'backup' || (Array.isArray(kc.projects) && !kc.project)))
}

/** 统计 .KC 内容摘要（单个工程或全部工程备份均适用） */
export function summarizeKc(kc) {
  const backup = isBackupKc(kc)
  const projects = !kc ? [] : (backup ? (kc.projects || []) : (kc.project ? [kc.project] : []))
  let singles = 0
  let units = 0
  let items = 0
  for (const p of projects) {
    for (const sp of p.singles || []) {
      singles++
      for (const u of sp.units || []) {
        units++
        for (const s of u.sections || []) items += (s.items || []).length
      }
    }
  }
  return {
    isBackup: backup,
    projectCount: projects.length,
    singleCount: singles,
    unitCount: units,
    itemCount: items,
    photoCount: (kc && kc.photos ? kc.photos.length : 0),
    drawingCount: (kc && Array.isArray(kc.drawings) ? kc.drawings.length : 0)
  }
}

/**
 * 把单个工程 + 其照片重映射为新 ID（避免与现有工程冲突）。
 * options.preserveTimestamps=true 时保留原 createdAt/updatedAt（用于备份恢复保持排序）。
 */
function remapProjectData(rawProject, rawPhotos, options = {}, rawDrawings = []) {
  const raw = JSON.parse(JSON.stringify(rawProject || {}))
  if (!Array.isArray(raw.singles) && Array.isArray(raw.divisions)) normalizeProject(raw)
  delete raw.divisions
  raw.singles = Array.isArray(raw.singles) ? raw.singles : []

  const singleMap = new Map()
  const unitMap = new Map()
  const sectionMap = new Map()
  const itemMap = new Map()
  const mapId = (map, oldId) => {
    if (!oldId) return ''
    if (!map.has(oldId)) map.set(oldId, uid())
    return map.get(oldId)
  }

  const now = Date.now()
  const createdAt = options.preserveTimestamps ? (Number(raw.createdAt) || now) : now
  const updatedAt = options.preserveTimestamps ? (Number(raw.updatedAt) || createdAt) : now
  const newProject = {
    ...raw,
    id: uid(),
    name: String(raw.name || '导入工程').trim() || '导入工程',
    createdAt,
    updatedAt,
    singles: raw.singles.map(sp => ({
      ...sp,
      id: mapId(singleMap, sp.id) || uid(),
      units: (sp.units || []).map(u => {
        const oldSecIds = new Set((u.sections || []).map(s => s.id).filter(Boolean))
        return {
          ...u,
          id: mapId(unitMap, u.id) || uid(),
          sections: (u.sections || []).map(s => {
            const ns = {
              ...s,
              id: mapId(sectionMap, s.id) || uid(),
              items: (s.items || []).map(it => ({
                ...it,
                id: mapId(itemMap, it.id) || uid()
              }))
            }
            // 措施项目子分部：parentId 同步重映射为新父分部 id（悬空则清除）
            if (s.parentId && oldSecIds.has(s.parentId)) ns.parentId = mapId(sectionMap, s.parentId) || ''
            else if (s.parentId) delete ns.parentId
            return ns
          })
        }
      })
    }))
  }
  normalizeProject(newProject)

  let skippedPhotos = 0
  const newPhotos = []
  for (const ph of rawPhotos || []) {
    if (!ph || !ph.dataUrl) { skippedPhotos++; continue }
    // 兼容部分记录未写 singleId/divisionId 的情况：按清单项反查所属层级
    let singleId = ph.singleId || ''
    let unitId = ph.divisionId || ph.unitId || ''
    let sectionId = ph.sectionId || ''
    if (!singleId || !unitId || !sectionId) {
      for (const sp of (raw.singles || [])) {
        for (const u of (sp.units || [])) {
          for (const s of (u.sections || [])) {
            if ((s.items || []).some(it => it.id === ph.itemId)) {
              singleId = singleId || sp.id
              unitId = unitId || u.id
              sectionId = sectionId || s.id
            }
          }
        }
      }
    }
    const newItemId = itemMap.get(ph.itemId) || ''
    if (!newItemId) { skippedPhotos++; continue } // 所属清单项不在导出范围/已删除
    newPhotos.push({
      ...ph,
      id: uid(),
      projectId: newProject.id,
      singleId: singleMap.get(singleId) || '',
      divisionId: unitMap.get(unitId) || '',
      sectionId: sectionMap.get(sectionId) || '',
      itemId: newItemId,
      thumbnail: ph.thumbnail || ph.dataUrl,
      watermarkText: ph.watermarkText || '',
      note: ph.note || '',
      createdAt: Number(ph.createdAt) || now
    })
  }
  // 图纸重映射：项目级（singleId 为空）保持工程级；单项工程级按 singleMap 映射，找不到所属单项则跳过
  // 6.6：unitId 与跨层级引用索引 singleIds/unitIds 一并重映射，保持引用关系
  const newDrawings = []
  let skippedDrawings = 0
  for (const d of rawDrawings || []) {
    if (!d || !d.data) { skippedDrawings++; continue }
    let newSingleId = ''
    if (d.singleId) {
      if (!singleMap.has(d.singleId)) { skippedDrawings++; continue }
      newSingleId = singleMap.get(d.singleId)
    }
    const remapIds = (raw, map) => {
      const arr = Array.isArray(raw) ? raw : []
      const out = []
      for (const id of arr) {
        const nid = map.get(id)
        if (nid && !out.includes(nid)) out.push(nid)
      }
      return out
    }
    const oldSingleIds = Array.isArray(d.singleIds) ? d.singleIds : (d.singleId ? [d.singleId] : [])
    const oldUnitIds = Array.isArray(d.unitIds) ? d.unitIds : (d.unitId ? [d.unitId] : [])
    const newSingleIds = remapIds(oldSingleIds, singleMap)
    const newUnitIds = remapIds(oldUnitIds, unitMap)
    if (newSingleId && !newSingleIds.includes(newSingleId)) newSingleIds.push(newSingleId)
    const newUnitId = d.unitId ? (unitMap.get(d.unitId) || '') : ''
    if (newUnitId && !newUnitIds.includes(newUnitId)) newUnitIds.push(newUnitId)
    newDrawings.push({
      id: uid(),
      projectId: newProject.id,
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
    })
  }
  return {
    project: newProject,
    photos: newPhotos,
    skippedPhotos,
    drawings: newDrawings,
    skippedDrawings
  }
}

/**
 * 把单个工程 .KC 数据重映射为新工程的纯数据（重新分配所有 ID，避免与现有工程冲突）。
 * 返回 { project, photos, skippedPhotos }；照片仅保留所属清单项在导出范围内的记录。
 */
export function prepareKcImport(kc) {
  if (!kc || !kc.project) throw new Error('无效的 .KC 工程文件')
  return remapProjectData(
    kc.project,
    JSON.parse(JSON.stringify(kc.photos || [])),
    { preserveTimestamps: false },
    JSON.parse(JSON.stringify(kc.drawings || []))
  )
}

/**
 * 把全部工程备份 .KC 重映射为多个新工程（用于「导入清单」中选择备份文件导入，不覆盖现有数据）。
 * 返回 { projects, photos, skippedPhotos }
 */
export function prepareBackupImport(kc) {
  if (!isBackupKc(kc)) throw new Error('无效的 .KC 备份文件')
  const rawProjects = JSON.parse(JSON.stringify(kc.projects || []))
  const rawPhotos = JSON.parse(JSON.stringify(kc.photos || []))
  const rawDrawings = JSON.parse(JSON.stringify(kc.drawings || []))
  const projects = []
  const photos = []
  const drawings = []
  let skippedPhotos = 0
  let skippedDrawings = 0
  for (const rp of rawProjects) {
    if (!rp || typeof rp !== 'object') { continue }
    const projectPhotos = rawPhotos.filter(ph => ph && ph.projectId === rp.id)
    const projectDrawings = rawDrawings.filter(d => d && d.projectId === rp.id)
    const res = remapProjectData(rp, projectPhotos, { preserveTimestamps: true }, projectDrawings)
    projects.push(res.project)
    photos.push(...res.photos)
    drawings.push(...res.drawings)
    skippedPhotos += res.skippedPhotos
    skippedDrawings += res.skippedDrawings
  }
  return { projects, photos, skippedPhotos, drawings, skippedDrawings }
}

/**
 * 把 .KC 数据导入为新的工程并写入数据库。
 * 返回 { project, photoCount, skippedPhotos }
 */
export async function importKcProject(kc) {
  const prepared = prepareKcImport(kc)
  await saveProject(prepared.project)
  for (const p of prepared.photos) await savePhoto(p)
  for (const d of prepared.drawings || []) await saveDrawing(d)
  return {
    project: prepared.project,
    photoCount: prepared.photos.length,
    skippedPhotos: prepared.skippedPhotos,
    drawingCount: (prepared.drawings || []).length,
    skippedDrawings: prepared.skippedDrawings || 0
  }
}

/** 把备份 .KC 中的全部工程作为新工程追加导入（不删除现有数据） */
export async function importKcBackup(kc) {
  const prepared = prepareBackupImport(kc)
  for (const p of prepared.projects) await saveProject(p)
  for (const ph of prepared.photos) await savePhoto(ph)
  for (const d of prepared.drawings || []) await saveDrawing(d)
  return {
    projectCount: prepared.projects.length,
    photoCount: prepared.photos.length,
    skippedPhotos: prepared.skippedPhotos,
    drawingCount: (prepared.drawings || []).length,
    skippedDrawings: prepared.skippedDrawings || 0
  }
}

/**
 * 生成“全部工程备份” .KC 文件：把所选全部工程及其照片打包成一个 UTF-8 JSON 文本。
 * 用于设置页「导出备份文件」，也可在「导入清单」中直接选择导入。
 */
export function buildBackupKc(projects, photos, drawings = []) {
  const list = (Array.isArray(projects) ? projects : []).filter(Boolean)
  if (!list.length) throw new Error('还没有任何工程可备份')
  const clonedProjects = JSON.parse(JSON.stringify(list)).map(p => {
    if (!Array.isArray(p.singles)) normalizeProject(p)
    delete p.divisions
    if (!Array.isArray(p.singles)) p.singles = []
    return p
  })
  const projectIds = new Set(clonedProjects.map(p => p.id))
  const cleanedPhotos = JSON.parse(JSON.stringify((photos || []).filter(ph => ph && ph.dataUrl && projectIds.has(ph.projectId)))).map(ph => ({
    ...ph,
    thumbnail: ph.thumbnail || ph.dataUrl,
    watermarkText: ph.watermarkText || '',
    note: ph.note || '',
    createdAt: Number(ph.createdAt) || Date.now()
  }))
  const cleanedDrawings = JSON.parse(JSON.stringify((drawings || []).filter(d => d && d.data && projectIds.has(d.projectId)))).map(d => ({
    ...d,
    singleId: d.singleId || '',
    name: d.name || '图纸',
    ext: d.ext || 'dwg',
    mime: d.mime || 'image/vnd.dwg',
    version: d.version || '',
    versionCode: d.versionCode || '',
    format: d.format || 'DWG 图纸',
    size: Number(d.size) || 0,
    importedAt: Number(d.importedAt) || Date.now()
  }))
  const now = Date.now()
  const kc = {
    format: KC_FORMAT,
    version: 2,
    app: '清单相机',
    kind: 'backup',
    exportedAt: new Date(now).toISOString(),
    scope: { type: 'backup', label: `全部工程备份（${clonedProjects.length} 个工程）` },
    projects: clonedProjects,
    photos: cleanedPhotos,
    drawings: cleanedDrawings
  }
  const fileName = `清单相机_全部工程备份_${formatDateTime(now)}.kc`
  return {
    fileName,
    text: JSON.stringify(kc),
    projectCount: clonedProjects.length,
    photoCount: cleanedPhotos.length,
    drawingCount: cleanedDrawings.length,
    exportedAt: now
  }
}

/**
 * 恢复备份：用备份 .KC 覆盖当前全部工程与照片（水印等设置不变）。
 * 返回 { projectCount, photoCount, skippedPhotos }
 */
export async function restoreBackupKc(kc) {
  const prepared = prepareBackupImport(kc)
  await replaceProjectsAndPhotos(prepared.projects, prepared.photos, prepared.drawings || [])
  return {
    projectCount: prepared.projects.length,
    photoCount: prepared.photos.length,
    skippedPhotos: prepared.skippedPhotos,
    drawingCount: (prepared.drawings || []).length,
    skippedDrawings: prepared.skippedDrawings || 0
  }
}

/**
 * 把多个同项目 .KC 文件合并为一个工程并写入数据库。
 * kcs: 已由 parseKcText 解析的单个工程 .KC 数组（不含 backup 型）。
 * options: { projectName? } —— 合并后工程名称。
 * 返回 { project, ...stats }。
 */
export async function importMergedKc(kcs, options = {}) {
  const prepared = mergeKcProjects(kcs, options)
  await saveProject(prepared.project)
  for (const p of prepared.photos) await savePhoto(p)
  for (const d of prepared.drawings || []) await saveDrawing(d)
  return { project: prepared.project, ...prepared.stats }
}

/**
 * 写入缓存并调起系统分享（QQ / 微信 / 文件管理等）；浏览器环境则直接下载。
 * options: { fileName, bytes?, text?, mimeType, title }
 */
export async function saveAndShareExport({ fileName, bytes, text, mimeType, title }) {
  const rawName = String(fileName || 'export.bin')
  const extMatch = rawName.match(/\.(zip|kc)$/i)
  const ext = extMatch ? extMatch[0].toLowerCase() : ''
  const base = ext ? rawName.slice(0, -ext.length) : rawName
  const finalName = sanitizeName(base, '导出文件', 60) + ext

  if (!isNative || !(window.GcNative && typeof window.GcNative.shareFile === 'function')) {
    // 浏览器调试：直接下载
    const blob = new Blob([text != null ? text : bytes], { type: mimeType || 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = finalName
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 8000)
    return { shared: false, fileName: finalName }
  }

  // 鸿蒙端：经同源 POST 落盘到沙箱拿真实 file:// URI（无 Capacitor 原生 Filesystem）
  let uri
  if (isHarmonyRuntime()) {
    const payload = text != null ? new TextEncoder().encode(text)
      : (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []))
    uri = await writeHarmonyExportFile(finalName, payload)
  } else {
    const relPath = `export/${Date.now()}/${finalName}`
    let res
    if (text != null) {
      res = await Filesystem.writeFile({
        path: relPath,
        data: text,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        recursive: true
      })
    } else {
      res = await Filesystem.writeFile({
        path: relPath,
        data: bytesToBase64(bytes),
        directory: Directory.Cache,
        recursive: true
      })
    }
    uri = res && res.uri
  }
  if (!uri) throw new Error('写入导出文件失败')
  await shareFileNative(uri, mimeType || 'application/octet-stream', title || '分享文件')
  return { shared: true, fileName: finalName, uri }
}
