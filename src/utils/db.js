import { openDB } from 'idb'

const DB_NAME = 'EngineeringCameraDB'
const DB_VERSION = 4
let dbPromise = null

function getDB() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          const store = db.createObjectStore('projects', { keyPath: 'id' })
          store.createIndex('createdAt', 'createdAt')
        }
        if (!db.objectStoreNames.contains('photos')) {
          const store = db.createObjectStore('photos', { keyPath: 'id' })
          store.createIndex('projectId', 'projectId')
          store.createIndex('itemId', 'itemId')
          store.createIndex('createdAt', 'createdAt')
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' })
        }
        // v2：图纸（DWG/DXF）元数据与文件内容分表存储，列表查询不加载大文件
        if (!db.objectStoreNames.contains('drawings')) {
          const ds = db.createObjectStore('drawings', { keyPath: 'id' })
          ds.createIndex('projectId', 'projectId')
          ds.createIndex('singleId', 'singleId')
          ds.createIndex('importedAt', 'importedAt')
        }
        if (!db.objectStoreNames.contains('drawingFiles')) {
          db.createObjectStore('drawingFiles', { keyPath: 'id' })
        }
        // v4：图纸的紧凑几何包缓存（查看器直接绘制的数据，派生数据，可按需清理 / 淘汰）
        // v3 的 DXF 文本缓存体积为原图数倍，自 2.0 起废弃，升级时删除
        if (db.objectStoreNames.contains('drawingDxfs')) db.deleteObjectStore('drawingDxfs')
        if (!db.objectStoreNames.contains('drawingPacks')) {
          const pk = db.createObjectStore('drawingPacks', { keyPath: 'hash' })
          pk.createIndex('createdAt', 'createdAt')
        }
      }
    })
  }
  return dbPromise
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9)
}

// ---- 工程 ----
/**
 * 兼容旧数据结构并把层级数组补全：
 * 旧版 project.divisions(单位工程) → project.singles(单项工程) → units → sections → items。
 * 同时修复新建/历史数据可能缺少 units / sections / items 数组导致页面渲染报错或空白的隐患。
 */
export function normalizeProject(p) {
  if (!p) return p
  if (!Array.isArray(p.singles)) {
    const singles = []
    const byName = new Map()
    const oldDivisions = Array.isArray(p.divisions) ? p.divisions : []
    for (const d of oldDivisions) {
      const sname = (d.singleName || '').trim() || p.name || '单项工程'
      let sp = byName.get(sname)
      if (!sp) {
        sp = { id: uid(), code: '', name: sname, units: [] }
        byName.set(sname, sp)
        singles.push(sp)
      }
      const unit = {
        id: d.id || uid(),
        code: d.code || '',
        name: d.name || '单位工程',
        sections: []
      }
      for (const s of d.sections || []) {
        unit.sections.push({
          id: s.id || uid(),
          code: s.code || '',
          name: s.name || '',
          items: (s.items || []).map(it => ({ ...it, id: it.id || uid() }))
        })
      }
      if (!unit.sections.length && Array.isArray(d.items) && d.items.length) {
        unit.sections.push({
          id: uid(), code: '', name: '',
          items: d.items.map(it => ({ ...it, id: it.id || uid() }))
        })
      }
      sp.units.push(unit)
    }
    p.singles = singles
  }
  delete p.divisions
  const projName = String(p.name || '').trim()
  p.singles = (p.singles || []).map(sp => ({
    ...sp,
    id: sp.id || uid(),
    code: sp.code || '',
    name: sp.name || '',
    units: (sp.units || []).map(u => {
      const sections = (u.sections || []).map(s => ({
        ...s,
        id: s.id || uid(),
        code: s.code || '',
        name: s.name || '',
        items: (s.items || []).map(it => ({ ...it, id: it.id || uid() }))
      }))
      // 措施项目子分部：parentId 必须指向本单位工程内存在的父分部，否则降级为普通分部（避免悬空父级）
      const sectionIds = new Set(sections.map(s => s.id))
      for (const s of sections) {
        if (s.parentId && !sectionIds.has(s.parentId)) delete s.parentId
        if (s.parentId === s.id) delete s.parentId
      }
      // 单位工程没有分部分项或只有一个分部分项时：分部分项无名称则跟随项目名称
      if (sections.length === 1 && !sections[0].name) {
        sections[0].name = projName || u.name || '分部分项工程'
      }
      return {
        ...u,
        id: u.id || uid(),
        code: u.code || '',
        name: u.name || '',
        sections
      }
    })
  }))
  return p
}

