/**
 * 图纸几何包的构建与缓存
 * - 以原始图纸字节的 hash 为键，缓存到 IndexedDB `drawingPacks`（Blob，按数量 + 总容量淘汰，见 db.js）
 * - 生成在独立 Worker（cadfast/pack.worker.js）中执行并回报进度；Worker 不可用时自动退回主线程
 * - 同一 hash 正在生成时共享同一个 Promise（导入预转换与立即打开不会重复生成）
 * - 导入后的预转换排队串行执行，进度通过 packState.progress[drawingId] 暴露给列表显示
 */
import { reactive } from 'vue'
import { getDrawingPack, saveDrawingPack, setDrawingPackHash } from './db'
import { wasmTransferCopy } from './wasmLoader'

/** 各图纸的几何包生成进度：drawingId → { stage, ratio } */
export const packState = reactive({ progress: {} })

const handles = new Map() // hash → Blob（只保留句柄，不占字节数组内存）
const inflight = new Map()
let queue = Promise.resolve()

/** 计算原始图纸字节的 hash（FNV-1a + djb2；大文件按步长抽样，末尾 64 字节必参与） */
export function hashDrawingBytes(buffer) {
  const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const len = view.length
  let h1 = 0x811c9dc5
  let h2 = 5381
  const step = len > 8 * 1024 * 1024 ? Math.max(1, Math.floor(len / (4 * 1024 * 1024))) : 1
  for (let i = 0; i < len; i += step) {
    const b = view[i]
    h1 ^= b
    h1 = Math.imul(h1, 0x01000193)
    h2 = (Math.imul(h2, 33) + b) | 0
  }
  for (let i = Math.max(0, len - 64); i < len; i++) {
    const b = view[i]
    h1 ^= b
    h1 = Math.imul(h1, 0x01000193)
    h2 = (Math.imul(h2, 33) + b) | 0
  }
  return `${len.toString(16)}-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`
}

/** 生成几何包的超时时间：随图纸体积增加（50MB 约 7 分钟） */
export function packTimeoutFor(sizeBytes) {
  const mb = Math.max(1, Math.ceil((Number(sizeBytes) || 0) / (1024 * 1024)))
  return Math.min(900000, Math.max(60000, 15000 + mb * 8000))
}

function toBuffer(b) {
  if (!b) return null
  if (b instanceof ArrayBuffer) return b
  if (b.buffer instanceof ArrayBuffer) return b.buffer.slice(b.byteOffset || 0, (b.byteOffset || 0) + (b.byteLength || 0))
  return null
}

// --- 全局单例 Worker：复用 LibreDWG wasm 实例，避免每次打开图纸都 WebAssembly.instantiate ---
// 背景：4.2 真机报 "WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory
// for new instance"。根因是每次 buildInWorker 都 new Worker + LibreDwg.create()，每次都分配
// 新的 wasm 线性内存（可增长，解析大图能涨到上百 MB），多次打开图纸后内存累积 OOM。
// 改为单例 Worker：wasm 只实例化一次，所有图纸复用同一 wasm 实例与线性内存。
let _worker = null
let _workerEnsuring = null
let _wasmState = 'idle' // 'idle' | 'loading' | 'ready'
let _wasmBuf = null
let _wasmLoadingP = null
let _consecutiveTimeouts = 0
let _seq = 0
const _pending = new Map() // id -> { resolve, reject, onProgress, timer }

