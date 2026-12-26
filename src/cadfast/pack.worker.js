/**
 * 几何包生成 Worker（3.0 起：LibreDWG wasm 解析，替代 acad-ts；4.1：wasm 由主线程预加载）
 *
 * 在独立线程中用 LibreDWG（GPL-3，编译为 wasm）解析 DWG / DXF，经 adaptDoc 转成
 * acad-ts-like 文档后由 pack.js 摊平为紧凑几何包（GCPF）。
 *
 * 4.1 重要修复：Capacitor 的 WebViewClient 在部分 Android 版本不拦截 Worker 内部的
 * fetch 请求，导致 Worker 里 fetch '/wasm/libredwg-web.wasm' 拿到空响应，
 * WebAssembly.instantiate 报 "BufferSource argument is empty"。
 * 现改为：主线程预加载 wasm ArrayBuffer 通过 postMessage 传给本 Worker，
 * Worker patch self.fetch 拦截 wasm 请求返回缓存，彻底绕过 Capacitor 拦截限制。
 *
 * 消息协议：
 *   入：{ id, kind: 'dwg' | 'dxf', buffer: ArrayBuffer, wasm?: ArrayBuffer }
 *   出：{ id, type: 'progress', stage, ratio } 多次；最后 { id, ok: true, buffer } 或 { id, ok: false, error }
 */
import '../workers/workerPolyfills'
import { Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web'
import { buildPack } from './pack'
import { adaptDoc } from './libredwgDoc'
import { friendlyError } from '../utils/dwgConverter'

let _libredwg = null
let _wasmU8 = null // 主线程传入的 wasm 二进制缓存

/** patch self.fetch：拦截 libredwg-web.wasm 请求返回缓存，绕过 Capacitor 不拦截 Worker fetch 的限制 */
function installFetchPatch() {
  if (self.__gcWasmFetchPatched) return
  const originalFetch = self.fetch
  self.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || ''
      if (_wasmU8 && /libredwg-web\.wasm(\?|$)/.test(url)) {
        // 返回缓存的 wasm 副本（Response 会消费 buffer，这里复制避免被转移）
        const copy = _wasmU8.slice()
        return Promise.resolve(new Response(copy, {
          status: 200,
          headers: { 'Content-Type': 'application/wasm' }
        }))
      }
    } catch (e) { /* fallthrough */ }
    return originalFetch.call(self, input, init)
  }
  self.__gcWasmFetchPatched = true
}

async function getLibreDwg() {
  if (!_libredwg) {
    installFetchPatch()
    // 仍传 '/wasm/' 作为 locateFile 基路径（fetch 被 patch 后会命中缓存）；
    // 即使主线程没传 wasm（旧调用方），patch 不生效时也会尝试真实 fetch 兜底
    _libredwg = await LibreDwg.create('/wasm/')
  }
  return _libredwg
}

self.onmessage = async (ev) => {
  const data = ev.data || {}
  const id = data.id
  const progress = (stage, ratio) => {
    try { self.postMessage({ id, type: 'progress', stage, ratio }) } catch (e) { /* ignore */ }
  }
  try {
    // 主线程传入的 wasm 二进制（优先用，避免 Worker fetch 被 Capacitor 忽略）
    if (data.wasm && data.wasm.byteLength) {
      _wasmU8 = new Uint8Array(data.wasm)
    }
    if (!data.buffer || !data.buffer.byteLength) throw new Error('图纸文件内容为空')
    const libredwg = await getLibreDwg()
    const kind = data.kind === 'dxf' ? Dwg_File_Type.DXF : Dwg_File_Type.DWG
    const dwg = libredwg.dwg_read_data(data.buffer, kind)
    progress('parse', 1)
    const db = libredwg.convert(dwg)
    try { libredwg.dwg_free(dwg) } catch (e) { /* ignore */ }
    const doc = adaptDoc(db)
    const out = buildPack(doc, { onProgress: progress })
    self.postMessage({ id, ok: true, buffer: out.buffer }, [out.buffer])
  } catch (e) {
    self.postMessage({ id, ok: false, error: friendlyError(e, '').message })
  }
}