/** 深拷贝为纯 JSON 数据，剥离 Vue 响应式 Proxy（IndexedDB 结构化克隆不支持 Proxy） */
function toPlain(value) {
  if (value === undefined) return null
  return JSON.parse(JSON.stringify(value))
}

export async function getAllProjects() {
  const db = await getDB()
  const list = await db.getAllFromIndex('projects', 'createdAt')
  return list.reverse().map(p => normalizeProject(p))
}

export async function getProject(id) {
  const db = await getDB()
  const p = await db.get('projects', id)
  if (!p) return p
  const needMigrate = !Array.isArray(p.singles)
  const migrated = normalizeProject(p)
  if (needMigrate) {
    try { await db.put('projects', migrated) } catch (e) { /* ignore */ }
  }
  return migrated
}

export async function saveProject(project) {
  const db = await getDB()
  // 必须转为纯对象再写入：Pinia/Vue 响应式对象是 Proxy，IndexedDB put 会抛 DataCloneError
  const plain = toPlain(project)
  plain.updatedAt = Date.now()
  project.updatedAt = plain.updatedAt
  return db.put('projects', plain)
}

export async function deleteProject(id) {
  const db = await getDB()
  const photos = await db.getAllFromIndex('photos', 'projectId', id)
  const drawings = await db.getAllFromIndex('drawings', 'projectId', id)
  const tx = db.transaction(['projects', 'photos', 'drawings', 'drawingFiles', 'drawingPacks'], 'readwrite')
  await tx.objectStore('projects').delete(id)
  for (const p of photos) await tx.objectStore('photos').delete(p.id)
  for (const d of drawings) {
    await tx.objectStore('drawings').delete(d.id)
    await tx.objectStore('drawingFiles').delete(d.id)
    if (d.packHash) await tx.objectStore('drawingPacks').delete(d.packHash)
  }
  await tx.done
}

// ---- 照片 ----
export async function savePhoto(photo) {
  const db = await getDB()
  return db.put('photos', toPlain(photo))
}

export async function getPhotosByProject(projectId) {
  const db = await getDB()
  const list = await db.getAllFromIndex('photos', 'projectId', projectId)
  return list.sort((a, b) => b.createdAt - a.createdAt)
}

export async function getPhotosByItem(itemId) {
  const db = await getDB()
  const list = await db.getAllFromIndex('photos', 'itemId', itemId)
  return list.sort((a, b) => b.createdAt - a.createdAt)
}

export async function getAllPhotos() {
  const db = await getDB()
  const list = await db.getAll('photos')
  return list.sort((a, b) => b.createdAt - a.createdAt)
}

export async function deletePhoto(id) {
  const db = await getDB()
  return db.delete('photos', id)
}

// ---- 设置 ----
export async function getSetting(key, defaultValue) {
  const db = await getDB()
  const row = await db.get('settings', key)
  return row ? row.value : defaultValue
}

export async function setSetting(key, value) {
  const db = await getDB()
  return db.put('settings', { key, value: toPlain(value) })
}

// ---- 导入导出 ----
export async function exportAllData() {
  const db = await getDB()
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: await db.getAll('projects'),
    photos: await db.getAll('photos'),
    settings: await db.getAll('settings')
  }
}

export async function importAllData(data) {
  const db = await getDB()
  const tx = db.transaction(['projects', 'photos', 'settings'], 'readwrite')
  for (const p of data.projects || []) await tx.objectStore('projects').put(p)
  for (const p of data.photos || []) await tx.objectStore('photos').put(p)
  for (const s of data.settings || []) await tx.objectStore('settings').put(s)
  await tx.done
}

