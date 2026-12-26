/**
 * 图纸解析转换（DWG / DXF → UTF-8 DXF）
 * - 优先在独立 Worker（dwg.worker.js，Vite 打包，无外部脚本依赖）中执行，避免大图纸卡住界面；
 * - Worker 不可用 / 加载失败时自动退回主线程解析（由调用方通过 onFallback 更新状态文案）。
 * 被 CadViewerView（打开图纸）与 drawingDxf（导入预转换 / 缓存）共用。
 */

export function timeoutFor(sizeBytes) {
  const mb = Math.max(1, Math.ceil((Number(sizeBytes) || 0) / (1024 * 1024)))
  return Math.min(300000, Math.max(60000, 20000 + mb * 4000))
}

/**
 * 在独立 Worker 中执行 DWG/DXF → DXF 转换。
 * 注意：buffer 通过结构化克隆传入（不转移所有权），保留主线程副本，
 * 这样 Worker 脚本加载失败时仍可在主线程兜底解析。
 */
export function convertInWorker(kind, buffer, timeoutMs) {
  return new Promise((resolve, reject) => {
    let worker
    try {
      worker = new Worker(new URL('../workers/dwg.worker.js', import.meta.url))
    } catch (e) {
      const err = new Error('Worker 不可用')
      err.workerFailed = true
      reject(err)
      return
    }
    const id = 'c' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
    let done = false
    const finish = (fn, arg) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { worker.terminate() } catch (e) { /* ignore */ }
      fn(arg)
    }
    const timer = setTimeout(() => {
      finish(reject, new Error('图纸解析超时，文件可能过大或过于复杂，请改用外部 CAD 应用打开'))
    }, timeoutMs)
    worker.onmessage = (ev) => {
      const msg = ev.data || {}
      if (msg.id !== id) return
      if (msg.ok && msg.buffer) finish(resolve, msg.buffer)
      else finish(reject, new Error(msg.error || '图纸解析失败'))
    }
    worker.onerror = () => {
      const err = new Error('Worker 不可用')
      err.workerFailed = true
      finish(reject, err)
    }
    worker.onmessageerror = () => {
      const err = new Error('Worker 不可用')
      err.workerFailed = true
      finish(reject, err)
    }
    try {
      worker.postMessage({ id, kind, buffer })
    } catch (e) {
      const err = new Error('Worker 不可用')
      err.workerFailed = true
      finish(reject, err)
    }
  })
}

/** 转换图纸：Worker 优先，失败（Worker 不可用）时退回主线程 */
export async function convertDrawing(kind, buffer, timeoutMs, onFallback) {
  try {
    return await convertInWorker(kind, buffer, timeoutMs)
  } catch (e) {
    if (e && e.workerFailed) {
      if (typeof onFallback === 'function') {
        try { onFallback() } catch (err) { /* ignore */ }
      }
      await new Promise(r => setTimeout(r, 30))
      const mod = await import('./dwgConverter')
      return kind === 'dxf' ? mod.convertDxfBuffer(buffer) : mod.convertDwgBuffer(buffer)
    }
    throw e
  }
}