async function ensureWorker() {
  if (_worker && !_worker._dead) return _worker
  if (_workerEnsuring) return _workerEnsuring
  _workerEnsuring = (async () => {
    const w = new Worker(new URL('../cadfast/pack.worker.js', import.meta.url))
    w._dead = false
    w.onmessage = (ev) => {
      const msg = ev.data || {}
      const p = _pending.get(msg.id)
      if (!p) return
      if (msg.type === 'progress') { if (p.onProgress) p.onProgress(msg.stage, msg.ratio); return }
      clearTimeout(p.timer)
      _pending.delete(msg.id)
      _consecutiveTimeouts = 0
      if (msg.ok && msg.buffer) p.resolve(msg.buffer)
      else p.reject(new Error(msg.error || '图纸解析失败'))
    }
    w.onerror = () => {
      w._dead = true
      _wasmState = 'idle' // Worker 重建后需要重新传 wasm
      _wasmBuf = null
      _wasmLoadingP = null
      for (const [, p] of _pending) {
        clearTimeout(p.timer)
        p.reject(Object.assign(new Error('Worker 不可用'), { workerFailed: true }))
      }
      _pending.clear()
    }
    w.onmessageerror = () => { /* 单条消息错误，不杀 Worker */ }
    _worker = w
    return w
  })()
  try { return await _workerEnsuring } finally { _workerEnsuring = null }
}

/** 首次调用返回 wasm buffer（供 transfer 给 Worker）；并发/后续调用返回 null（Worker 内已缓存） */
async function claimWasmForWorker() {
  if (_wasmState === 'ready') return null
  if (_wasmState === 'loading') { await _wasmLoadingP; return null }
  _wasmState = 'loading'
  _wasmLoadingP = (async () => {
    try { _wasmBuf = await wasmTransferCopy() } catch (e) { _wasmBuf = null }
    _wasmState = 'ready'
    _wasmLoadingP = null
  })()
  await _wasmLoadingP
  const buf = _wasmBuf
  _wasmBuf = null
  return buf
}

/** 在单例 Worker 中生成几何包；Worker 不可用时抛出带 workerFailed 标记的错误。
 *  关键：不 terminate Worker（保留 wasm 实例），超时只清理 pending；连续超时 2 次才重建 Worker。
 *  buffer 不 transfer（结构化克隆拷贝给 Worker），主线程保留副本以便失败重试/主线程兜底。 */
function buildInWorker(kind, buffer, timeoutMs, onProgress) {
  return new Promise((resolve, reject) => {
    const id = 'p' + (++_seq)
    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      const p = _pending.get(id)
      if (p) { clearTimeout(p.timer); _pending.delete(id) }
    }
    const timer = setTimeout(() => {
      cleanup()
      _consecutiveTimeouts++
      // 连续超时 2 次，认为 Worker 卡死，terminate 重建（wasm 实例随之释放，下次重建会重新实例化）
      if (_consecutiveTimeouts >= 2 && _worker && !_worker._dead) {
        try { _worker.terminate() } catch (e) { /* ignore */ }
        _worker._dead = true
        _wasmState = 'idle'
        _wasmBuf = null
        _wasmLoadingP = null
        _consecutiveTimeouts = 0
      }
      reject(new Error('图纸处理超时，文件可能过大或过于复杂，请用外部 CAD 应用打开'))
    }, timeoutMs)
    _pending.set(id, {
      resolve: (v) => { cleanup(); resolve(v) },
      reject: (e) => { cleanup(); reject(e) },
      onProgress, timer
    })

    Promise.resolve().then(async () => {
      if (done) return
      let worker
      try { worker = await ensureWorker() } catch (e) {
        cleanup()
        reject(Object.assign(new Error('Worker 不可用'), { workerFailed: true }))
        return
      }
      if (done) return
      // 只在首次（Worker 刚创建、wasm 未就绪）加载并 transfer wasm；后续复用 Worker 内缓存
      let wasmBuf = null
      try { wasmBuf = await claimWasmForWorker() } catch (e) { /* ignore */ }
      if (done) return
      // buffer 不 transfer：保留主线程副本，Worker 失败可回主线程兜底或重试
      const transfer = []
      if (wasmBuf) transfer.push(wasmBuf)
      try {
        worker.postMessage({ id, kind, buffer, wasm: wasmBuf }, transfer)
      } catch (e) {
        // transfer wasm 失败时退回不 transfer（buffer 走结构化克隆）
        try { worker.postMessage({ id, kind, buffer }) } catch (e2) {
          cleanup()
          reject(Object.assign(new Error('Worker 不可用'), { workerFailed: true }))
        }
      }
    })
  })
}

