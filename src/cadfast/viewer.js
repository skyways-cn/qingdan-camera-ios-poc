/**
 * 轻量 WebGL2 图纸查看器（快速模式）——核心：初始化、读取几何包、按需加载网格单元、渲染。
 * 交互（拖动 / 双指缩放 / 测距）与文字绘制见 viewerInput.js。
 *
 * 渲染策略：
 *   - 只读取并上传屏幕范围内的单元数据（按缩放级别自动合并相邻单元），显存有上限并按最近使用淘汰
 *   - 拖动 / 缩放时直接重绘；可见图元过多时改为“快照平移缩放”，松手后再补画
 *   - 圆弧按当前缩放级别在 CPU 侧细分成线段后交给 GPU；线宽固定为屏幕像素，不随缩放变粗
 *   - 场景先绘制到离屏纹理，再整幅贴到画布：交互快照复用同一张纹理
 */
import { LINE_VS, LINE_FS, TRI_VS, TRI_FS, BLIT_VS, BLIT_FS, GPU_BUDGET, SNAPSHOT_LIMIT, MAX_VISIBLE_CHUNKS, tessellateArcs } from './shaders'
import { program } from './shaders'
import { PACK_MAGIC } from './pack'
import { bindInput, drawOverlay } from './viewerInput'

const WEBGL2_MSG = '当前设备 WebView 不支持 WebGL2 图形渲染，无法在应用内查看图纸，请用外部应用打开'
const MAX_ACTIVE_LOADS = 2
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
const CELL = 7

