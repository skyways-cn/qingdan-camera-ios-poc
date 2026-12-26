/**
 * 图纸查看器（快速模式）——交互与覆盖层绘制
 * - 单指 / 鼠标左键拖动：平移；双指捏合：缩放并平移；滚轮 / 双击：缩放
 * - 交互期间直接重绘；可见图元过多时由查看器切换为“快照平移缩放”，松手后补画
 * - 文字用 2D 画布绘制在 WebGL 画布上方，屏幕上过小的文字自动省略
 * - 测距：依次点击两点显示距离
 */
import { SNAPSHOT_LIMIT, TEXT_CAP, cssColor } from './shaders'

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

function pos(v, e) {
  const r = v.canvas.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

/** 画布上某点（CSS 像素）对应的图纸坐标 */
export function toDrawing(v, x, y) {
  const s = v.view.scale
  return [v.view.cx + (x * v.dpr - v.W / 2) / s, v.view.cy - (y * v.dpr - v.H / 2) / s]
}

/** 以画布上某点为中心缩放 k 倍 */
export function zoomAt(v, x, y, k, settle) {
  const s = v.view.scale
  const fit = v.fitScale || s
  const k2 = clamp(k, (fit * 1e-4) / s, (fit * 1e7) / s)
  const px = v.view.cx + (x * v.dpr - v.W / 2) / s
  const py = v.view.cy - (y * v.dpr - v.H / 2) / s
  const ns = s * k2
  v.view = { cx: px - (x * v.dpr - v.W / 2) / ns, cy: py + (y * v.dpr - v.H / 2) / ns, scale: ns }
  if (settle) v._settle()
  else v._requestFrame()
}

function down(v, e) {
  if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return
  const p = pos(v, e)
  if (v.pointers.size === 0) v.gestureStart = { view: { ...v.view }, x: p.x, y: p.y, moved: 0 }
  v.pointers.set(e.pointerId, p)
  try { v.canvas.setPointerCapture(e.pointerId) } catch (err) { /* ignore */ }
  if (v.pointers.size === 2) {
    const [a, b] = [...v.pointers.values()]
    v.pinch = { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: { ...v.view } }
  }
}

function move(v, e) {
  const p = v.pointers.get(e.pointerId)
  if (!p) return
  const q = pos(v, e)
  p.x = q.x
  p.y = q.y
  if (v.pointers.size === 1) {
    const g = v.gestureStart
    if (!g) return
    const dx = q.x - g.x, dy = q.y - g.y
    g.moved = Math.max(g.moved, Math.hypot(dx, dy))
    if (!v.gesture) {
      if (g.moved < 4) return
      v.gesture = true
      v.snapshotMode = v.framePrims > SNAPSHOT_LIMIT
    }
    v.view = { cx: g.view.cx - (dx * v.dpr) / g.view.scale, cy: g.view.cy + (dy * v.dpr) / g.view.scale, scale: g.view.scale }
    v._requestFrame()
  } else if (v.pointers.size === 2 && v.pinch) {
    const [a, b] = [...v.pointers.values()]
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
    const g = v.pinch
    if (!v.gesture) {
      v.gesture = true
      v.snapshotMode = v.framePrims > SNAPSHOT_LIMIT
    }
    const fit = v.fitScale || g.view.scale
    const ns = clamp((g.view.scale * dist) / g.dist, fit * 1e-4, fit * 1e7)
    // 起始中点处的图纸内容保持在当前中点
    const px = g.view.cx + (g.mx * v.dpr - v.W / 2) / g.view.scale
    const py = g.view.cy - (g.my * v.dpr - v.H / 2) / g.view.scale
    v.view = { cx: px - (mx * v.dpr - v.W / 2) / ns, cy: py + (my * v.dpr - v.H / 2) / ns, scale: ns }
    v._requestFrame()
  }
}

function up(v, e) {
  const had = v.pointers.has(e.pointerId)
  v.pointers.delete(e.pointerId)
  try { v.canvas.releasePointerCapture(e.pointerId) } catch (err) { /* ignore */ }
  if (v.pointers.size === 1) {
    // 双指变单指：以剩余手指的位置重新起算
    const [a] = [...v.pointers.values()]
    v.pinch = null
    v.gestureStart = { view: { ...v.view }, x: a.x, y: a.y, moved: 10 }
    return
  }
  if (v.pointers.size > 0) return
  v.pinch = null
  if (v.gesture) {
    v._settle()
    return
  }
  if (!had) return
  const p = pos(v, e)
  // 双击放大（触控 / 触控笔；鼠标由 dblclick 处理）
  const now = Date.now()
  if (e.pointerType !== 'mouse' && now - v.lastTap.t < 320 && Math.hypot(p.x - v.lastTap.x, p.y - v.lastTap.y) < 28) {
    v.lastTap = { t: 0, x: 0, y: 0 }
    zoomAt(v, p.x, p.y, 2, true)
    return
  }
  v.lastTap = { t: now, x: p.x, y: p.y }
  if (v.measure.on) {
    const m = v.measure
    if (m.pts.length >= 2) m.pts = []
    m.pts.push(toDrawing(v, p.x, p.y))
    if (m.pts.length === 2) {
      const a = m.pts[0], b = m.pts[1]
      const d = Math.hypot(b[0] - a[0], b[1] - a[1])
      m.text = (d >= 1000 ? Math.round(d).toLocaleString('zh-CN') : d.toFixed(2)) + '（图纸单位）'
    } else m.text = ''
    v._requestFrame()
  }
}

export function bindInput(v) {
  const c = v.canvas
  v.lastTap = { t: 0, x: 0, y: 0 }
  c.style.touchAction = 'none'
  v._handlers = []
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts)
    v._handlers.push([target, type, fn, opts])
  }
  on(c, 'pointerdown', (e) => down(v, e))
  on(c, 'pointermove', (e) => move(v, e))
  on(c, 'pointerup', (e) => up(v, e))
  on(c, 'pointercancel', (e) => up(v, e))
  on(c, 'wheel', (e) => {
    e.preventDefault()
    const p = pos(v, e)
    zoomAt(v, p.x, p.y, Math.exp(-e.deltaY * 0.0015), false)
  }, { passive: false })
  on(c, 'dblclick', (e) => {
    e.preventDefault()
    const p = pos(v, e)
    zoomAt(v, p.x, p.y, 2, true)
  })
  on(c, 'contextmenu', (e) => e.preventDefault())
}

