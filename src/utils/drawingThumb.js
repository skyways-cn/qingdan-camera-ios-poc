/**
 * 图纸缩略图提取（4.2 E2）
 *
 * 从 GCPF 几何包中提取模型布局的全局桶线段，归一化后作为缩略图数据存入 drawings 表。
 * DrawingList.vue 用 canvas 绘制缩略图，替代纯文字图标。
 *
 * 数据格式（紧凑 JSON）：
 *   { w: number, h: number, lines: [x1,y1,x2,y2,r,g,b, ...] }
 *   坐标归一化到 0-1（相对图纸范围），颜色为 0-255 RGB。
 *   最多 240 条线段（按步长抽样），JSON 约 8KB。
 */
import { PACK_MAGIC } from '../cadfast/pack'

const MAX_THUMB_LINES = 240

/**
 * 从几何包 Blob 提取缩略图数据。
 * @param {Blob} packBlob GCPF 几何包
 * @returns {Promise<{w:number,h:number,lines:number[]} | null>}
 */
export async function extractThumbnail(packBlob) {
  if (!packBlob || packBlob.size < 32) return null
  try {
    const head = new DataView(await packBlob.slice(0, 16).arrayBuffer())
    if (head.getUint32(0, true) !== PACK_MAGIC) return null
    const jsonLen = head.getUint32(8, true)
    const headAb = await packBlob.slice(0, 16 + jsonLen + 4).arrayBuffer()
    const n = new Uint32Array(headAb, 16 + jsonLen, 1)[0]
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(headAb, 16, jsonLen)))
    // 找模型布局
    const layouts = meta.layouts || []
    let li = layouts.findIndex(l => l.model)
    if (li < 0) li = 0
    const lm = layouts[li]
    if (!lm) return null
    // 布局表
    const tabAb = await packBlob.slice(16 + jsonLen + 4, 16 + jsonLen + 4 + n * 40).arrayBuffer()
    const tab = new Uint32Array(tabAb)
    const tabF = new Float32Array(tabAb)
    const dirOff = tab[li * 10]
    const dataOff = tab[li * 10 + 1]
    const cols = tab[li * 10 + 2]
    const rows = tab[li * 10 + 3]
    const x0 = tabF[li * 10 + 6]
    const y0 = tabF[li * 10 + 7]
    const cw = tabF[li * 10 + 8]
    const ch = tabF[li * 10 + 9]
    const ext = lm.ext || [x0, y0, x0 + cw * cols, y0 + ch * rows]
    const ew = Math.max(ext[2] - ext[0], 1e-9)
    const eh = Math.max(ext[3] - ext[1], 1e-9)
    // 目录
    const dirAb = await packBlob.slice(dirOff, dataOff).arrayBuffer()
    const dir = new Uint32Array(dirAb)
    const CELL = 7
    const cellN = cols * rows
    // 全局桶是第 cellN 个目录项
    const gb = cellN * CELL
    const nLine = dir[gb + 1]
    if (nLine <= 0) return null
    const gOff = dir[gb] // 相对布局数据起点
    // 抽样：线段数 > MAX 时按步长取
    const step = Math.max(1, Math.ceil(nLine / MAX_THUMB_LINES))
    const take = Math.min(MAX_THUMB_LINES, Math.ceil(nLine / step))
    // 读线段数据（每条 6 个 float32 = 24 字节）
    const need = Math.min(nLine, take * step) * 24
    const lineAb = await packBlob.slice(dataOff + gOff, dataOff + gOff + need).arrayBuffer()
    const src = new Float32Array(lineAb)
    const srcW = new Uint32Array(lineAb)
    const lines = []
    for (let i = 0; i < nLine && lines.length / 7 < take; i += step) {
      const b = i * 6
      if (b + 5 >= src.length) break
      const x1 = src[b], y1 = src[b + 1], x2 = src[b + 2], y2 = src[b + 3]
      const color = srcW[b + 4]
      const r = color & 255, g = (color >> 8) & 255, bl = (color >> 16) & 255
      lines.push(
        (x1 - ext[0]) / ew, 1 - (y1 - ext[1]) / eh, // y 翻转（屏幕坐标向下）
        (x2 - ext[0]) / ew, 1 - (y2 - ext[1]) / eh,
        r, g, bl
      )
    }
    if (!lines.length) return null
    return { w: ew, h: eh, lines }
  } catch (e) {
    return null
  }
}
