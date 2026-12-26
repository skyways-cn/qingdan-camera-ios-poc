/**
 * Canvas 2D 图纸查看器（4.0 起，替代 WebGL2 viewer；4.2 加入 LOD/批处理/快照优化）。
 *
 * 为什么不用 WebGL：移动 WebView 的 WebGL 显存配额小，大图渲染会触发渲染进程崩溃
 * （onRenderProcessGone → 黑屏）。Canvas 2D 用 CPU + 主内存，不占 GPU 显存，稳定可靠。
 *
 * 渲染策略：
 *   - 消费 GCPF 几何包，按视野范围只加载/绘制屏幕内的网格单元
 *   - 线/弧/填充/文字全部用 Canvas 2D 原生 API；文字用系统字体 fillText（不再依赖 SHX）
 *   - 4.2 优化：
 *     · A 文字 LOD：按缩放级别分级最小字号阈值（极缩小只画大标题，放大才全画）
 *     · B 绘制批处理：三角形/圆弧按颜色分组，同色合并到一个 path 再 fill/stroke
 *     · C 手势简化：拖动/缩放期间跳过文字与填充，只画线段+弧+点，松手后补画完整帧
 *     · D 填充 LOD：缩小视图（lodScale<0.45）时跳过三角形填充，只画线框
 *     · E1 极缩小快照：适配后异步截图（ImageBitmap），极缩小视图直接 drawImage 不重绘
 *   - 单元数据缓存在 JS 堆（Float32Array），按内存上限 LRU 淘汰
 *   - 支持布局切换、图层开关、适配、缩放、测距
 */
import { PACK_MAGIC } from './pack'

const CELL = 7
const MEM_BUDGET = 160 * 1024 * 1024 // 单元数据 JS 堆上限（160MB）
const MAX_VISIBLE_CELLS = 24
const TEXT_CAP = 3000 // 单帧最多文字数
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