async function readCached(hash) {
  const h = handles.get(hash)
  if (h) return { blob: h, source: 'mem' }
  try {
    const row = await getDrawingPack(hash)
    if (row && row.blob && row.blob.size === row.size) {
      handles.set(hash, row.blob)
      return { blob: row.blob, source: 'idb' }
    }
  } catch (e) { /* ignore */ }
  return null
}

function setProgress(drawingId, stage, ratio) {
  if (!drawingId) return
  if (stage === null) delete packState.progress[drawingId]
  else packState.progress[drawingId] = { stage, ratio }
}

function build(kind, buffer, timeoutMs, onProgress, onFallback) {
  return buildInWorker(kind, buffer, timeoutMs, onProgress).catch((e) => {
    if (!(e && e.workerFailed)) throw e
    if (onFallback) onFallback()
    return import('../cadfast/packMain').then((m) => buildFallback(m, kind, buffer, onProgress))
  })
}

function buildFallback(mod, kind, buffer, onProgress) {
  // 先让出一帧，保证“兼容模式”提示能绘制出来
  return new Promise((r) => setTimeout(r, 30)).then(() => mod.buildPackOnMain(kind, buffer, onProgress))
}

/**
 * 获取图纸几何包（Blob）：缓存命中直接返回，否则生成并写入缓存。
 * @returns {Promise<{blob: Blob, source: 'mem'|'idb'|'shared'|'build'}>}
 */
export async function getOrBuildPack(raw, kind = 'dwg', options = {}) {
  const { drawingId = '', onProgress, onFallback } = options
  const buffer = toBuffer(raw)
  if (!buffer || !buffer.byteLength) throw new Error('图纸文件数据不存在或已损坏，请重新导入')
  const hash = hashDrawingBytes(buffer)
  const cached = await readCached(hash)
  if (cached) return cached

  const running = inflight.get(hash)
  if (running) return { blob: await running, source: 'shared' }

  const task = (async () => {
    const out = await build(kind, buffer, packTimeoutFor(buffer.byteLength), onProgress, onFallback)
    const blob = new Blob([out], { type: 'application/octet-stream' })
    handles.set(hash, blob)
    try {
      await saveDrawingPack({ hash, blob, size: blob.size, kind, createdAt: Date.now() })
      if (drawingId) await setDrawingPackHash(drawingId, hash)
    } catch (e) { /* 存储空间不足 / 写入失败不影响本次打开 */ }
    return blob
  })()
  inflight.set(hash, task)
  try {
    return { blob: await task, source: 'build' }
  } finally {
    if (inflight.get(hash) === task) inflight.delete(hash)
  }
}

/**
 * 导入后的后台预转换：把几何包提前生成入库，之后打开直接读取。
 * 多个任务排队串行执行，避免同时解析多张大图耗尽内存；失败静默（打开时会重新生成并展示原因）。
 * 4.2 E2：预转换成功后顺便提取缩略图存入 drawings 表，供列表页显示。
 */
export function preconvertPack(raw, kind = 'dwg', drawingId = '') {
  const run = () => getOrBuildPack(raw, kind, {
    drawingId,
    onProgress: (stage, ratio) => setProgress(drawingId, stage, ratio)
  }).then(
    async (res) => {
      setProgress(drawingId, null)
      // E2：提取缩略图存 db（失败静默）
      if (drawingId && res && res.blob) {
        try {
          const { extractThumbnail } = await import('./drawingThumb')
          const { setDrawingThumbnail } = await import('./db')
          const thumb = await extractThumbnail(res.blob)
          if (thumb) await setDrawingThumbnail(drawingId, thumb)
        } catch (e) { /* ignore */ }
      }
    },
    () => setProgress(drawingId, null)
  )
  queue = queue.then(run, run)
  return queue
}