/** 用给定工程/照片/图纸整体替换现有数据（水印等设置保持不变，用于「从备份恢复」及旧版备份清空图纸） */
export async function replaceProjectsAndPhotos(projects, photos, drawings = []) {
  const db = await getDB()
  const tx = db.transaction(['projects', 'photos', 'drawings', 'drawingFiles', 'drawingPacks'], 'readwrite')
  const projectStore = tx.objectStore('projects')
  const photoStore = tx.objectStore('photos')
  const drawingStore = tx.objectStore('drawings')
  const drawingFileStore = tx.objectStore('drawingFiles')
  await projectStore.clear()
  await photoStore.clear()
  await drawingStore.clear()
  await drawingFileStore.clear()
  await tx.objectStore('drawingPacks').clear()
  for (const p of projects || []) await projectStore.put(toPlain(p))
  for (const ph of photos || []) await photoStore.put(toPlain(ph))
  for (const d of drawings || []) {
    const plain = toPlain(d) || {}
    const raw = plain.data
    delete plain.data
    if (!plain.id) continue
    if (!plain.singleId) plain.singleId = ''
    if (!plain.unitId) plain.unitId = ''
    // 兼容旧备份：由单值归属补齐层级索引
    if (!Array.isArray(plain.singleIds)) plain.singleIds = plain.singleId ? [plain.singleId] : []
    if (!Array.isArray(plain.unitIds)) plain.unitIds = plain.unitId ? [plain.unitId] : []
    await drawingStore.put(plain)
    await drawingFileStore.put({ id: plain.id, buffer: drawingDataToBuffer(raw) })
  }
  await tx.done
}

// ---- 图纸文件内容编解码（大文件分块，降低内存峰值） ----
/** base64 字符串 → ArrayBuffer（按 4 字符对齐分块解码） */
export function base64ToArrayBuffer(base64) {
  const s = String(base64 || '').replace(/\s+/g, '')
  if (!s) return new ArrayBuffer(0)
  let pad = 0
  if (s.length >= 2 && s.charCodeAt(s.length - 1) === 61) pad++
  if (s.length >= 2 && s.charCodeAt(s.length - 2) === 61) pad++
  const outLen = Math.max(0, ((s.length * 3) >> 2) - pad)
  const out = new Uint8Array(outLen)
  const CHUNK = 4 * 1024 * 1024 // 4M 个 base64 字符（4 的倍数）
  let offset = 0
  for (let start = 0; start < s.length; start += CHUNK) {
    const end = Math.min(s.length, start + CHUNK)
    let bin
    try {
      bin = atob(s.slice(start, end))
    } catch (e) {
      throw new Error('图纸数据已损坏，无法解码')
    }
    for (let i = 0; i < bin.length && offset < outLen; i++) out[offset++] = bin.charCodeAt(i)
  }
  return offset === outLen ? out.buffer : out.buffer.slice(0, offset)
}

/** ArrayBuffer / Uint8Array → base64（分块编码，单块长度为 3 的倍数以保证拼接有效） */
export function arrayBufferToBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0)
  if (!bytes.length) return ''
  const CHUNK = 3 * 8192
  let result = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + CHUNK))
    let bin
    try {
      bin = String.fromCharCode.apply(null, sub)
    } catch (e) {
      bin = ''
      for (let j = 0; j < sub.length; j++) bin += String.fromCharCode(sub[j])
    }
    result += btoa(bin)
  }
  return result
}

function drawingDataToBuffer(raw) {
  if (raw == null) return new ArrayBuffer(0)
  if (raw instanceof ArrayBuffer) return raw
  if (ArrayBuffer.isView(raw)) {
    return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  }
  return base64ToArrayBuffer(String(raw))
}

// ---- 图纸（DWG / DXF） ----
function sortDrawings(list) {
  return (list || []).sort((a, b) => (Number(b.importedAt) || 0) - (Number(a.importedAt) || 0))
}

/**
 * 保存一张图纸：meta 写入 drawings，文件内容写入 drawingFiles。
 * data 可为 ArrayBuffer（推荐的原始字节存储）或 base64 字符串（KC 导入 / 备份恢复场景）；
 * meta 携带的 data 字段同样会拆到 drawingFiles，不留在元数据里。
 */