function approxWidth(str) {
  let w = 0
  for (let i = 0; i < str.length; i++) w += str.charCodeAt(i) > 255 ? 1 : 0.62
  return w
}

function fontFor(v, px) {
  const key = Math.round(px)
  let f = v.fontCache.get(key)
  if (!f) { f = `${key}px sans-serif`; v.fontCache.set(key, f) }
  return f
}
function colorFor(v, packed) {
  let c = v.cssCache.get(packed)
  if (!c) { c = cssColor(packed); v.cssCache.set(packed, c) }
  return c
}

/** 绘制一个单元块内的文字，返回绘制的数量 */
function drawChunkText(v, ctx, ch, view, budget) {
  const T = ch.text
  const U = ch.textW
  const S = ch.strs
  const { cx, cy, scale } = view
  const W = v.W, H = v.H
  let drawn = 0
  for (let i = 0; i < T.length; i += 8) {
    if (drawn >= budget) break
    const h = T[i + 2] * scale
    if (h < 4 || h > 3000) continue
    if (!v.layerOn[U[i + 5] & 0xffff]) continue
    const str = S[i / 8]
    if (!str) continue
    const w = approxWidth(str) * h * T[i + 7]
    const x = W / 2 + (T[i] - cx) * scale, y = H / 2 - (T[i + 1] - cy) * scale
    if (x < -w - h || x > W + w + h || y < -w - h || y > H + w + h) continue
    drawn++
    const flags = U[i + 5] >>> 16
    const ah = flags & 3, av = flags >> 2
    ctx.font = fontFor(v, h)
    ctx.fillStyle = colorFor(v, U[i + 4])
    ctx.textAlign = ah === 1 ? 'center' : ah === 2 ? 'right' : 'left'
    ctx.textBaseline = av === 1 ? 'bottom' : av === 2 ? 'middle' : av === 3 ? 'top' : 'alphabetic'
    ctx.save()
    ctx.translate(x, y)
    if (T[i + 3]) ctx.rotate(-T[i + 3])
    if (T[i + 7] !== 1) ctx.scale(T[i + 7], 1)
    ctx.fillText(str, 0, 0)
    ctx.restore()
  }
  return drawn
}

function drawMeasure(v, ctx) {
  const m = v.measure
  const { cx, cy, scale } = v.view
  const sx = (p) => v.W / 2 + (p[0] - cx) * scale
  const sy = (p) => v.H / 2 - (p[1] - cy) * scale
  const r = 4 * v.dpr
  ctx.lineWidth = 1.5 * v.dpr
  ctx.strokeStyle = '#ffd21f'
  ctx.fillStyle = '#ffd21f'
  for (const p of m.pts) { ctx.beginPath(); ctx.arc(sx(p), sy(p), r, 0, Math.PI * 2); ctx.fill() }
  if (m.pts.length === 2) {
    const a = m.pts[0], b = m.pts[1]
    ctx.beginPath(); ctx.moveTo(sx(a), sy(a)); ctx.lineTo(sx(b), sy(b)); ctx.stroke()
    const mx = (sx(a) + sx(b)) / 2, my = (sy(a) + sy(b)) / 2
    ctx.font = `${Math.round(13 * v.dpr)}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const tw = ctx.measureText(m.text).width
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)'
    ctx.fillRect(mx - tw / 2 - 6 * v.dpr, my - 12 * v.dpr, tw + 12 * v.dpr, 24 * v.dpr)
    ctx.fillStyle = '#ffd21f'
    ctx.fillText(m.text, mx, my)
  }
}

/** 每帧绘制覆盖层：文字 + 测距标记 */
export function drawOverlay(v) {
  const ctx = v.tctx
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, v.W, v.H)
  let total = 0
  for (const t of v.textLists) for (const ch of t.list) if (ch.text) total += ch.text.length / 8
  v.textCount = total
  // 拖动时文字过多则先不画，松手后再补上，保证拖动流畅
  const skipAll = v.gesture && total > 400
  let budget = TEXT_CAP
  let drawn = 0
  if (!skipAll) {
    for (const t of v.textLists) {
      const { list, view, rect } = t
      if (rect) { ctx.save(); ctx.beginPath(); ctx.rect(rect[0], v.H - rect[1] - rect[3], rect[2], rect[3]); ctx.clip() }
      for (const ch of list) { if (ch.text) drawn += drawChunkText(v, ctx, ch, view, budget - drawn) }
      if (rect) ctx.restore()
    }
  }
  const note = skipAll || (total > TEXT_CAP && drawn >= TEXT_CAP) ? '文字较密，拖动或放大后查看' : ''
  if (note !== v.textNote) { v.textNote = note; v._emit() }
  if (v.measure.on) drawMeasure(v, ctx)
}
