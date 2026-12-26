import { reactive } from 'vue'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { isNative } from './camera'

// ==================== 外部文件打开（微信 / QQ「用其他应用打开」） ====================
// 原生层把收到的文件内容复制到应用 cache/incoming/，这里读取后还原为 File 对象，
// 交给导入页自动按「导入」处理；DWG/DXF 图纸则转入图纸归属选择页。

export const incomingState = reactive({
  seq: 0, // 递增序号：每次收到新文件 +1，页面通过 watch 感知
  file: null,
  name: ''
})

let activeRouter = null
let handling = false
let queued = false

/** base64 → Uint8Array（分块解码，避免大文件一次性占用过多内存） */
function decodeBase64(base64) {
  const clean = String(base64 || '').replace(/[^A-Za-z0-9+/=]/g, '')
  const chunk = 4 * 1024 * 1024 // 4MB 字符，必须为 4 的倍数
  const parts = []
  let total = 0
  for (let i = 0; i < clean.length; i += chunk) {
    const bin = atob(clean.slice(i, i + chunk))
    const arr = new Uint8Array(bin.length)
    for (let j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j)
    parts.push(arr)
    total += arr.length
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function bytesToFile(bytes, name, mime) {
  const type = mime && mime !== 'application/octet-stream' ? mime : ''
  try {
    return new File([bytes], name, { type: type || 'application/octet-stream' })
  } catch (e) {
    // 极老 WebView 兜底：用 Blob 并补 name 属性（FileReader 仍可读取）
    const blob = new Blob([bytes], { type: type || 'application/octet-stream' })
    try { Object.defineProperty(blob, 'name', { value: name }) } catch (err) { /* ignore */ }
    return blob
  }
}

function looksLikeDwg(bytes) {
  // DWG 文件头：AC10xx（如 AC1015 / AC1032）
  if (!bytes || bytes.length < 6) return false
  return bytes[0] === 0x41 && bytes[1] === 0x43 && bytes[2] === 0x31 && bytes[3] === 0x30
}

/**
 * 检查原生层是否有待处理的外部文件；有则读取并跳转到导入流程。
 * @returns {Promise<boolean>} 是否处理了外部文件
 */
export async function checkIncomingFile(router) {
  if (router) activeRouter = router
  if (!isNative || !window.GcNative || typeof window.GcNative.peekIncomingFile !== 'function') return false
  if (!activeRouter) return false
  if (handling) { queued = true; return true }

  let info = null
  try {
    const raw = window.GcNative.peekIncomingFile()
    if (!raw) return false
    info = JSON.parse(raw)
  } catch (e) {
    return false
  }
  if (!info || !info.path) return false

  handling = true
  try {
    try {
      if (typeof window.GcNative.clearIncomingFile === 'function') window.GcNative.clearIncomingFile()
    } catch (e) { /* ignore */ }

    let bytes
    if (info.path && /^https?:\/\//i.test(info.path)) {
      // 鸿蒙 NEXT：原生已把外部文件复制到沙箱并经 Web 拦截映射为虚拟 URL，直接 fetch 二进制
      const resp = await fetch(info.path)
      if (!resp || !resp.ok) throw new Error('读取导入文件失败（HTTP ' + (resp && resp.status) + '）')
      const ab = await resp.arrayBuffer()
      bytes = new Uint8Array(ab)
    } else {
      // 安卓：原生把文件复制到 cache/incoming/，经 Capacitor Filesystem 读取 base64
      const res = await Filesystem.readFile({ path: info.path, directory: Directory.Cache })
      let data = res && res.data
      if (data && typeof data !== 'string') {
        data = typeof data.text === 'function' ? await data.text() : ''
      }
      if (!data) throw new Error('读取文件内容失败')
      bytes = decodeBase64(data)
    }
    if (!bytes.length) throw new Error('文件内容为空')
    const name = String(info.name || '导入文件')
    const mime = String(info.mime || 'application/octet-stream')
    const file = bytesToFile(bytes, name, mime)

    incomingState.file = file
    incomingState.name = name
    incomingState.seq += 1

    const lower = name.toLowerCase()
    const isDrawing = /\.(dwg|dxf)$/.test(lower) || looksLikeDwg(bytes)
    if (isDrawing) await activeRouter.push({ path: '/drawing-import' })
    else await activeRouter.push({ path: '/import' })
    return true
  } catch (e) {
    console.error('[incoming] 处理外部打开文件失败', e)
    return false
  } finally {
    handling = false
    if (queued) {
      queued = false
      setTimeout(() => { checkIncomingFile() }, 60)
    }
  }
}

/** 注册原生事件：应用运行期间再收到外部文件时由 MainActivity 触发 */
export function initIncomingFile(router) {
  if (router) activeRouter = router
  if (typeof window !== 'undefined') {
    window.__gcOnIncomingFile = () => { checkIncomingFile() }
  }
}
