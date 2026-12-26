/**
 * LibreDWG wasm 二进制预加载（主线程）
 *
 * 背景：Capacitor 的 WebViewClient.shouldInterceptRequest 在部分 Android 版本上
 * 不拦截 Web Worker 内部发起的 fetch 请求，导致 Worker 里 fetch '/wasm/libredwg-web.wasm'
 * 拿到空响应体，WebAssembly.instantiate 报 "BufferSource argument is empty"。
 *
 * 解决：在主线程（请求会被 Capacitor 正常拦截）预加载 wasm ArrayBuffer 并缓存，
 * 通过 postMessage transferable 传给 Worker；Worker patch self.fetch 返回该 buffer。
 *
 * wasm 文件位于 public/wasm/（构建后随 dist 部署到 assets/public/wasm/），
 * 主线程以 https://localhost/wasm/libredwg-web.wasm 访问。
 */

let _wasmU8 = null
let _loading = null

/** 预加载 wasm 并返回 Uint8Array（缓存内存，后续调用零开销复用） */
export async function loadWasmBytes() {
  if (_wasmU8) return _wasmU8
  if (_loading) return _loading
  _loading = (async () => {
    // 优先用相对路径（兼容 dev / Capacitor / 静态托管）；
    // Capacitor 下 origin 为 https://localhost，绝对路径 /wasm/ 也可被拦截。
    const candidates = [
      'wasm/libredwg-web.wasm',
      '/wasm/libredwg-web.wasm'
    ]
    let lastErr = null
    for (const url of candidates) {
      try {
        const resp = await fetch(url, { credentials: 'same-origin' })
        if (!resp || !resp.ok) { lastErr = new Error('wasm 请求返回 ' + (resp ? resp.status : '无响应')); continue }
        const ab = await resp.arrayBuffer()
        if (!ab || ab.byteLength < 1024) { lastErr = new Error('wasm 响应体过小：' + (ab ? ab.byteLength : 0)); continue }
        _wasmU8 = new Uint8Array(ab)
        return _wasmU8
      } catch (e) { lastErr = e }
    }
    throw lastErr || new Error('无法加载 LibreDWG wasm 文件')
  })()
  try {
    return await _loading
  } finally {
    _loading = null
  }
}

/** 返回 wasm 的可转移副本（ArrayBuffer），主线程原始数据保留 */
export async function wasmTransferCopy() {
  const u8 = await loadWasmBytes()
  // slice 复制，transfer 副本，主线程 u8 不受影响
  const copy = u8.slice()
  return copy.buffer
}
