/**
 * 几何包生成的主线程兜底（Worker 不可用时使用；解析期间界面会短暂停顿）
 * 3.0 起：LibreDWG wasm 解析，替代 acad-ts。
 * 4.1：主线程也用 wasmLoader 预加载 wasm 并 patch fetch，确保万无一失。
 */
import { friendlyError } from '../utils/dwgConverter'
import { loadWasmBytes } from '../utils/wasmLoader'

let _libredwg = null
let _fetchPatched = false

/** 主线程 patch fetch（保险措施，正常情况下 Capacitor 会拦截主线程请求） */
function patchFetch(u8) {
  if (_fetchPatched || !u8) return
  const originalFetch = window.fetch
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (/libredwg-web\.wasm(\?|$)/.test(url)) {
        const copy = u8.slice()
        return Promise.resolve(new Response(copy, {
          status: 200,
          headers: { 'Content-Type': 'application/wasm' }
        }))
      }
    } catch (e) { /* fallthrough */ }
    return originalFetch.call(window, input, init)
  }
  _fetchPatched = true
}

async function getLibreDwg() {
  if (!_libredwg) {
    // 预加载 wasm（主线程 fetch 会被 Capacitor 正常拦截），patch fetch 兜底
    try {
      const u8 = await loadWasmBytes()
      patchFetch(u8)
    } catch (e) { /* 预加载失败时仍尝试让 LibreDwg 自己 fetch */ }
    const { LibreDwg } = await import('@mlightcad/libredwg-web')
    _libredwg = await LibreDwg.create('/wasm/')
  }
  return _libredwg
}

export async function buildPackOnMain(kind, buffer, onProgress) {
  const { Dwg_File_Type } = await import('@mlightcad/libredwg-web')
  const { buildPack } = await import('./pack')
  const { adaptDoc } = await import('./libredwgDoc')
  const report = (stage, ratio) => { if (onProgress) { try { onProgress(stage, ratio) } catch (e) { /* ignore */ } } }
  const libredwg = await getLibreDwg()
  let dwg, db
  try {
    const ftype = kind === 'dxf' ? Dwg_File_Type.DXF : Dwg_File_Type.DWG
    dwg = libredwg.dwg_read_data(buffer, ftype)
    db = libredwg.convert(dwg)
  } catch (e) {
    throw friendlyError(e, '')
  } finally {
    try { if (dwg) libredwg.dwg_free(dwg) } catch (e) { /* ignore */ }
  }
  report('parse', 1)
  const doc = adaptDoc(db)
  return buildPack(doc, { onProgress: report }).buffer
}
