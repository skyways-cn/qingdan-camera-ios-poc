import { Filesystem, Directory } from '@capacitor/filesystem'
import dayjs from 'dayjs'
import {
  uid, saveDrawing, getDrawingData
} from './db'
import {
  isNative, readFileAsArrayBuffer,
  openDrawingNative, shareFileNative,
  isHarmonyRuntime, writeHarmonyExportFile
} from './camera'

// ==================== DWG / DXF 图纸支持 ====================
// 导入时校验文件结构、识别图纸版本并归档到工程/单项工程；
// 查看时在应用内直接渲染（CadViewerView：mlightcad 查看器 + acad-ts(MIT) 将 DWG 转为 DXF 后解析），
// openDrawingExternal / shareDrawingExternal 保留为「外部打开」（调用手机已安装的 CAD 应用）与分享。

/** DWG 文件头版本号对照（AutoCAD 2000 起常见版本，兼容更早版本） */
export const DWG_VERSIONS = {
  AC1006: 'AutoCAD R10',
  AC1009: 'AutoCAD R11/R12',
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018'
}

const MAX_DRAWING_SIZE = 200 * 1024 * 1024 // 单张图纸上限 200MB，避免手机内存不足

function readAscii(bytes, start, len) {
  let s = ''
  const end = Math.min(bytes.length, start + len)
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i])
  return s
}

/**
 * 按文件内容识别图纸格式与版本（不依赖后缀，聊天软件改名后也能识别）。
 * 返回 { ext, mime, versionCode, versionLabel, formatLabel }
 */
export function detectDrawing(bytes, fileName = '') {
  if (!bytes || bytes.length < 6) {
    throw new Error('图纸文件内容为空或已损坏')
  }
  const head = readAscii(bytes, 0, 6).trim()
  if (/^AC\d{4}$/.test(head)) {
    const label = DWG_VERSIONS[head] || `DWG（${head}）`
    return {
      ext: 'dwg',
      mime: 'image/vnd.dwg',
      versionCode: head,
      versionLabel: label,
      formatLabel: 'DWG 图纸'
    }
  }

  // 非 DWG 文件头：尝试按 DXF（文本 / 二进制）识别
  const sampleLen = Math.min(bytes.length, 8192)
  const sample = readAscii(bytes, 0, sampleLen)
  const trimmed = sample.replace(/^\uFEFF/, '').trimStart()
  const isBinaryDxf = /^AutoCAD Binary DXF/i.test(trimmed)
  const isAsciiDxf = /^0\s*[\r\n]+SECTION\b/i.test(trimmed)
  if (isBinaryDxf || isAsciiDxf) {
    const m = sample.match(/\$ACADVER[\s\S]{0,80}?(AC\d{4})/)
    const code = m ? m[1] : ''
    const label = code
      ? (DWG_VERSIONS[code] ? `${DWG_VERSIONS[code]} DXF` : `DXF（${code}）`)
      : (isBinaryDxf ? 'DXF 二进制图纸' : 'DXF 图纸')
    return {
      ext: 'dxf',
      mime: 'image/vnd.dxf',
      versionCode: code,
      versionLabel: label,
      formatLabel: isBinaryDxf ? 'DXF 二进制图纸' : 'DXF 图纸'
    }
  }

  const ext = String(fileName || '').toLowerCase()
  if (ext.endsWith('.dwg')) {
    throw new Error('不是有效的 DWG 图纸文件（未识别到 AutoCAD DWG 文件头，请确认文件未损坏）')
  }
  if (ext.endsWith('.dxf')) {
    throw new Error('不是有效的 DXF 图纸文件（未识别到 DXF 结构，请确认文件未损坏）')
  }
  throw new Error('该文件不是有效的 DWG / DXF 图纸（未识别到图纸内容）')
}

/** 校验并读取图纸文件头信息（不读取整个文件，不落库） */
export async function inspectDrawingFile(file) {
  if (!file) throw new Error('未选择图纸文件')
  if (file.size === 0) throw new Error('图纸文件内容为空')
  if (file.size > MAX_DRAWING_SIZE) throw new Error('图纸文件过大（超过 200MB），请精简图纸后再导入')
  const headBlob = typeof file.slice === 'function' ? file.slice(0, 8192) : file
  const buf = await readFileAsArrayBuffer(headBlob)
  const info = detectDrawing(new Uint8Array(buf), file.name || '')
  return {
    ...info,
    name: String(file.name || `图纸.${info.ext}`),
    size: Number(file.size) || 0
  }
}