export async function saveDrawing(meta, data) {
  const db = await getDB()
  const plain = toPlain(meta) || {}
  const raw = data != null ? data : plain.data
  delete plain.data
  if (!plain.id) plain.id = uid()
  if (!plain.singleId) plain.singleId = ''
  if (!plain.unitId) plain.unitId = ''
  // 跨层级引用索引：singleIds / unitIds 记录本图纸在哪些单项/单位工程的图纸列表中可见。
  // 导入时即把原归属层级写入索引，保证「低层级导入 → 所有高层级同步更新」。
  if (!Array.isArray(plain.singleIds)) plain.singleIds = []
  if (!Array.isArray(plain.unitIds)) plain.unitIds = []
  if (plain.singleId && !plain.singleIds.includes(plain.singleId)) plain.singleIds.push(plain.singleId)
  if (plain.unitId && !plain.unitIds.includes(plain.unitId)) plain.unitIds.push(plain.unitId)
  if (!plain.importedAt) plain.importedAt = Date.now()
  const buffer = drawingDataToBuffer(raw)
  const tx = db.transaction(['drawings', 'drawingFiles'], 'readwrite')
  await tx.objectStore('drawings').put(plain)
  // 新数据直接以 ArrayBuffer 存入 IndexedDB：比 base64 省约 1/4 空间，读取时无需解码
  await tx.objectStore('drawingFiles').put({ id: plain.id, buffer })
  await tx.done
  return plain
}

/** 读取图纸原始字节（ArrayBuffer）；兼容旧版 base64 存储 */
export async function getDrawingBuffer(id) {
  const db = await getDB()
  const row = await db.get('drawingFiles', id)
  if (!row) return null
  if (row.buffer instanceof ArrayBuffer) return row.buffer
  if (row.buffer && row.buffer.buffer instanceof ArrayBuffer) {
    return row.buffer.buffer.slice(row.buffer.byteOffset || 0, (row.buffer.byteOffset || 0) + (row.buffer.byteLength || 0))
  }
  if (row.data) return base64ToArrayBuffer(row.data)
  return null
}

/** 读取图纸 base64 内容（用于 .KC / 备份导出、写入系统缓存等）；兼容新旧两种存储 */
export async function getDrawingData(id) {
  const db = await getDB()
  const row = await db.get('drawingFiles', id)
  if (!row) return ''
  if (row.data) return row.data
  if (row.buffer instanceof ArrayBuffer) return arrayBufferToBase64(row.buffer)
  return ''
}

/** 工程级图纸（singleId 为空，归属于整个工程） */
export async function getProjectDrawings(projectId) {
  const db = await getDB()
  const list = await db.getAllFromIndex('drawings', 'projectId', projectId)
  return sortDrawings(list.filter(d => !d.singleId))
}

/**
 * 单项工程可见图纸：
 * - 归属本单项工程的图纸（singleId 命中，含其下各单位工程导入的图纸）
 * - 被引用进本单项工程列表的高层级图纸（singleIds 索引命中）
 * 兼容旧数据：singleIds 缺失时退回 singleId 单值判断。
 */
export async function getSingleDrawings(singleId) {
  if (!singleId) return []
  const db = await getDB()
  const all = await db.getAll('drawings')
  return sortDrawings(all.filter(d => {
    if (Array.isArray(d.singleIds)) return d.singleIds.includes(singleId)
    return d.singleId === singleId
  }))
}

/**
 * 单位工程可见图纸：
 * - 归属本单位工程的图纸（unitId，含导入时写入的 unitIds 索引）
 * - 被引用进本单位工程列表的高层级图纸（unitIds 索引命中）
 * 兼容旧数据：unitIds 缺失时退回 unitId 单值判断。
 */
export async function getUnitDrawings(unitId) {
  if (!unitId) return []
  const db = await getDB()
  const all = await db.getAll('drawings')
  return sortDrawings(all.filter(d => {
    if (Array.isArray(d.unitIds)) return d.unitIds.includes(unitId)
    return d.unitId === unitId
  }))
}

