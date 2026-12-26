/**
 * DWG / DXF 转换 Worker（无 GPL 依赖，纯 JS，不依赖网络与 WASM）。
 * 在主线程之外的独立线程中解析图纸，避免大图纸解析时界面卡顿。
 */
import './workerPolyfills'
import { convertDwgBuffer, convertDxfBuffer } from '../utils/dwgConverter'

self.onmessage = (ev) => {
  const data = ev.data || {}
  const id = data.id
  try {
    const out = data.kind === 'dxf'
      ? convertDxfBuffer(data.buffer)
      : convertDwgBuffer(data.buffer)
    self.postMessage({ id, ok: true, buffer: out }, [out])
  } catch (e) {
    self.postMessage({ id, ok: false, error: (e && e.message) || String(e || '图纸解析失败') })
  }
}