export class CadCanvasViewer {
  constructor(container, opts = {}) {
    this.container = container
    this.opts = opts || {}
    this.onState = opts.onState || null
    this.onError = opts.onError || null

    this.canvas = document.createElement('canvas')
    this.canvas.className = 'gcf-canvas'
    this.canvas.style.display = 'block'
    this.canvas.style.width = '100%'
    this.canvas.style.height = '100%'
    this.canvas.style.touchAction = 'none'
    container.appendChild(this.canvas)
    this.ctx = this.canvas.getContext('2d', { alpha: false })

    this.dpr = 1
    this.cssW = 1
    this.cssH = 1
    this.W = 1
    this.H = 1

    this.blob = null
    this.layers = []
    this.layouts = []
    this.layerOn = [] // boolean[]
    this.layoutIdx = 0
    this.modelIdx = 0

    this.view = { cx: 0, cy: 0, scale: 1 }
    this.fitScale = 1

    this.cache = new Map() // key -> { lines, arcs, tris, text, strs, nLine, nArc, nTri, nText, bytes, lastUse }
    this.pending = new Set()
    this.queue = []
    this.active = 0
    this.memBytes = 0

    this.measure = { on: false, pts: [], text: '' }
    this.destroyed = false
    this.rafId = 0
    this.gesture = false
    this.pointers = new Map()
    this.pinch = null
    this.gestureStart = null
    this._lastDraw = null // 上一帧的 ImageBitmap 或 canvas 快照，用于拖动时平移
    this._snapshot = null // 适配时的全图快照（ImageBitmap），极缩小视图时直接 drawImage
    this._snapshotPending = false

    this._resize()
    this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this._resize()) : null
    if (this._ro) this._ro.observe(container)
    this._bindInput()
  }

  // ------------------------------------------------------------------ 画布
  _resize() {
    if (this.destroyed) return
    const w = Math.max(1, Math.round(this.container.clientWidth || 1))
    const h = Math.max(1, Math.round(this.container.clientHeight || 1))
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (w === this.cssW && h === this.cssH && dpr === this.dpr) return
    this.cssW = w
    this.cssH = h
    this.dpr = dpr
    this.W = Math.round(w * dpr)
    this.H = Math.round(h * dpr)
    this.canvas.width = this.W
    this.canvas.height = this.H
    if (this.blob) this._requestFrame()
  }

  // ------------------------------------------------------------------ 打开几何包
  async open(blob) {
    this.blob = blob
    const head = new DataView(await blob.slice(0, 16).arrayBuffer())
    if (head.getUint32(0, true) !== PACK_MAGIC) throw new Error('几何包格式不正确')
    const jsonLen = head.getUint32(8, true)
    const headAb = await blob.slice(0, 16 + jsonLen + 4).arrayBuffer()
    const n = new Uint32Array(headAb, 16 + jsonLen, 1)[0]
    const tab = new Uint32Array(await blob.slice(16 + jsonLen + 4, 16 + jsonLen + 4 + n * 40).arrayBuffer())
    const tabF = new Float32Array(tab.buffer)
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(headAb, 16, jsonLen)))
    this.layers = meta.layers || []
    this.layerOn = this.layers.map(l => !!l[2])
    this.layouts = meta.layouts.map((lm, i) => ({
      name: lm.name, model: !!lm.model, ext: lm.ext, viewports: lm.viewports || [],
      dirOff: tab[i * 10], dataOff: tab[i * 10 + 1], cols: tab[i * 10 + 2], rows: tab[i * 10 + 3],
      cells: tab[i * 10 + 4], bytes: tab[i * 10 + 5],
      x0: tabF[i * 10 + 6], y0: tabF[i * 10 + 7], cw: tabF[i * 10 + 8], ch: tabF[i * 10 + 9],
      dir: null
    }))
    for (const L of this.layouts) L.dir = new Uint32Array(await blob.slice(L.dirOff, L.dataOff).arrayBuffer())
    let mi = this.layouts.findIndex(l => l.model)
    if (mi < 0) mi = 0
    this.modelIdx = mi
    // 检测图纸是否为空（损坏文件可能解析出空几何包）
    let totalEnts = 0
    for (const L of this.layouts) {
      const dir = L.dir
      const n = L.cols * L.rows
      for (let d = 0; d <= n; d++) {
        const b = d * CELL
        totalEnts += dir[b + 1] + dir[b + 2] + dir[b + 3] + dir[b + 4] + dir[b + 5]
      }
    }
    if (totalEnts === 0) throw new Error('图纸内容为空或已损坏，可能是文件不完整或格式不支持，请用外部应用打开或重新导入')
    this.setLayout(mi)
  }

  getLayouts() { return this.layouts.map((l, i) => ({ name: l.name, model: l.model, index: i })) }
  getLayers() { return this.layers.map((l, i) => ({ name: l[0], color: l[1], on: !!this.layerOn[i] })) }

  setLayout(i) {
    if (!this.layouts[i]) return
    this.layoutIdx = i
    this._fitLayout()
    this._requestFrame()
    this._captureSnapshotSoon()
    this._emit()
  }

  /**
   * 智能适配：用单元目录的图元分布算"主体范围"，避免远处少量离群图元把视野撑大（如 canteen 的 WIPEOUT）。
   * 加权重心 ± 2 倍标准差覆盖 ~95% 图元；若结果过小则退回 ext。
   */
  _fitLayout() {
    const L = this.layouts[this.layoutIdx]
    if (!L) { this.fitTo([0, 0, 1, 1]); return }
    if (!L.dir) { this.fitTo(L.ext); return }
    const dir = L.dir
    const n = L.cols * L.rows
    let totalW = 0, sumX = 0, sumY = 0, sumX2 = 0, sumY2 = 0
    for (let r = 0; r < L.rows; r++) {
      for (let c = 0; c < L.cols; c++) {
        const d = r * L.cols + c
        const b = d * CELL
        const w = dir[b + 1] + dir[b + 2] + dir[b + 3] + dir[b + 5]
        if (w <= 0) continue
        const cx = L.x0 + (c + 0.5) * L.cw
        const cy = L.y0 + (r + 0.5) * L.ch
        totalW += w
        sumX += cx * w; sumY += cy * w
        sumX2 += cx * cx * w; sumY2 += cy * cy * w
      }
    }
    if (totalW <= 0) { this.fitTo(L.ext); return }
    const mx = sumX / totalW, my = sumY / totalW
    const sx = Math.sqrt(Math.max(0, sumX2 / totalW - mx * mx))
    const sy = Math.sqrt(Math.max(0, sumY2 / totalW - my * my))
    let x0 = mx - 2.2 * sx, x1 = mx + 2.2 * sx, y0 = my - 2.2 * sy, y1 = my + 2.2 * sy
    const ew = L.ext[2] - L.ext[0], eh = L.ext[3] - L.ext[1]
    // 主体范围过小时退回 ext（可能是单点图纸）
    if (x1 - x0 < ew * 0.15) { x0 = L.ext[0]; x1 = L.ext[2] }
    if (y1 - y0 < eh * 0.15) { y0 = L.ext[1]; y1 = L.ext[3] }
    // 保证不超出 ext
    if (x0 < L.ext[0]) x0 = L.ext[0]
    if (x1 > L.ext[2]) x1 = L.ext[2]
    if (y0 < L.ext[1]) y0 = L.ext[1]
    if (y1 > L.ext[3]) y1 = L.ext[3]
    this.fitTo([x0, y0, x1, y1])
  }

  fitTo(ext) {
    const w = Math.max(ext[2] - ext[0], 1e-9)
    const h = Math.max(ext[3] - ext[1], 1e-9)
    // 用 CSS 像素计算（渲染时 ctx 已 setTransform(dpr)，逻辑坐标都是 CSS 像素）
    let s = Math.min(this.cssW / w, this.cssH / h) * 0.92
    if (!(isFinite(s) && s > 0)) s = 1
    this.view = { cx: (ext[0] + ext[2]) / 2, cy: (ext[1] + ext[3]) / 2, scale: s }
    this.fitScale = s
  }

  fit() {
    this._fitLayout()
    this._settle()
  }

  setLayerVisible(i, on) {
    if (i < 0 || i >= this.layerOn.length) return
    this.layerOn[i] = !!on
    this._requestFrame()
  }

  zoomBy(k) {
    this.view = { cx: this.view.cx, cy: this.view.cy, scale: this.view.scale * k }
    this._settle()
  }

  setMeasure(on) {
    this.measure = { on: !!on, pts: [], text: '' }
    this.canvas.style.cursor = on ? 'crosshair' : ''
    this._requestFrame()
  }

  _emit() {
    if (this.onState) {
      try { this.onState({ loading: this.queue.length + this.active, layout: this.layoutIdx }) } catch (e) { /* ignore */ }
    }
  }

  // ------------------------------------------------------------------ 单元加载
  _cellBytes(dir, d) {
    const b = d * CELL
    return dir[b + 1] * 24 + dir[b + 2] * 28 + dir[b + 3] * 32 + dir[b + 4] * 16 + dir[b + 5] * 32 + dir[b + 6]
  }

  _chunk(li, level, c0, r0, c1, r1, global) {
    const key = li + ':' + (global ? 'g' : level + ':' + c0 + ',' + r0 + ',' + c1 + ',' + r1)
    const ch = this.cache.get(key)
    if (ch) { ch.lastUse = Date.now(); return ch }
    if (!this.pending.has(key)) {
      this.pending.add(key)
      this.queue.push({ li, level, c0, r0, c1, r1, key, global })
      this._pump()
    }
    return null
  }

  _pump() {
    while (this.active < 2 && this.queue.length) {
      const job = this.queue.shift()
      this.active++
      this._emit()
      this._load(job)
        .then((ch) => { this.active--; this.pending.delete(job.key); if (ch) { this.cache.set(job.key, ch); this._evict() } this._requestFrame(); this._emit(); this._pump() })
        .catch((e) => { this.active--; this.pending.delete(job.key); console.error('[CadCanvasViewer]', e); this._emit(); this._pump() })
    }
  }

  async _load(job) {
    const L = this.layouts[job.li]
    const dir = L.dir
    const n = L.cols * L.rows
    const c0 = job.global ? 0 : job.c0, c1 = job.global ? L.cols - 1 : job.c1
    const r0 = job.global ? 0 : job.r0, r1 = job.global ? L.rows - 1 : job.r1
    const parts = []
    let start = Infinity, end = -1
    const scan = (r, c) => {
      const d = r * L.cols + c
      if (d < 0 || d >= n + 1) return
      const len = this._cellBytes(dir, d)
      if (len <= 0) return
      const off = dir[d * CELL]
      if (off < start) start = off
      if (off + len > end) end = off + len
      parts.push({ d, off })
    }
    if (job.global) scan(0, n)
    else for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) scan(r, c)
    if (end < 0) return { key: job.key, empty: true, nLine: 0, nArc: 0, nTri: 0, nText: 0, bytes: 0, lastUse: Date.now() }

    const ab = await this.blob.slice(L.dataOff + start, L.dataOff + ((end + 3) & ~3)).arrayBuffer()
    const src = new Float32Array(ab)
    const srcW = new Uint32Array(ab)
    let nLine = 0, nArc = 0, nTri = 0, nPoint = 0, nText = 0
    for (const p of parts) {
      const b = p.d * CELL
      p.nl = dir[b + 1]; p.na = dir[b + 2]; p.nt = dir[b + 3]; p.np = dir[b + 4]; p.ntx = dir[b + 5]
      nLine += p.nl; nArc += p.na; nTri += p.nt; nPoint += p.np; nText += p.ntx
    }
    const lines = new Float32Array((nLine + nPoint) * 6)
    const linesW = new Uint32Array(lines.buffer)
    const arcs = new Float32Array(nArc * 7)
    const arcsW = new Uint32Array(arcs.buffer)
    const tris = new Float32Array(nTri * 8)
    const trisW = new Uint32Array(tris.buffer)
    const text = new Float32Array(nText * 8)
    const textW = new Uint32Array(text.buffer)
    const strs = new Array(nText)
    const dec = new TextDecoder()
    let li = 0, ai = 0, ti = 0, xi = 0
    for (const p of parts) {
      let q = (p.off - start) / 4
      // 用 Uint32 视图拷贝（位拷贝），避免 Float32 NaN 规范化破坏 color/meta 位模式
      if (p.nl) {
        linesW.set(srcW.subarray(q, q + p.nl * 6), li)
        li += p.nl * 6
        q += p.nl * 6
      }
      if (p.na) { arcsW.set(srcW.subarray(q, q + p.na * 7), ai); ai += p.na * 7; q += p.na * 7 }
      if (p.nt) { trisW.set(srcW.subarray(q, q + p.nt * 8), ti); ti += p.nt * 8; q += p.nt * 8 }
      if (p.np) {
        for (let k = 0; k < p.np; k++, q += 4) {
          lines[li] = src[q]; lines[li + 1] = src[q + 1]; lines[li + 2] = src[q]; lines[li + 3] = src[q + 1]
          linesW[li + 4] = srcW[q + 2]; linesW[li + 5] = srcW[q + 3]
          li += 6
        }
      }
      if (p.ntx) {
        textW.set(srcW.subarray(q, q + p.ntx * 8), xi)
        const sBytes = q + p.ntx * 8
        const base = xi / 8
        let byteOff = sBytes * 4
        for (let k = 0; k < p.ntx; k++) {
          const len = srcW[q + k * 8 + 6]
          let str = ''
          try { str = dec.decode(new Uint8Array(ab, byteOff, len)) } catch (e) { str = '' }
          strs[base + k] = str
          byteOff += len
        }
        xi += p.ntx * 8
        q = sBytes + ((dir[p.d * CELL + 6] + 3) >> 2)
      }
    }
    // Float32Array.set 拷贝的是位模式，颜色/meta 的 Uint32 位会正确保留；linesW/arcsW/trisW 共享同一 buffer
    return {
      key: job.key, nLine: nLine + nPoint, nArc, nTri, nText,
      lines, linesW, arcs, arcsW, tris, trisW, text, textW, strs,
      bytes: ab.byteLength, lastUse: Date.now()
    }
  }

  _evict() {
    while (this.memBytes > MEM_BUDGET && this.cache.size > 4) {
      let oldest = null
      for (const ch of this.cache.values()) { if (!oldest || ch.lastUse < oldest.lastUse) oldest = ch }
      if (!oldest) break
      this.cache.delete(oldest.key)
      this.memBytes -= oldest.bytes || 0
    }
    if (this.memBytes < 0) this.memBytes = 0
  }

  // ------------------------------------------------------------------ 视野与单元
  _visibleCells(li, view, rect) {
    const L = this.layouts[li]
    const s = view.scale
    let hw, hh, cx, cy
    if (rect) {
      hw = rect[2] / (2 * s)
      hh = rect[3] / (2 * s)
      cx = view.cx + (rect[0] + rect[2] / 2 - this.cssW / 2) / s
      cy = view.cy - (rect[1] + rect[3] / 2 - this.cssH / 2) / s
    } else {
      hw = this.cssW / (2 * s)
      hh = this.cssH / (2 * s)
      cx = view.cx
      cy = view.cy
    }
    const out = []
    const g = this._chunk(li, 0, 0, 0, 0, 0, true)
    if (g) out.push(g)
    if (!(L.cols > 0) || !(L.rows > 0)) return out
    const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh
    if (x1 < L.x0 || x0 > L.x0 + L.cw * L.cols || y1 < L.y0 || y0 > L.y0 + L.ch * L.rows) return out
    const colOf = (x) => clamp(Math.floor((x - L.x0) / L.cw), 0, L.cols - 1)
    const rowOf = (y) => clamp(Math.floor((y - L.y0) / L.ch), 0, L.rows - 1)
    const cA = colOf(x0), cB = colOf(x1), rA = rowOf(y0), rB = rowOf(y1)
    let level = 0
    while (level < 6) {
      const t = 1 << level
      if ((Math.floor(cB / t) - Math.floor(cA / t) + 1) * (Math.floor(rB / t) - Math.floor(rA / t) + 1) <= MAX_VISIBLE_CELLS) break
      level++
    }
    const t = 1 << level
    const C0 = Math.floor(cA / t) * t
    const C1 = Math.min(C0 + (Math.floor(cB / t) - Math.floor(cA / t)) * t + t - 1, L.cols - 1)
    const R0 = Math.floor(rA / t) * t
    const R1 = Math.min(R0 + (Math.floor(rB / t) - Math.floor(rA / t)) * t + t - 1, L.rows - 1)
    for (let r = R0; r <= R1; r += t) {
      for (let c = C0; c <= C1; c += t) {
        const ch = this._chunk(li, level, c, r, Math.min(c + t - 1, L.cols - 1), Math.min(r + t - 1, L.rows - 1), false)
        if (ch) out.push(ch)
      }
    }
    return out
  }

  // ------------------------------------------------------------------ 渲染
  _requestFrame() {
    if (this.rafId || this.destroyed) return
    this.rafId = requestAnimationFrame(() => { this.rafId = 0; this._frame() })
  }

  _settle() {
    this.gesture = false
    this._requestFrame()
    this._captureSnapshotSoon()
  }

  /**
   * E1：适配后异步生成 canvas 快照（ImageBitmap），极缩小视图时直接 drawImage 替代实时渲染。
   * 只在缩放接近 fitScale 时创建（快照代表"全局视图"）；手势期间不创建。
   */
  _captureSnapshotSoon() {
    if (this._snapshotPending || this.destroyed || !this.blob) return
    const ratio = Math.abs(this.view.scale - this.fitScale) / (this.fitScale || 1)
    if (ratio > 0.35) return // 不在适配缩放附近，快照无意义
    this._snapshotPending = true
    setTimeout(() => {
      this._snapshotPending = false
      if (this.destroyed || !this.blob) return
      // 等当前帧画完再截图
      requestAnimationFrame(() => {
        if (this.destroyed) return
        try {
          if (typeof createImageBitmap !== 'undefined') {
            createImageBitmap(this.canvas).then((bmp) => {
              if (this.destroyed) { try { bmp.close() } catch (e) { /* ignore */ } return }
              if (this._snapshot) { try { this._snapshot.close() } catch (e) { /* ignore */ } }
              this._snapshot = bmp
            }).catch(() => { /* createImageBitmap 失败则不做快照 */ })
          }
        } catch (e) { /* ignore */ }
      })
    }, 80)
  }

  _frame() {
    if (this.destroyed || !this.blob) return
    const ctx = this.ctx
    // E1：极缩小视图用快照替代实时渲染（几十万图元的大图全局视图不重绘）
    const lodScale = this.view.scale / (this.fitScale || 1)
    if (this._snapshot && !this.gesture && lodScale < 0.35) {
      ctx.save()
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, this.cssW, this.cssH)
      // 快照是适配时的全屏画面，直接铺满
      try { ctx.drawImage(this._snapshot, 0, 0, this.cssW, this.cssH) } catch (e) { /* 快照可能已失效，走正常渲染 */ this._snapshot = null; ctx.restore(); this._requestFrame(); return }
      this._drawOverlay()
      ctx.restore()
      return
    }
    ctx.save()
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, this.cssW, this.cssH)
    this._drawLayout(this.layoutIdx, this.view, null)
    const L = this.layouts[this.layoutIdx]
    if (!L.model && L.viewports.length) {
      for (const vp of L.viewports) {
        if (!(vp[6] > 0) || !(vp[3] > 0)) continue
        const left = (vp[0] - vp[2] / 2 - this.view.cx) * this.view.scale + this.cssW / 2
        const right = (vp[0] + vp[2] / 2 - this.view.cx) * this.view.scale + this.cssW / 2
        const bottom = this.cssH / 2 - (vp[1] + vp[3] / 2 - this.view.cy) * this.view.scale
        const top = this.cssH / 2 - (vp[1] - vp[3] / 2 - this.view.cy) * this.view.scale
        const rect = [Math.round(left), Math.round(bottom), Math.round(right - left), Math.round(top - bottom)]
        if (rect[2] <= 0 || rect[3] <= 0) continue
        const scale = (this.view.scale * vp[3]) / vp[6]
        this._drawLayout(this.modelIdx, { cx: vp[4], cy: vp[5], scale }, rect)
      }
    }
    this._drawOverlay()
    ctx.restore()
  }

  _drawLayout(li, view, rect) {
    const list = this._visibleCells(li, view, rect)
    if (!list.length) return
    const ctx = this.ctx
    const s = view.scale
    const ox = this.cssW / 2, oy = this.cssH / 2
    const sx = (x) => (x - view.cx) * s + ox
    const sy = (y) => oy - (y - view.cy) * s
    // LOD 参数：lodScale 是当前缩放相对适配缩放的比例；手势期间用更激进的简化
    const lodScale = s / (this.fitScale || 1)
    const gesture = this.gesture
    if (rect) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(rect[0], rect[1], rect[2], rect[3])
      ctx.clip()
    }

    // ---- 三角形填充（B 批处理：按颜色分组 + D LOD：手势/缩小视图跳过） ----
    const skipFill = gesture || lodScale < 0.45
    if (!skipFill) {
      const triPaths = new Map() // color -> [x1,y1,x2,y2,x3,y3, ...]
      for (const ch of list) {
        if (!ch.nTri) continue
        const tris = ch.tris, tw = ch.trisW
        for (let i = 0; i < ch.nTri; i++) {
          const b = i * 8
          const meta = tw[b + 7]
          const layer = meta & 0xffff
          if (!this.layerOn[layer]) continue
          const color = tw[b + 6]
          let arr = triPaths.get(color)
          if (!arr) { arr = []; triPaths.set(color, arr) }
          arr.push(sx(tris[b]), sy(tris[b + 1]), sx(tris[b + 2]), sy(tris[b + 3]), sx(tris[b + 4]), sy(tris[b + 5]))
        }
      }
      ctx.globalAlpha = 0.6
      for (const [color, arr] of triPaths) {
        ctx.fillStyle = cssColor(color)
        ctx.beginPath()
        for (let i = 0; i < arr.length; i += 6) {
          ctx.moveTo(arr[i], arr[i + 1])
          ctx.lineTo(arr[i + 2], arr[i + 3])
          ctx.lineTo(arr[i + 4], arr[i + 5])
          ctx.closePath()
        }
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    // ---- 线段 + 点（保持按颜色批处理） ----
    const linePaths = new Map() // color -> [[x1,y1,x2,y2],...]
    const pointPaths = new Map()
    for (const ch of list) {
      if (!ch.nLine) continue
      const lines = ch.lines, lw = ch.linesW
      for (let i = 0; i < ch.nLine; i++) {
        const b = i * 6
        const meta = lw[b + 5]
        const layer = meta & 0xffff
        if (!this.layerOn[layer]) continue
        const cls = meta >> 16
        const color = lw[b + 4]
        const x1 = sx(lines[b]), y1 = sy(lines[b + 1]), x2 = sx(lines[b + 2]), y2 = sy(lines[b + 3])
        if (cls === 1) {
          let arr = pointPaths.get(color)
          if (!arr) { arr = []; pointPaths.set(color, arr) }
          arr.push(x1, y1)
        } else {
          let arr = linePaths.get(color)
          if (!arr) { arr = []; linePaths.set(color, arr) }
          arr.push(x1, y1, x2, y2)
        }
      }
    }
    ctx.lineWidth = Math.max(0.8, 0.7 * this.dpr)
    ctx.lineCap = 'round'
    for (const [color, arr] of linePaths) {
      ctx.strokeStyle = cssColor(color)
      ctx.beginPath()
      for (let i = 0; i < arr.length; i += 4) {
        ctx.moveTo(arr[i], arr[i + 1])
        ctx.lineTo(arr[i + 2], arr[i + 3])
      }
      ctx.stroke()
    }
    // 点：画成小方块
    const ps = Math.max(1.5, 1.5 * this.dpr)
    for (const [color, arr] of pointPaths) {
      ctx.fillStyle = cssColor(color)
      for (let i = 0; i < arr.length; i += 2) {
        ctx.fillRect(arr[i] - ps / 2, arr[i + 1] - ps / 2, ps, ps)
      }
    }

    // ---- 圆弧（B 批处理：按颜色分组，同色弧合并到一个 path 再 stroke） ----
    if (!gesture) {
      const arcPaths = new Map() // color -> [{cx,cy,r,a0,sweep}, ...]
      const tinyDots = new Map() // color -> [x,y, ...] 太小的弧画成点
      for (const ch of list) {
        if (!ch.nArc) continue
        const arcs = ch.arcs, aw = ch.arcsW
        for (let i = 0; i < ch.nArc; i++) {
          const b = i * 7
          const meta = aw[b + 6]
          const layer = meta & 0xffff
          if (!this.layerOn[layer]) continue
          const color = aw[b + 5]
          const cx = arcs[b], cy = arcs[b + 1], r = arcs[b + 2], a0 = arcs[b + 3], sweep = arcs[b + 4]
          const Rsx = sx(cx), Rsy = sy(cy), Rs = r * s
          if (Rs < 0.6) {
            let arr = tinyDots.get(color)
            if (!arr) { arr = []; tinyDots.set(color, arr) }
            arr.push(Rsx, Rsy)
            continue
          }
          let arr = arcPaths.get(color)
          if (!arr) { arr = []; arcPaths.set(color, arr) }
          arr.push({ x: Rsx, y: Rsy, r: Rs, a0, sweep })
        }
      }
      ctx.lineWidth = Math.max(0.8, 0.7 * this.dpr)
      for (const [color, arr] of arcPaths) {
        ctx.strokeStyle = cssColor(color)
        ctx.beginPath()
        for (const a of arr) {
          ctx.arc(a.x, a.y, a.r, -a.a0, -(a.a0 + a.sweep), false)
        }
        ctx.stroke()
      }
      for (const [color, arr] of tinyDots) {
        ctx.fillStyle = cssColor(color)
        for (let i = 0; i < arr.length; i += 2) {
          ctx.fillRect(arr[i] - ps / 2, arr[i + 1] - ps / 2, ps, ps)
        }
      }
    }

    // ---- 文字（A LOD：按 lodScale 分级最小字号 + C 手势期间跳过文字） ----
    if (!gesture) {
      // A：缩小时提高最小字号阈值，减少文字数量；放大时全画
      let minTextPx = 4
      if (lodScale < 0.3) minTextPx = 16       // 极缩小：只画大标题
      else if (lodScale < 0.55) minTextPx = 11 // 缩小：只画中号以上
      else if (lodScale < 0.9) minTextPx = 7   // 接近适配：画中小
      else minTextPx = 4                        // 正常/放大：全画
      const textCap = lodScale < 0.5 ? 1200 : TEXT_CAP
      const minPx = minTextPx / s
      let textCount = 0
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      for (const ch of list) {
        if (!ch.nText) continue
        const text = ch.text, tw = ch.textW, strs = ch.strs
        for (let i = 0; i < ch.nText; i++) {
          if (textCount >= textCap) break
          const b = i * 8
          const meta = tw[b + 5]
          const layer = meta & 0xffff
          if (!this.layerOn[layer]) continue
          const h = text[b + 2]
          if (h < minPx) continue
          const rot = text[b + 3]
          const color = tw[b + 4]
          const strLen = tw[b + 6]
          const wf = text[b + 7] || 1
          const str = strs[i]
          if (!str) continue
          const px = h * s
          if (px < minTextPx) continue
          ctx.font = px.toFixed(1) + 'px sans-serif'
          ctx.fillStyle = cssColor(color)
          const x = sx(text[b]), y = sy(text[b + 1])
          if (rot) {
            ctx.save()
            ctx.translate(x, y)
            ctx.rotate(-rot)
            ctx.scale(wf, 1)
            ctx.fillText(str, 0, 0)
            ctx.restore()
          } else {
            ctx.save()
            ctx.translate(x, y)
            ctx.scale(wf, 1)
            ctx.fillText(str, 0, 0)
            ctx.restore()
          }
          textCount++
        }
        if (textCount >= textCap) break
      }
    }
    if (rect) ctx.restore()
  }

  _drawOverlay() {
    // 测距线与标注
    if (!this.measure.on) return
    const ctx = this.ctx
    const m = this.measure
    const s = this.view.scale
    const ox = this.cssW / 2, oy = this.cssH / 2
    const sx = (x) => (x - this.view.cx) * s + ox
    const sy = (y) => oy - (y - this.view.cy) * s
    if (m.pts.length > 0) {
      ctx.strokeStyle = '#ffeb3b'
      ctx.fillStyle = '#ffeb3b'
      ctx.lineWidth = 1.5 * this.dpr
      for (const p of m.pts) {
        ctx.beginPath()
        ctx.arc(sx(p[0]), sy(p[1]), 4 * this.dpr, 0, Math.PI * 2)
        ctx.fill()
      }
      if (m.pts.length === 2) {
        ctx.beginPath()
        ctx.moveTo(sx(m.pts[0][0]), sy(m.pts[0][1]))
        ctx.lineTo(sx(m.pts[1][0]), sy(m.pts[1][1]))
        ctx.stroke()
        if (m.text) {
          const mx = (sx(m.pts[0][0]) + sx(m.pts[1][0])) / 2
          const my = (sy(m.pts[0][1]) + sy(m.pts[1][1])) / 2
          ctx.font = (12 * this.dpr) + 'px sans-serif'
          ctx.fillStyle = '#000'
          ctx.fillRect(mx - 30, my - 10, 60, 18)
          ctx.fillStyle = '#ffeb3b'
          ctx.textAlign = 'center'
          ctx.fillText(m.text, mx, my)
          ctx.textAlign = 'left'
        }
      }
    }
  }

  // ------------------------------------------------------------------ 交互
  _bindInput() {
    const el = this.canvas
    const handlers = []
    const on = (type, fn, opt) => { el.addEventListener(type, fn, opt); handlers.push([el, type, fn, opt]) }

    on('pointerdown', (e) => {
      if (this.destroyed) return
      el.setPointerCapture(e.pointerId)
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (this.pointers.size === 1) {
        this.gesture = true
        this.gestureStart = { cx: this.view.cx, cy: this.view.cy, scale: this.view.scale, x: e.clientX, y: e.clientY }
      } else if (this.pointers.size === 2) {
        const pts = Array.from(this.pointers.values())
        const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y
        this.pinch = { dist: Math.hypot(dx, dy), cx: this.view.cx, cy: this.view.cy, scale: this.view.scale, mx: (pts[0].x + pts[1].x) / 2, my: (pts[0].y + pts[1].y) / 2 }
      }
      // 测距点击
      if (this.measure.on && this.pointers.size === 1) {
        const rect = el.getBoundingClientRect()
        const dx = (e.clientX - rect.left) - this.cssW / 2
        const dy = this.cssH / 2 - (e.clientY - rect.top)
        const wx = this.view.cx + dx / this.view.scale
        const wy = this.view.cy + dy / this.view.scale
        if (this.measure.pts.length >= 2) this.measure.pts = []
        this.measure.pts.push([wx, wy])
        if (this.measure.pts.length === 2) {
          const d = Math.hypot(this.measure.pts[1][0] - this.measure.pts[0][0], this.measure.pts[1][1] - this.measure.pts[0][1])
          this.measure.text = d.toFixed(2)
        } else {
          this.measure.text = ''
        }
        this._requestFrame()
      }
    })

    on('pointermove', (e) => {
      if (this.destroyed) return
      if (!this.pointers.has(e.pointerId)) return
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (this.pointers.size === 1 && this.gestureStart && !this.measure.on) {
        const dx = e.clientX - this.gestureStart.x
        const dy = e.clientY - this.gestureStart.y
        this.view = {
          cx: this.gestureStart.cx - dx / this.gestureStart.scale,
          cy: this.gestureStart.cy + dy / this.gestureStart.scale,
          scale: this.gestureStart.scale
        }
        this._requestFrame()
      } else if (this.pointers.size === 2 && this.pinch) {
        const pts = Array.from(this.pointers.values())
        const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y
        const dist = Math.hypot(dx, dy)
        const k = dist / this.pinch.dist
        const rect = el.getBoundingClientRect()
        const mx = (pts[0].x + pts[1].x) / 2 - rect.left
        const my = (pts[0].y + pts[1].y) / 2 - rect.top
        const dxs = mx - this.cssW / 2
        const dys = this.cssH / 2 - my
        const wx = this.pinch.cx + dxs / this.pinch.scale
        const wy = this.pinch.cy + dys / this.pinch.scale
        let ns = this.pinch.scale * k
        if (ns < this.fitScale * 0.05) ns = this.fitScale * 0.05
        if (ns > this.fitScale * 200) ns = this.fitScale * 200
        this.view = { cx: wx - dxs / ns, cy: wy - dys / ns, scale: ns }
        this._requestFrame()
      }
    })

    const endPointer = (e) => {
      if (this.destroyed) return
      this.pointers.delete(e.pointerId)
      if (this.pointers.size < 2) this.pinch = null
      if (this.pointers.size === 0) {
        this.gesture = false
        this.gestureStart = null
        this._settle()
      }
    }
    on('pointerup', endPointer)
    on('pointercancel', endPointer)

    on('wheel', (e) => {
      if (this.destroyed) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const dxs = mx - this.cssW / 2
      const dys = this.cssH / 2 - my
      const wx = this.view.cx + dxs / this.view.scale
      const wy = this.view.cy + dys / this.view.scale
      const k = e.deltaY < 0 ? 1.2 : 1 / 1.2
      let ns = this.view.scale * k
      if (ns < this.fitScale * 0.05) ns = this.fitScale * 0.05
      if (ns > this.fitScale * 200) ns = this.fitScale * 200
      this.view = { cx: wx - dxs / ns, cy: wy - dys / ns, scale: ns }
      this._settle()
    }, { passive: false })

    on('dblclick', (e) => {
      if (this.destroyed) return
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const dxs = mx - this.cssW / 2
      const dys = this.cssH / 2 - my
      const wx = this.view.cx + dxs / this.view.scale
      const wy = this.view.cy + dys / this.view.scale
      const k = 2
      const ns = this.view.scale * k
      this.view = { cx: wx - dxs / ns, cy: wy - dys / ns, scale: ns }
      this._settle()
    })

    this._handlers = handlers
  }

  destroy() {
    this.destroyed = true
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
    if (this._snapshot) { try { this._snapshot.close ? this._snapshot.close() : null } catch (e) { /* ignore */ } this._snapshot = null }
    if (this._ro) { try { this._ro.disconnect() } catch (e) { /* ignore */ } }
    this._ro = null
    if (this._handlers) for (const [el, type, fn, opt] of this._handlers) el.removeEventListener(type, fn, opt)
    this._handlers = null
    this.cache.clear()
    this.queue.length = 0
    this.pending.clear()
    this.blob = null
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas)
  }
}

function cssColor(packed) {
  return 'rgb(' + (packed & 255) + ',' + ((packed >> 8) & 255) + ',' + ((packed >> 16) & 255) + ')'
}
