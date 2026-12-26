/**
 * DWG / DXF → DXF 转换（纯前端离线，MIT 许可）
 *
 * 使用 @node-projects/acad-ts（MIT，ACadSharp 的 TypeScript 移植）解析 DWG，
 * 再用其 DxfWriter 输出 DXF 文本，交给内置 mlightcad 查看器渲染。
 * 相比 GPL 的 LibreDWG WASM：无 GPL 传染风险、无需额外 WASM 资源、启动更快、内存更低。
 *
 * 该模块既可被 dwg.worker.js 引入在独立线程运行，也可由主线程按需动态导入兜底。
 */
import { ACadVersion, DwgReader, DxfReader, DxfWriter } from '@node-projects/acad-ts'

// R2007(AC1021) 起 DXF 统一使用 UTF-8，保证中文文字、图层名不乱码
const TARGET_VERSION = ACadVersion.AC1021

function readHead(bytes) {
  let s = ''
  const n = Math.min(bytes.length, 6)
  for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[i])
  return s.trim()
}

export function friendlyError(e, prefix) {
  const raw = String((e && e.message) || e || '').trim()
  let msg = raw
  if (/password|encrypt/i.test(raw)) {
    msg = '图纸已加密（受密码保护），暂不支持在应用内打开，请用外部 CAD 应用打开'
  } else if (/not a (valid )?dwg|invalid (file|signature|header)|unexpected end|truncated/i.test(raw)) {
    msg = '图纸文件已损坏或不是有效的 DWG 文件'
  } else if (/not supported|unsupported|version/i.test(raw) && /AC10|version|DWG/i.test(raw)) {
    msg = `暂不支持该 DWG 版本：${raw}`
  } else if (/cannot read|is not a function|is not defined|of undefined|of null/i.test(raw)) {
    // 解析器遇到异常数据时抛出的程序错误：对用户来说等同于文件损坏
    msg = '图纸文件已损坏或格式无法识别，请用外部 CAD 应用打开'
  }
  if (!msg) msg = '未知错误'
  if (prefix && !msg.startsWith(prefix)) msg = prefix + msg
  return new Error(msg.length > 160 ? msg.slice(0, 160) + '…' : msg)
}

/** 把 CadDocument 写出为 UTF-8 编码的 DXF 字节（ArrayBuffer） */
function writeDxfBuffer(doc) {
  // 低版本图纸升级到 AC1021，避免旧代码页（GBK 等）在 DXF 里乱码；
  // 按 R2007+ 规范，UTF-8 DXF 的 $DWGCODEPAGE 固定写 ANSI_1252
  try {
    if (doc && doc.header && typeof doc.header.version === 'number' && doc.header.version < TARGET_VERSION) {
      doc.header.version = TARGET_VERSION
      doc.header.codePage = 'ANSI_1252'
    }
  } catch (e) { /* ignore */ }

  const encoder = new TextEncoder()
  const parts = []
  let pending = []
  let pendingLen = 0

  const flush = () => {
    if (!pending.length) return
    const text = pending.join('')
    pending = []
    pendingLen = 0
    if (text) parts.push(encoder.encode(text))
  }

  // 文本流式收集：累积到约 256K 字符再统一编码，避免生成一个超大字符串
  const sink = {
    write(chunk) {
      pending.push(String(chunk))
      pendingLen += chunk.length
      if (pendingLen >= 262144) flush()
    },
    flush,
    close: flush
  }

  DxfWriter.writeToStream(sink, doc, false)
  flush()

  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out.buffer
}

/** DWG 字节 → DXF 字节（UTF-8） */
export function convertDwgBuffer(input) {
  const buffer = input instanceof ArrayBuffer
    ? input
    : (input && input.buffer instanceof ArrayBuffer
      ? input.buffer.slice(input.byteOffset || 0, (input.byteOffset || 0) + (input.byteLength || 0))
      : null)
  if (!buffer || buffer.byteLength < 6) throw new Error('图纸文件内容为空或已损坏')
  const bytes = new Uint8Array(buffer)
  const head = readHead(bytes)
  if (/^AC10/.test(head)) {
    const old = ['AC1002', 'AC1003', 'AC1004', 'AC1006']
    if (old.includes(head)) {
      throw new Error(`暂不支持 ${head}（AutoCAD R10 及更早版本）的 DWG 图纸，请用外部 CAD 应用打开`)
    }
  }

  let doc
  try {
    doc = DwgReader.readFromStream(buffer, () => {})
  } catch (e) {
    throw friendlyError(e, 'DWG 解析失败：')
  }
  if (!doc) throw new Error('DWG 解析失败：未能读取图纸数据')

  try {
    return writeDxfBuffer(doc)
  } catch (e) {
    throw friendlyError(e, 'DWG 转换失败：')
  }
}

/** DXF 字节 → 规范化 UTF-8 DXF 字节（用于内置解析器打开失败时的兜底重编码） */
export function convertDxfBuffer(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : new Uint8Array(input instanceof ArrayBuffer ? input : (input && input.buffer) || 0)
  if (!bytes || bytes.byteLength < 8) throw new Error('图纸文件内容为空或已损坏')
  let doc
  try {
    doc = DxfReader.readFromStream(bytes, () => {})
  } catch (e) {
    throw friendlyError(e, 'DXF 解析失败：')
  }
  if (!doc) throw new Error('DXF 解析失败：未能读取图纸数据')
  try {
    return writeDxfBuffer(doc)
  } catch (e) {
    throw friendlyError(e, 'DXF 转换失败：')
  }
}