/** 判断某图纸在指定层级是否可见（供引用候选去重） */
export function isDrawingVisibleAt(d, scope = {}) {
  if (!d) return false
  if (scope.unitId) {
    const raw = Array.isArray(d.unitIds) ? d.unitIds : (d.unitId ? [d.unitId] : [])
    return raw.includes(scope.unitId)
  }
  if (scope.singleId) {
    const raw = Array.isArray(d.singleIds) ? d.singleIds : (d.singleId ? [d.singleId] : [])
    return raw.includes(scope.singleId)
  }
  return true
}

/** 读取图纸元数据（不读文件内容），供引用 / 取消引用更新索引 */
export async function getDrawingMeta(id) {
  if (!id) return null
  const db = await getDB()
  return (await db.get('drawings', id)) || null
}

/**
 * 更新某图纸的层级可见索引（只改 meta，不触碰文件内容）。
 * add: 要加入的层级范围；remove: 要移除的层级范围。
 */
export async function updateDrawingScopeIndex(id, { add = null, remove = null } = {}) {
  if (!id) return null
  const db = await getDB()
  const row = await db.get('drawings', id)
  if (!row) return null
  if (!Array.isArray(row.singleIds)) row.singleIds = row.singleId ? [row.singleId] : []
  if (!Array.isArray(row.unitIds)) row.unitIds = row.unitId ? [row.unitId] : []
  for (const key of ['singleId', 'unitId']) {
    const ids = key === 'singleId' ? row.singleIds : row.unitIds
    const addId = add && add[key]
    const removeId = remove && remove[key]
    if (addId && !ids.includes(addId)) ids.push(addId)
    if (removeId) {
      const i = ids.indexOf(removeId)
      if (i >= 0) ids.splice(i, 1)
    }
  }
  await db.put('drawings', row)
  return row
}

export async function getDrawingsByProjectAll(projectId) {
  const db = await getDB()
  const list = await db.getAllFromIndex('drawings', 'projectId', projectId)
  return sortDrawings(list)
}

export async function getAllDrawings() {
  const db = await getDB()
  return sortDrawings(await db.getAll('drawings'))
}

/** 读取工程全部图纸（含 base64 文件内容），用于 .KC 导出 */
export async function getDrawingsWithDataByProject(projectId) {
  const db = await getDB()
  const list = await getDrawingsByProjectAll(projectId)
  const out = []
  for (const d of list) {
    const data = await getDrawingData(d.id)
    if (data) out.push({ ...d, data })
  }
  return out
}

/** 读取全部图纸（含 base64 文件内容），用于「导出备份文件」 */
export async function getAllDrawingsWithData() {
  const db = await getDB()
  const list = await db.getAll('drawings')
  const out = []
  for (const d of list) {
    const data = await getDrawingData(d.id)
    if (data) out.push({ ...d, data })
  }
  return out
}

// ---- 图纸几何包缓存（查看器绘制数据，按原始字节 hash 索引） ----
const PACK_CACHE_MAX_ENTRIES = 3 // 手机上至少保留最近 3 张图的几何包（另有总容量上限，见 PACK_CACHE_MAX_BYTES）
export const PACK_CACHE_MAX_BYTES = 512 * 1024 * 1024 // 几何包缓存总容量上限 512MB

/** 读取已缓存的几何包记录 { hash, blob, size, kind, createdAt }（按原始字节 hash） */
export async function getDrawingPack(hash) {
  if (!hash) return null
  const db = await getDB()
  try {
    return (await db.get('drawingPacks', hash)) || null
  } catch (e) {
    return null
  }
}

/**
 * 保存几何包，并按“数量 + 总容量”做 LRU 淘汰（至少保留最近 3 条，总量不超过 PACK_CACHE_MAX_BYTES）。
 * 淘汰时用 key cursor 只取主键，避免把其余大对象读进内存。
 */