/** 格式化文件大小：2.3 MB / 356 KB */
export function formatDrawingSize(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0 KB'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

export function formatDrawingTime(ms) {
  if (!ms) return ''
  const d = dayjs(Number(ms))
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm') : ''
}

/**
 * 导入图纸文件到指定工程（可归属到单项工程 / 单位工程）。
 * 校验 → 读取原始字节 → 以 ArrayBuffer 写入 drawings / drawingFiles 两张表。
 * unitId 非空时表示该图纸归属某单位工程，singleId 仍保留其父单项工程 id（便于单项工程页索引）。
 * 返回元数据（包含 id / projectId / singleId / unitId / version / size 等）。
 */
export async function importDrawingFile(file, { projectId, singleId = '', unitId = '' } = {}) {
  if (!projectId) throw new Error('请先选择图纸所属工程')
  if (!file) throw new Error('未选择图纸文件')
  if (file.size === 0) throw new Error('图纸文件内容为空')
  if (file.size > MAX_DRAWING_SIZE) throw new Error('图纸文件过大（超过 200MB），请精简图纸后再导入')
  const bytes = new Uint8Array(await readFileAsArrayBuffer(file))
  const info = detectDrawing(bytes, file.name || '')
  const meta = {
    id: uid(),
    projectId,
    singleId: singleId || '',
    unitId: unitId || '',
    name: String(file.name || `图纸.${info.ext}`),
    ext: info.ext,
    mime: info.mime,
    version: info.versionLabel,
    versionCode: info.versionCode,
    format: info.formatLabel,
    size: Number(file.size) || bytes.length,
    importedAt: Date.now()
  }
  await saveDrawing(meta, bytes.buffer)
  return meta
}

function sanitizeFileBase(raw, fallback = 'drawing') {
  let s = String(raw == null ? '' : raw).trim()
  s = s.replace(/\.[^.]+$/, '') // 去扩展名（稍后按实际格式补）
  s = s.replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim()
  while (s.startsWith('.')) s = s.slice(1)
  if (!s) s = fallback
  if (s.length > 48) s = s.slice(0, 48)
  return s
}

function base64ToBytes(b64) {
  const raw = atob(String(b64 || '').replace(/\s/g, ''))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** 把图纸写入缓存目录，返回 FileProvider 可用的 file:// URI 与安全文件名 */
async function cacheDrawingFile(drawing) {
  const data = await getDrawingData(drawing.id)
  if (!data) throw new Error('图纸文件数据不存在，可能已被清理，请重新导入')
  const ext = (drawing.ext || 'dwg').toLowerCase()
  const base = sanitizeFileBase(drawing.name, 'drawing')
  const suffix = String(drawing.id || '').slice(-4)
  const safeName = `${base}_${suffix}.${ext}`
  // 鸿蒙端：经同源 POST 落盘到沙箱拿真实 file:// URI（无 Capacitor 原生 Filesystem）
  let uri
  if (isHarmonyRuntime()) {
    uri = await writeHarmonyExportFile(safeName, base64ToBytes(data))
  } else {
    const relPath = `drawings/${Date.now()}_${safeName}`
    const res = await Filesystem.writeFile({
      path: relPath,
      data,
      directory: Directory.Cache,
      recursive: true
    })
    uri = res && res.uri
  }
  if (!uri) throw new Error('写入图纸缓存失败')
  return { uri, data, ext, safeName }
}

function browserDownload(dataBase64, fileName, mime) {
  try {
    const bytes = base64ToBytes(dataBase64)
    const blob = new Blob([bytes], { type: mime || 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 8000)
  } catch (e) {
    throw new Error('保存图纸文件失败：' + ((e && e.message) || e))
  }
}

/** 调用系统已安装的 CAD 应用打开图纸；浏览器环境降级为下载文件 */
export async function openDrawingExternal(drawing) {
  if (!drawing) throw new Error('图纸不存在')
  const { uri, data, ext, safeName } = await cacheDrawingFile(drawing)
  if (isNative) {
    try {
      return await openDrawingNative(uri, drawing.mime || (ext === 'dxf' ? 'image/vnd.dxf' : 'image/vnd.dwg'), drawing.name || safeName)
    } catch (e) {
      // 原生返回明确错误码时原样抛出（如未安装 CAD 应用）；桥缺失时给出提示
      throw e
    }
  }
  browserDownload(data, safeName, drawing.mime || 'application/octet-stream')
  return { ok: true, downloaded: true }
}

/** 分享图纸（QQ / 微信 / 文件管理）；浏览器环境降级为下载 */
export async function shareDrawingExternal(drawing) {
  if (!drawing) throw new Error('图纸不存在')
  const { uri, data, safeName } = await cacheDrawingFile(drawing)
  if (isNative) {
    return await shareFileNative(uri, 'application/octet-stream', '分享图纸')
  }
  browserDownload(data, safeName, 'application/octet-stream')
  return { ok: true, shared: false, fileName: safeName }
}