export class FastCadViewer {
  constructor(container, opts = {}) {
    this.container = container
    this.opts = opts || {}
    this.onState = opts.onState || null
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'gcf-canvas'
    this.textCanvas = document.createElement('canvas')
    this.textCanvas.className = 'gcf-text'
    container.appendChild(this.canvas)
    container.appendChild(this.textCanvas)
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
    if (!gl) {
      this.destroy()
      throw new Error(WEBGL2_MSG)
    }
    this.gl = gl
    this.tctx = this.textCanvas.getContext('2d')
    this.progLine = program(gl, LINE_VS, LINE_FS)
    this.progTri = program(gl, TRI_VS, TRI_FS)
    this.progBlit = program(gl, BLIT_VS, BLIT_FS)
    this.fbo = gl.createFramebuffer()
    this.tex = gl.createTexture()
    this.layerTex = gl.createTexture()
    this.dpr = 1
    this.W = 1
    this.H = 1
    this.cssW = 0
    this.cssH = 0
    this.view = { cx: 0, cy: 0, scale: 1 }
    this.snapView = { cx: 0, cy: 0, scale: 1 }
    this.gesture = false
    this.snapshotMode = false
    this.layoutIdx = 0
    this.modelIdx = 0
    this.measure = { on: false, pts: [], text: '' }
    this.destroyed = false
    this.blob = null
    this.layers = []
    this.layouts = []
    this.layerOn = new Uint8Array(256)
    this.layerOn.fill(255)
    this.cache = new Map()
    this.pending = new Set()
    this.queue = []
    this.active = 0
    this.gpuBytes = 0
    this.tick = 0
    this.framePrims = 0
    this.textLists = []
    this.textNote = ''
    this.rafId = 0
    this.pointers = new Map()
    this.gestureStart = null
    this.pinch = null
    this.cssCache = new Map()
    this.fontCache = new Map()
    bindInput(this)
    this._resize()
    this._ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this._resize()) : null
    if (this._ro) this._ro.observe(container)
    this._onLost = (e) => { e.preventDefault(); if (this.opts.onError) this.opts.onError(new Error('图形渲染中断，请重新打开图纸')) }
    this.canvas.addEventListener('webglcontextlost', this._onLost)
  }

  // ------------------------------------------------------------------ 画布与图层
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
    this.textCanvas.width = this.W
    this.textCanvas.height = this.H
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (this.blob) this._requestFrame()
  }

  _uploadLayerTex() {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.layerTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.layerOn.length, 1, 0, gl.RED, gl.UNSIGNED_BYTE, this.layerOn)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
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
    this.layerOn = new Uint8Array(Math.max(256, this.layers.length))
    // 纹理为无符号归一化（1 字节 = 1/255），可见必须写 255
    this.layers.forEach((l, i) => { this.layerOn[i] = l[2] ? 255 : 0 })
    this.layouts = meta.layouts.map((lm, i) => ({
      name: lm.name, model: !!lm.model, ext: lm.ext, viewports: lm.viewports || [], counts: lm.counts || {},
      dirOff: tab[i * 10], dataOff: tab[i * 10 + 1], cols: tab[i * 10 + 2], rows: tab[i * 10 + 3],
      cells: tab[i * 10 + 4], bytes: tab[i * 10 + 5],
      x0: tabF[i * 10 + 6], y0: tabF[i * 10 + 7], cw: tabF[i * 10 + 8], ch: tabF[i * 10 + 9],
      dir: null
    }))
    for (const L of this.layouts) L.dir = new Uint32Array(await blob.slice(L.dirOff, L.dataOff).arrayBuffer())
    let mi = this.layouts.findIndex(l => l.model)
    if (mi < 0) mi = 0
    this.modelIdx = mi
    this._uploadLayerTex()
    this.setLayout(mi)
  }

  getLayouts() { return this.layouts.map((l, i) => ({ name: l.name, model: l.model, index: i })) }
  getLayers() { return this.layers.map((l, i) => ({ name: l[0], color: l[1], on: !!this.layerOn[i] })) }

  setLayout(i) {
    if (!this.layouts[i]) return
    this.layoutIdx = i
    this.fitTo(this.layouts[i].ext)
    this._requestFrame()
    this._emit()
  }

  fitTo(ext) {
    const w = Math.max(ext[2] - ext[0], 1e-9)
    const h = Math.max(ext[3] - ext[1], 1e-9)
    let s = Math.min(this.W / w, this.H / h) * 0.92
    if (!(isFinite(s) && s > 0)) s = 1
    this.view = { cx: (ext[0] + ext[2]) / 2, cy: (ext[1] + ext[3]) / 2, scale: s }
    this.fitScale = s
  }

  fit() {
    this.fitTo(this.layouts[this.layoutIdx].ext)
    this._settle()
  }

  setLayerVisible(i, on) {
    if (i < 0 || i >= this.layerOn.length) return
    this.layerOn[i] = on ? 255 : 0
    this._uploadLayerTex()
    this._requestFrame()
  }

  zoomBy(k) {
    const v = this.view
    this.view = { cx: v.cx, cy: v.cy, scale: v.scale * k }
    this._settle()
  }

  setMeasure(on) {
    this.measure = { on: !!on, pts: [], text: '' }
    this.canvas.style.cursor = on ? 'crosshair' : ''
    this._requestFrame()
  }

  _emit() {
    if (this.onState) {
      try { this.onState({ loading: this.queue.length + this.active, textNote: this.textNote, layout: this.layoutIdx }) } catch (e) { /* ignore */ }
    }
  }

  // ------------------------------------------------------------------ 单元加载
  _cellBytes(dir, d) {
    const b = d * CELL
    return dir[b + 1] * 24 + dir[b + 2] * 28 + dir[b + 3] * 32 + dir[b + 4] * 16 + dir[b + 5] * 32 + dir[b + 6]
  }

  /** 取已缓存的单元块；未加载则排队，返回 null */
  _chunk(li, level, c0, r0, c1, r1, global) {
    const key = li + ':' + (global ? 'g' : level + ':' + c0 + ',' + r0 + ',' + c1 + ',' + r1)
    const ch = this.cache.get(key)
    if (ch) { ch.lastUse = ++this.tick; return ch }
    if (!this.pending.has(key)) {
      this.pending.add(key)
      this.queue.push({ li, level, c0, r0, c1, r1, key, global })
      this._pump()
    }
    return null
  }

  _pump() {
    while (this.active < MAX_ACTIVE_LOADS && this.queue.length) {
      const job = this.queue.shift()
      this.active++
      this._emit()
      this._load(job)
        .then((ch) => { this.active--; this.pending.delete(job.key); this._requestFrame(); this._emit(); this._pump() })
        .catch((e) => { this.active--; this.pending.delete(job.key); console.error('[FastCadViewer]', e); this._emit(); this._pump() })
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
    if (end < 0) return this._upload({ key: job.key, empty: true, nLine: 0, nArc: 0, nTri: 0, text: null, bytes: 0 })

    // 每个单元末尾都有补位（4 字节对齐），读取范围按对齐后的边界取，保证 Float32Array 视图合法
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
    const arcs = new Float32Array(nArc * 7)
    const tris = new Float32Array(nTri * 8)
    const text = new Float32Array(nText * 8)
    const strs = new Array(nText)
    const dec = new TextDecoder()
    let li = 0, ai = 0, ti = 0, xi = 0
    for (const p of parts) {
      let q = (p.off - start) / 4
      if (p.nl) { lines.set(src.subarray(q, q + p.nl * 6), li); li += p.nl * 6; q += p.nl * 6 }
      if (p.na) { arcs.set(src.subarray(q, q + p.na * 7), ai); ai += p.na * 7; q += p.na * 7 }
      if (p.nt) { tris.set(src.subarray(q, q + p.nt * 8), ti); ti += p.nt * 8; q += p.nt * 8 }
      if (p.np) {
        for (let k = 0; k < p.np; k++, q += 4) { lines[li++] = src[q]; lines[li++] = src[q + 1]; lines[li++] = src[q]; lines[li++] = src[q + 1]; lines[li++] = srcW[q + 2]; lines[li++] = srcW[q + 3] }
      }
      if (p.ntx) {
        text.set(src.subarray(q, q + p.ntx * 8), xi)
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
    return this._upload({ key: job.key, nLine: nLine + nPoint, nArc, nTri, lines, arcs, tris, text, textW: new Uint32Array(text.buffer), strs, bytes: 0 })
  }

  _deleteChunk(ch) {
    const gl = this.gl
    for (const k of ['lineVBO', 'triVBO', 'arcVBO']) if (ch[k]) { gl.deleteBuffer(ch[k]); ch[k] = null }
    for (const k of ['lineVAO', 'triVAO', 'arcVAO']) if (ch[k]) { gl.deleteVertexArray(ch[k]); ch[k] = null }
    this.gpuBytes -= ch.bytes || 0
    if (this.gpuBytes < 0) this.gpuBytes = 0
  }

  _upload(ch) {
    const gl = this.gl
    ch.lastUse = ++this.tick
    ch.arcScale = 0
    ch.arcN = 0
    if (!ch.empty) {
      ch.lineVBO = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, ch.lineVBO)
      gl.bufferData(gl.ARRAY_BUFFER, ch.lines, gl.STATIC_DRAW)
      ch.lineVAO = gl.createVertexArray()
      gl.bindVertexArray(ch.lineVAO)
      this._lineAttribs()
      if (ch.nTri) {
        ch.triVBO = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, ch.triVBO)
        gl.bufferData(gl.ARRAY_BUFFER, ch.tris, gl.STATIC_DRAW)
        ch.triVAO = gl.createVertexArray()
        gl.bindVertexArray(ch.triVAO)
        for (let a = 0; a < 4; a++) {
          gl.enableVertexAttribArray(a)
          gl.bindBuffer(gl.ARRAY_BUFFER, ch.triVBO)
          gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 32, a * 8)
          gl.vertexAttribDivisor(a, 1)
        }
      }
      ch.arcVBO = gl.createBuffer()
      ch.arcVAO = gl.createVertexArray()
      gl.bindVertexArray(ch.arcVAO)
      this._lineAttribs(ch.arcVBO)
      ch.bytes = ch.lines.byteLength + ch.tris.byteLength + ch.arcs.byteLength
      ch.lines = null
      ch.tris = null
      gl.bindVertexArray(null)
    }
    this.cache.set(ch.key, ch)
    this._evict()
    return ch
  }

  _lineAttribs(vbo) {
    const gl = this.gl
    if (vbo) gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0)
    gl.vertexAttribDivisor(0, 1)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16)
    gl.vertexAttribDivisor(1, 1)
  }

  _evict() {
    if (this.gpuBytes <= GPU_BUDGET) return
    const keep = new Set()
    for (const t of this.textLists) for (const ch of t.list) keep.add(ch.key)
    while (this.gpuBytes > GPU_BUDGET) {
      let oldest = null
      for (const ch of this.cache.values()) { if (!keep.has(ch.key) && (!oldest || ch.lastUse < oldest.lastUse)) oldest = ch }
      if (!oldest) break
      this.cache.delete(oldest.key)
      this._deleteChunk(oldest)
    }
  }

  _syncArcs(ch, scale) {
    if (!ch.arcs || !ch.nArc) return
    const ratio = scale / (ch.arcScale || 0)
    if (ch.arcScale && ratio < 1.3 && ratio > 0.77) return
    const segs = tessellateArcs(ch.arcs, scale, 1.4)
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, ch.arcVBO)
    gl.bufferData(gl.ARRAY_BUFFER, segs, gl.DYNAMIC_DRAW)
    ch.arcN = segs.length / 6
    ch.arcScale = scale
  }

  // ------------------------------------------------------------------ 渲染
  _requestFrame() {
    if (this.rafId || this.destroyed) return
    this.rafId = requestAnimationFrame(() => { this.rafId = 0; this._frame() })
  }

  _settle() {
    this.gesture = false
    for (const ch of this.cache.values()) ch.arcScale = 0
    this._requestFrame()
  }

  _frame() {
    if (this.destroyed || !this.blob) return
    if (this.gesture && this.snapshotMode) {
      this._blit(true)
      const ctx = this.tctx
      ctx.clearRect(0, 0, this.W, this.H)
      return
    }
    this._renderScene()
    this._blit(false)
    drawOverlay(this)
  }

  _renderScene() {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, this.W, this.H)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.disable(gl.SCISSOR_TEST)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.layerTex)
    this.framePrims = 0
    this.textLists = []
    this._drawLayout(this.layoutIdx, this.view, null)
    const L = this.layouts[this.layoutIdx]
    if (!L.model && L.viewports.length) {
      const s = this.view.scale
      for (const vp of L.viewports) {
        if (!(vp[6] > 0) || !(vp[3] > 0)) continue
        const left = (vp[0] - vp[2] / 2 - this.view.cx) * s + this.W / 2
        const right = (vp[0] + vp[2] / 2 - this.view.cx) * s + this.W / 2
        const bottom = this.H / 2 - (vp[1] + vp[3] / 2 - this.view.cy) * s
        const top = this.H / 2 - (vp[1] - vp[3] / 2 - this.view.cy) * s
        const rect = [Math.round(left), Math.round(bottom), Math.round(right - left), Math.round(top - bottom)]
        if (rect[2] <= 0 || rect[3] <= 0) continue
        const scale = (s * vp[3]) / vp[6]
        this._drawLayout(this.modelIdx, { cx: vp[4], cy: vp[5], scale }, rect)
      }
    }
    gl.disable(gl.SCISSOR_TEST)
    this.snapView = { cx: this.view.cx, cy: this.view.cy, scale: this.view.scale }
  }

  _drawLayout(li, view, rect) {
    const L = this.layouts[li]
    const list = this._visibleChunks(li, view, rect)
    if (!list.length) return
    const gl = this.gl
    const setView = (pr) => {
      const hx = Math.fround(view.cx), hy = Math.fround(view.cy)
      gl.uniform2f(pr.uCenterHi, hx, hy)
      gl.uniform2f(pr.uCenterLo, view.cx - hx, view.cy - hy)
      gl.uniform2f(pr.uScale, view.scale, view.scale)
      gl.uniform2f(pr.uViewport, this.W, this.H)
      gl.uniform1i(pr.uLayerTex, 0)
    }
    if (rect) { gl.enable(gl.SCISSOR_TEST); gl.scissor(rect[0], rect[1], rect[2], rect[3]) }
    const T = this.progTri
    gl.useProgram(T.p)
    setView(T.u)
    gl.uniform1f(T.u.uAlpha, 0.6)
    for (const ch of list) {
      if (ch.nTri) { gl.bindVertexArray(ch.triVAO); gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, ch.nTri) }
    }
    const P = this.progLine
    gl.useProgram(P.p)
    setView(P.u)
    gl.uniform1f(P.u.uHalf, 0.62 * this.dpr)
    gl.uniform1f(P.u.uPoint, 1.5 * this.dpr)
    for (const ch of list) {
      this.framePrims += ch.nLine + ch.nTri
      if (ch.nLine) { gl.bindVertexArray(ch.lineVAO); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, ch.nLine) }
      if (ch.nArc) {
        this._syncArcs(ch, view.scale)
        if (ch.arcN) { gl.bindVertexArray(ch.arcVAO); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, ch.arcN); this.framePrims += ch.arcN }
      }
    }
    gl.bindVertexArray(null)
    if (rect) gl.disable(gl.SCISSOR_TEST)
    this.textLists.push({ list, view, rect })
  }

  /** 计算当前视野需要的单元块（全局块 + 可见网格），返回已缓存的部分，其余排队加载 */
  _visibleChunks(li, view, rect) {
    const L = this.layouts[li]
    const s = view.scale
    let hw = this.W / (2 * s), hh = this.H / (2 * s), cx = view.cx, cy = view.cy
    if (rect) {
      hw = rect[2] / (2 * s)
      hh = rect[3] / (2 * s)
      cx = view.cx + (rect[0] + rect[2] / 2 - this.W / 2) / s
      cy = view.cy - (rect[1] + rect[3] / 2 - this.H / 2) / s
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
    // 选择合适的合并级别，使可见单元块数量不超过 MAX_VISIBLE_CHUNKS
    let level = 0
    while (level < 6) {
      const t = 1 << level
      if ((Math.floor(cB / t) - Math.floor(cA / t) + 1) * (Math.floor(rB / t) - Math.floor(rA / t) + 1) <= MAX_VISIBLE_CHUNKS) break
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

  _blit(snapshot) {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.W, this.H)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.BLEND)
    const B = this.progBlit
    gl.useProgram(B.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.uniform1i(B.u.uTex, 0)
    gl.uniform2f(B.u.uSize, this.W, this.H)
    if (snapshot) {
      const s0 = this.snapView, s1 = this.view
      gl.uniform2f(B.u.uOff, (s0.cx - s1.cx) * s1.scale, (s0.cy - s1.cy) * s1.scale)
      gl.uniform1f(B.u.uZoom, s1.scale / s0.scale)
      gl.uniform1f(B.u.uSnap, 1)
    } else {
      gl.uniform1f(B.u.uSnap, 0)
    }
    gl.bindVertexArray(null)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  destroy() {
    this.destroyed = true
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
    if (this._ro) { try { this._ro.disconnect() } catch (e) { /* ignore */ } }
    this._ro = null
    if (this._handlers) for (const [t, type, fn, o] of this._handlers) t.removeEventListener(type, fn, o)
    this._handlers = null
    if (this.canvas && this._onLost) this.canvas.removeEventListener('webglcontextlost', this._onLost)
    const gl = this.gl
    if (gl) {
      try {
        for (const ch of this.cache.values()) this._deleteChunk(ch)
        gl.deleteFramebuffer(this.fbo)
        gl.deleteTexture(this.tex)
        gl.deleteTexture(this.layerTex)
        gl.deleteProgram(this.progLine.p)
        gl.deleteProgram(this.progTri.p)
        gl.deleteProgram(this.progBlit.p)
        const lose = gl.getExtension('WEBGL_lose_context')
        if (lose) lose.loseContext()
      } catch (e) { /* ignore */ }
    }
    this.cache.clear()
    this.queue.length = 0
    this.blob = null
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas)
    if (this.textCanvas && this.textCanvas.parentNode) this.textCanvas.parentNode.removeChild(this.textCanvas)
  }
}