export async function saveDrawingPack(entry) {
  if (!entry || !entry.hash) return
  const db = await getDB()
  await db.put('drawingPacks', entry)
  try {
    const count = await db.count('drawingPacks')
    if (count > PACK_CACHE_MAX_ENTRIES) {
      const tx = db.transaction('drawingPacks', 'readwrite')
      const index = tx.store.index('createdAt')
      let remain = count - PACK_CACHE_MAX_ENTRIES
      let cursor = await index.openKeyCursor()
      while (cursor && remain > 0) {
        const pk = cursor.primaryKey
        cursor = await cursor.continue()
        // 跳过刚写入的这一条（createdAt 相同或最大时可能排最后）
        if (pk === entry.hash) continue
        await tx.store.delete(pk)
        remain--
      }
      await tx.done
    }
    if (count > PACK_CACHE_MAX_ENTRIES) {
      // 总容量淘汰：按时间从旧到新删除，直到总量低于上限（至少保留 PACK_CACHE_MAX_ENTRIES 条）
      const tx = db.transaction('drawingPacks', 'readwrite')
      const index = tx.store.index('createdAt')
      let total = 0
      let keep = 0
      let cursor = await index.openCursor()
      const sizes = []
      while (cursor) {
        sizes.push({ pk: cursor.primaryKey, size: (cursor.value && cursor.value.size) || 0 })
        total += sizes[sizes.length - 1].size
        cursor = await cursor.continue()
      }
      let removed = 0
      for (let i = 0; i < sizes.length && total > PACK_CACHE_MAX_BYTES && sizes.length - removed > PACK_CACHE_MAX_ENTRIES; i++) {
        total -= sizes[i].size
        await tx.store.delete(sizes[i].pk)
        removed++
        keep++
      }
      await tx.done
    }
  } catch (e) { /* 淘汰失败不影响使用 */ }
}

/** 在图纸元数据上记录其几何包对应的原始字节 hash，删除图纸时据此级联清理缓存 */
export async function setDrawingPackHash(id, hash) {
  if (!id || !hash) return
  const db = await getDB()
  try {
    const row = await db.get('drawings', id)
    if (row && row.packHash !== hash) {
      row.packHash = hash
      await db.put('drawings', row)
    }
  } catch (e) { /* ignore */ }
}

/** 更新图纸缩略图（4.2 E2）；thumb 为 extractThumbnail 返回的紧凑对象 */
export async function setDrawingThumbnail(id, thumb) {
  if (!id) return
  const db = await getDB()
  try {
    const row = await db.get('drawings', id)
    if (row) {
      row.thumb = thumb || null
      await db.put('drawings', row)
    }
  } catch (e) { /* ignore */ }
}

export async function deleteDrawing(id) {
  const db = await getDB()
  let packHash = ''
  try {
    const row = await db.get('drawings', id)
    packHash = (row && row.packHash) || ''
  } catch (e) { /* ignore */ }
  const tx = db.transaction(['drawings', 'drawingFiles', 'drawingPacks'], 'readwrite')
  await tx.objectStore('drawings').delete(id)
  await tx.objectStore('drawingFiles').delete(id)
  if (packHash) await tx.objectStore('drawingPacks').delete(packHash)
  await tx.done
}

/** 删除某单项工程的全部图纸（项目页删除单项工程时级联清理） */
export async function deleteDrawingsBySingle(singleId) {
  if (!singleId) return
  const db = await getDB()
  const list = await db.getAllFromIndex('drawings', 'singleId', singleId)
  if (!list.length) return
  const tx = db.transaction(['drawings', 'drawingFiles', 'drawingPacks'], 'readwrite')
  for (const d of list) {
    await tx.objectStore('drawings').delete(d.id)
    await tx.objectStore('drawingFiles').delete(d.id)
    if (d.packHash) await tx.objectStore('drawingPacks').delete(d.packHash)
  }
  await tx.done
}

// ---- 默认水印配置 ----
export const DEFAULT_WATERMARK = {
  fields: ['projectName', 'divisionName', 'itemName', 'time'],
  customText: '',
  fontSize: 28,
  position: 'bottom',
  color: '#FFFFFF',
  bgColor: 'rgba(0,0,0,0.55)',
  showGps: false,
  includeTimestamp: true
}
