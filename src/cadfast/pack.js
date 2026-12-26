/**
 * 紧凑几何包（GC Fast Pack，格式 GCPF v1）
 *
 * 把 acad-ts 解析出的图纸对象一次性“摊平”成只含绘制数据的二进制包：
 *   - 线段：4 个 float32 坐标 + 颜色 + 元信息（24 字节）
 *   - 圆弧：圆心 / 半径 / 起始角 / 圆心角 + 颜色 + 元信息（28 字节，查看时按缩放级别细分）
 *   - 三角形（实心填充 / 宽线 / 二维实体）：3 个顶点 + 颜色 + 元信息（32 字节）
 *   - 点：坐标 + 颜色 + 元信息（16 字节）
 *   - 文字：位置 / 字高 / 旋转 / 颜色 / 图层 / 对齐 / 字符串（32 字节 + UTF-8）
 * 每个布局按网格单元分箱存放（线段按单元精确裁切，其余按包围盒归入所碰到的单元，
 * 跨度太大的图元放进“全局桶”），查看时只读取屏幕范围内的单元数据绘制。
 *
 * 二进制布局：
 *   [16 字节文件头][JSON 元数据（补空格，4 字节对齐）][布局表][布局 1 目录][布局 1 数据]…
 * 文件头：magic / 版本 / JSON 字节数 / 保留
 * 布局表：布局数 + 每个布局 6 个 uint32（目录偏移 / 数据偏移 / 列数 / 行数 / 单元数 / 数据字节数）
 *         与 4 个 float32（网格原点 x、y / 单元宽、高）
 * 目录项（7 个 uint32，28 字节）：数据偏移(相对本布局数据起点，字节) / 线段数 / 圆弧数 / 三角形数 /
 *         点数 / 文字数 / 字符串字节数
 * 元信息 = 图层序号(低 16 位) | 类型(高 16 位：0 普通线，1 点)
 *
 * 该模块只做纯计算，不依赖 DOM，可在 Worker 中运行。
 */

export const PACK_MAGIC = 0x46434347 // 'GCPF'（小端字节序）
export const PACK_VERSION = 1
export const HEADER_BYTES = 16
const TWO_PI = Math.PI * 2
const MAX_PRIMITIVES = 5000000 // 线段 / 圆弧 / 三角形总数上限，超出视为图纸过于复杂
export const TOO_COMPLEX = '图纸过于复杂，图元数量超出应用内查看上限，请精简后重试，或用外部 CAD 应用打开'
const TOO_MANY_CELLS = 32 // 图元包围盒碰到的网格单元超过该值时放入“全局桶”
const COORD_LIMIT = 1e12
const DIR_WORDS = 7
const ENC = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

/** 可增长的紧凑数组（同一块缓冲上的 u32 / f32 视图），n 为已用字数（4 字节） */
class Sink {
  constructor(cap = 4096) {
    this.w = new Uint32Array(cap)
    this.f = new Float32Array(this.w.buffer)
    this.n = 0
  }
  grow(k) {
    if (this.n + k <= this.w.length) return
    const size = Math.max(this.n + k, this.w.length * 2)
    const w = new Uint32Array(size)
    w.set(this.w.subarray(0, this.n))
    this.w = w
    this.f = new Float32Array(w.buffer)
  }
  push6(a, b, c, d, e, g) {
    this.grow(6)
    const p = this.n, f = this.f
    f[p] = a; f[p + 1] = b; f[p + 2] = c; f[p + 3] = d
    this.w[p + 4] = e; this.w[p + 5] = g
    this.n = p + 6
  }
  push7(a, b, c, d, e, g, h) {
    this.grow(7)
    const p = this.n, f = this.f
    f[p] = a; f[p + 1] = b; f[p + 2] = c; f[p + 3] = d; f[p + 4] = e
    this.w[p + 5] = g; this.w[p + 6] = h
    this.n = p + 7
  }
  push8(a, b, c, d, e, g, h, i) {
    this.grow(8)
    const p = this.n, f = this.f
    f[p] = a; f[p + 1] = b; f[p + 2] = c; f[p + 3] = d; f[p + 4] = e; f[p + 5] = g
    this.w[p + 6] = h; this.w[p + 7] = i
    this.n = p + 8
  }
  push4(a, b, c, d) {
    this.grow(4)
    const p = this.n
    this.f[p] = a; this.f[p + 1] = b
    this.w[p + 2] = c; this.w[p + 3] = d
    this.n = p + 4
  }
}

const isNum = v => typeof v === 'number' && isFinite(v)
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
function P2(p) {
  if (isNum(p.x)) return [p.x, p.y]
  return [p[0] || 0, p[1] || 0]
}

// ---------------------------------------------------------------------------
// 颜色
// ---------------------------------------------------------------------------
/** RGB → 0xAABBGGRR；黑色背景下过暗的颜色适当提亮，避免“看不见” */
export function packColor(r, g, b) {
  const mx = Math.max(r, g, b)
  if (mx < 70) {
    const k = mx <= 8 ? 0.55 : 0.25 + 0.3 * (1 - mx / 70)
    r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k
  }
  return (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0
}

/** 取颜色对象的 RGB；ByLayer / ByBlock 返回 null */
function rgbOfColor(c) {
  if (!c) return null
  try {
    if (c.isByLayer || c.isByBlock) return null
    if (isNum(c.r) && isNum(c.g) && isNum(c.b)) return [c.r, c.g, c.b]
    const q = c.getRgb ? c.getRgb() : null
    if (q && q.length >= 3) return [q[0], q[1], q[2]]
  } catch (e) { /* ignore */ }
  return null
}

// ---------------------------------------------------------------------------
// 二维仿射变换（x' = a*x + c*y + e，y' = b*x + d*y + f）
// ---------------------------------------------------------------------------
const IDENTITY = [1, 0, 0, 1, 0, 0]
function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ]
}

/** 凸度圆弧：返回 [cx, cy, r, a0, sweep]（逆时针），失败返回 null */
function bulgeArc(x1, y1, x2, y2, bulge) {
  const chord = Math.hypot(x2 - x1, y2 - y1)
  if (!(chord > 0) || !bulge) return null
  const theta = 4 * Math.atan(bulge)
  if (Math.abs(theta) < 1e-9) return null
  const radius = chord / (2 * Math.sin(Math.abs(theta) / 2))
  const d = Math.sqrt(Math.max(0, radius * radius - (chord * chord) / 4))
  const sign = bulge > 0 ? -1 : 1
  const cx = (x1 + x2) / 2 + (sign * d * (y2 - y1)) / chord
  const cy = (y1 + y2) / 2 - (sign * d * (x2 - x1)) / chord
  const a1 = Math.atan2(y1 - cy, x1 - cx)
  const a2 = Math.atan2(y2 - cy, x2 - cx)
  return [cx, cy, radius, theta > 0 ? a1 : a2, Math.abs(theta)]
}

function normalizeSweep(a0, a1, ccw = true) {
  let sweep = ccw ? a1 - a0 : a0 - a1
  if (!(sweep > 1e-9)) sweep = TWO_PI
  return sweep > TWO_PI ? TWO_PI : sweep
}

/** 弦长目标：使矢高约为 tol */
function chordFor(r, tol) {
  const t = Math.min(tol, r * 0.2)
  return 2 * Math.sqrt(Math.max(2 * r * t - t * t, r * r * 1e-6))
}

/** 按弦长把圆弧展开成点（含首尾） */
function arcPoints(cx, cy, r, a0, sweep, chord, out) {
  const n = clamp(Math.ceil((sweep * r) / Math.max(chord, r * 1e-4)), 4, 720)
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a))
  }
}

// ---------------------------------------------------------------------------
// 样条
// ---------------------------------------------------------------------------
function catmullRom(P) {
  const out = []
  const n = P.length
  for (let i = 0; i < n - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(n - 1, i + 2)]
    for (let s = 0; s < 8; s++) {
      const t = s / 8, t2 = t * t, t3 = t2 * t
      out.push(
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
      )
    }
  }
  const last = P[n - 1]
  out.push(last[0], last[1])
  return out
}

/** 样条 → 折线点（扁平数组）；失败返回 null */
function splinePolyline(sp, tol) {
  const ctrl = (sp.controlPoints || []).map(P2)
  const fit = (sp.fitPoints || []).map(P2)
  if (ctrl.length < 2) return fit.length >= 2 ? catmullRom(fit) : null
  const n = ctrl.length - 1
  const deg = clamp(sp.degree || 3, 1, n)
  let U = sp.knots && sp.knots.length >= n + deg + 1 ? sp.knots : null
  if (!U) {
    U = []
    for (let i = 0; i <= deg; i++) U.push(0)
    for (let i = 1; i <= n - deg; i++) U.push(i / (n - deg + 1))
    for (let i = 0; i <= deg; i++) U.push(1)
  }
  const W = sp.weights && sp.weights.length === n + 1 ? sp.weights : null
  const d = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
  const out = []
  const evalPt = (u) => {
    let k = deg
    while (k < n && u >= U[k + 1]) k++
    for (let j = 0; j <= deg; j++) {
      const w = W ? (W[k - deg + j] || 1) : 1
      const p = ctrl[k - deg + j]
      d[j][0] = p[0] * w; d[j][1] = p[1] * w; d[j][2] = w
    }
    for (let r = 1; r <= deg; r++) {
      for (let j = deg; j >= r; j--) {
        const i = k - deg + j
        const den = U[i + deg - r + 1] - U[i]
        const a = den === 0 ? 0 : (u - U[i]) / den
        d[j][0] = (1 - a) * d[j - 1][0] + a * d[j][0]
        d[j][1] = (1 - a) * d[j - 1][1] + a * d[j][1]
        d[j][2] = (1 - a) * d[j - 1][2] + a * d[j][2]
      }
    }
    const w = d[deg][2] || 1
    out.push(d[deg][0] / w, d[deg][1] / w)
  }
  for (let k = deg; k <= n; k++) {
    if (!(U[k + 1] > U[k])) continue
    const a = ctrl[k], b = ctrl[Math.min(k + 1, n)]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const steps = clamp(Math.ceil(Math.sqrt(len / Math.max(tol, 1e-9) / 8)), 2, 48)
    for (let i = k === deg ? 0 : 1; i <= steps; i++) evalPt(U[k] + ((U[k + 1] - U[k]) * i) / steps)
  }
  return out.length >= 4 ? out : null
}

// ---------------------------------------------------------------------------
// 多边形三角化（带孔，耳切法）
// ---------------------------------------------------------------------------
function area2(p) {
  let a = 0
  for (let i = 0, n = p.length; i < n; i += 2) {
    const j = (i + 2) % n
    a += p[i] * p[j + 1] - p[j] * p[i + 1]
  }
  return a / 2
}
function reversePts(p) {
  const o = new Array(p.length)
  for (let i = 0, n = p.length; i < n; i += 2) { o[i] = p[n - i - 2]; o[i + 1] = p[n - i - 1] }
  return o
}
function cross(ax, ay, bx, by, px, py) { return (bx - ax) * (py - ay) - (by - ay) * (px - ax) }
function segIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const r1 = cross(cx, cy, dx, dy, ax, ay), r2 = cross(cx, cy, dx, dy, bx, by)
  const r3 = cross(ax, ay, bx, by, cx, cy), r4 = cross(ax, ay, bx, by, dx, dy)
  return ((r1 > 0 && r2 < 0) || (r1 < 0 && r2 > 0)) && ((r3 > 0 && r4 < 0) || (r3 < 0 && r4 > 0))
}
function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
  const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0
  return !(neg && pos)
}
function pointInLoop(px, py, loop) {
  let inside = false
  for (let i = 0, j = loop.length - 2, n = loop.length; i < n; j = i, i += 2) {
    const xi = loop[i], yi = loop[i + 1], xj = loop[j], yj = loop[j + 1]
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
/** 把孔桥接进外环，失败返回 null */
function bridgeHole(poly, hole) {
  let hi = 0
  for (let i = 2; i < hole.length; i += 2) if (hole[i] > hole[hi]) hi = i
  const hx = hole[hi], hy = hole[hi + 1]
  const n = poly.length
  for (let i = 0; i < n; i += 2) {
    const px = poly[i], py = poly[i + 1]
    let ok = true
    for (let k = 0; k < n && ok; k += 2) {
      if (k === i || (k + 2) % n === i) continue
      if (segIntersect(px, py, hx, hy, poly[k], poly[k + 1], poly[(k + 2) % n], poly[(k + 3) % n])) ok = false
    }
    if (!ok) continue
    const out = []
    for (let k = 0; k <= i + 1; k++) out.push(poly[k])
    const hn = hole.length
    for (let k = 0; k <= hn; k += 2) { const idx = (hi + k) % hn; out.push(hole[idx], hole[idx + 1]) }
    for (let k = i; k < n; k++) out.push(poly[k])
    return out
  }
  return null
}
function earClip(poly, tris) {
  const idx = []
  for (let i = 0; i < poly.length; i += 2) idx.push(i)
  let guard = idx.length * idx.length + 100
  let i = 0
  while (idx.length > 3 && guard-- > 0) {
    const n = idx.length
    const ia = idx[(i + n - 1) % n], ib = idx[i], ic = idx[(i + 1) % n]
    const ax = poly[ia], ay = poly[ia + 1], bx = poly[ib], by = poly[ib + 1], cx = poly[ic], cy = poly[ic + 1]
    const cr = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    let ok = cr > 1e-12
    if (ok) {
      for (let k = 0; k < n && ok; k++) {
        const p = idx[k]
        if (p === ia || p === ib || p === ic) continue
        if (pointInTri(poly[p], poly[p + 1], ax, ay, bx, by, cx, cy)) ok = false
      }
    }
    if (ok) { tris.push(ax, ay, bx, by, cx, cy); idx.splice(i, 1); i = 0 } else i = (i + 1) % n
  }
  if (idx.length === 3) tris.push(poly[idx[0]], poly[idx[0] + 1], poly[idx[1]], poly[idx[1] + 1], poly[idx[2]], poly[idx[2] + 1])
  return tris.length > 0
}

/**
 * 多个闭合环 → 三角形扁平数组。按包含关系区分外环与孔，失败返回 null
 */
export function triangulateLoops(loops) {
  const rings = loops.filter(l => l && l.length >= 6 && Math.abs(area2(l)) > 1e-12)
  if (!rings.length) return null
  const areas = rings.map(l => Math.abs(area2(l)))
  // depth[i]：包含第 i 环的环数量（偶数为外环）
  const depth = rings.map((l, i) => rings.reduce((acc, o, j) => (j !== i && areas[j] > areas[i] && pointInLoop(l[0], l[1], o) ? acc + 1 : acc), 0))
  const tris = []
  let any = false
  for (let i = 0; i < rings.length; i++) {
    if (depth[i] % 2) continue
    const ring = rings[i]
    const outer = area2(ring) > 0 ? ring.slice() : reversePts(ring)
    let poly = outer
    for (let j = 0; j < rings.length; j++) {
      if (depth[j] !== depth[i] + 1 || !pointInLoop(rings[j][0], rings[j][1], outer)) continue
      const hole = area2(rings[j]) > 0 ? reversePts(rings[j]) : rings[j].slice()
      if (poly.length + hole.length > 20000) break
      const merged = bridgeHole(poly, hole)
      if (merged) poly = merged
    }
    if (earClip(poly, tris)) any = true
  }
  return any ? tris : null
}

/** 粗略估算字符串显示宽度（单位：字高） */
export function approxWidth(str) {
  let w = 0
  for (let i = 0; i < str.length; i++) w += str.charCodeAt(i) > 255 ? 1 : 0.62
  return w
}

/** 清理 TEXT 特殊字符 */
function cleanText(s) {
  return String(s || '')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%(\d{3})/g, (m, d) => { try { return String.fromCharCode(parseInt(d, 10)) } catch (e) { return '' } })
    .replace(/[\r\n]+/g, ' ').trim()
}

/** 清理 MTEXT 格式码，按行返回 */
export function mtextToLines(value) {
  let t = String(value || '')
  t = t.replace(/\\\\/g, '\u0001').replace(/\\[PpXx]/g, '\n').replace(/\\~/g, ' ')
  t = t.replace(/\\S([^;^]*)[\^/\\]([^;]*);/g, '$1/$2')
  t = t.replace(/\\[A-Za-z][^\\;{}]*;/g, '')
  t = t.replace(/[{}]/g, '').replace(/\u0001/g, '\\').replace(/\r/g, '')
  return t.split('\n').map(l => l.trim()).filter(Boolean)
}

// ---------------------------------------------------------------------------
// 单个布局的几何收集器
// ---------------------------------------------------------------------------
class LayoutData {
  constructor(tol) {
    this.tol = tol
    this.lines = new Sink(1 << 15)
    this.arcs = new Sink(1 << 12)
    this.tris = new Sink(1 << 12)
    this.points = new Sink(1 << 10)
    this.texts = [] // 扁平：x, y, h, rot, color, layer, flags, str, wf
    this.bounds = [Infinity, Infinity, -Infinity, -Infinity]
    this.viewports = []
    this.count = 0
  }
  expand(x1, y1, x2, y2) {
    const b = this.bounds
    if (x1 < b[0]) b[0] = x1
    if (y1 < b[1]) b[1] = y1
    if (x2 > b[2]) b[2] = x2
    if (y2 > b[3]) b[3] = y2
  }
  bump() {
    if (++this.count > MAX_PRIMITIVES) throw new Error(TOO_COMPLEX)
  }
  ok(x, y) { return isNum(x) && isNum(y) && Math.abs(x) < COORD_LIMIT && Math.abs(y) < COORD_LIMIT }
  line(m, x1, y1, x2, y2, color, meta) {
    const X1 = m[0] * x1 + m[2] * y1 + m[4], Y1 = m[1] * x1 + m[3] * y1 + m[5]
    const X2 = m[0] * x2 + m[2] * y2 + m[4], Y2 = m[1] * x2 + m[3] * y2 + m[5]
    if (!this.ok(X1, Y1) || !this.ok(X2, Y2) || (X1 === X2 && Y1 === Y2)) return
    this.bump()
    this.lines.push6(X1, Y1, X2, Y2, color, meta)
    this.expand(Math.min(X1, X2), Math.min(Y1, Y2), Math.max(X1, X2), Math.max(Y1, Y2))
  }
  /** 圆弧：等比缩放时保留为圆弧，否则展开为线段 */
  arc(m, cx, cy, r, a0, sweep, color, meta) {
    if (!(r > 0) || !(sweep > 1e-9) || !isNum(cx) || !isNum(cy)) return
    const a = m[0], b = m[1], c = m[2], d = m[3]
    const sx = Math.hypot(a, b), sy = Math.hypot(c, d)
    if (sx > 1e-12 && Math.abs(sx - sy) <= 1e-6 * sx) {
      let mm = m, A0 = a0
      if (a * d - b * c < 0) { mm = [a, -b, c, -d, m[4], m[5]]; A0 = -(a0 + sweep) }
      const C = [mm[0] * cx + mm[2] * cy + mm[4], mm[1] * cx + mm[3] * cy + mm[5]]
      const R = r * sx
      if (!this.ok(C[0], C[1])) return
      this.bump()
      this.arcs.push7(C[0], C[1], R, Math.atan2(mm[1], mm[0]) + A0, sweep, color, meta)
      this.expand(C[0] - R, C[1] - R, C[0] + R, C[1] + R)
      return
    }
    const pts = []
    arcPoints(cx, cy, r, a0, sweep, chordFor(r * Math.max(sx, sy, 1e-12), this.tol) / Math.max(sx, sy, 1e-12), pts)
    this.polyline(m, pts, null, false, color, meta)
  }
  /** 折线（含凸度）；pts 为扁平坐标数组 */
  polyline(m, pts, bulges, closed, color, meta) {
    const n = pts.length / 2
    if (n < 2) return
    const last = closed ? n : n - 1
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % n
      const x1 = pts[i * 2], y1 = pts[i * 2 + 1], x2 = pts[j * 2], y2 = pts[j * 2 + 1]
      const bulge = bulges ? bulges[i] || 0 : 0
      const arc = bulge ? bulgeArc(x1, y1, x2, y2, bulge) : null
      if (arc) this.arc(m, arc[0], arc[1], arc[2], arc[3], arc[4], color, meta)
      else this.line(m, x1, y1, x2, y2, color, meta)
    }
  }
  tri(m, x1, y1, x2, y2, x3, y3, color, meta) {
    const X1 = m[0] * x1 + m[2] * y1 + m[4], Y1 = m[1] * x1 + m[3] * y1 + m[5]
    const X2 = m[0] * x2 + m[2] * y2 + m[4], Y2 = m[1] * x2 + m[3] * y2 + m[5]
    const X3 = m[0] * x3 + m[2] * y3 + m[4], Y3 = m[1] * x3 + m[3] * y3 + m[5]
    if (!this.ok(X1, Y1) || !this.ok(X2, Y2) || !this.ok(X3, Y3)) return
    this.bump()
    this.tris.push8(X1, Y1, X2, Y2, X3, Y3, color, meta)
    this.expand(Math.min(X1, X2, X3), Math.min(Y1, Y2, Y3), Math.max(X1, X2, X3), Math.max(Y1, Y2, Y3))
  }
  quad(m, p, color, meta) {
    this.tri(m, p[0], p[1], p[2], p[3], p[4], p[5], color, meta)
    this.tri(m, p[0], p[1], p[4], p[5], p[6], p[7], color, meta)
  }
  point(m, x, y, color, meta) {
    const X = m[0] * x + m[2] * y + m[4], Y = m[1] * x + m[3] * y + m[5]
    if (!this.ok(X, Y)) return
    this.points.push4(X, Y, color, meta)
    this.expand(X, Y, X, Y)
  }
  /** anchorH：0 左 1 中 2 右；anchorV：0 基线 1 底 2 中 3 顶 */
  text(m, x, y, h, rot, color, layer, str, anchorH, anchorV, wf) {
    if (!str || !isNum(x) || !isNum(y) || !(h > 0)) return
    const X = m[0] * x + m[2] * y + m[4], Y = m[1] * x + m[3] * y + m[5]
    if (!this.ok(X, Y)) return
    const H = h * (Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1)
    const R = rot + Math.atan2(m[1], m[0])
    const W = isNum(wf) && wf > 0 ? wf : 1
    this.texts.push(X, Y, H, R, color, layer, anchorH | (anchorV << 2), str, W)
    const w = approxWidth(str) * H * W
    const a = anchorH / 2
    const b = anchorV === 3 ? 1 : anchorV === 2 ? 0.5 : 0
    const lx = (0.5 - a) * w, ly = (0.5 - b) * H
    const cs = Math.cos(R), sn = Math.sin(R)
    const cx = X + lx * cs - ly * sn, cy = Y + lx * sn + ly * cs
    const hw = (w * Math.abs(cs) + H * Math.abs(sn)) / 2, hh = (w * Math.abs(sn) + H * Math.abs(cs)) / 2
    this.expand(cx - hw, cy - hh, cx + hw, cy + hh)
  }
}

// ---------------------------------------------------------------------------
// 填充
// ---------------------------------------------------------------------------
/** 填充边界 → 闭合环（扁平坐标数组） */
function hatchLoops(h, tol) {
  const loops = []
  const chains = []
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
  const track = (pts) => {
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minx) minx = pts[i]
      if (pts[i] > maxx) maxx = pts[i]
      if (pts[i + 1] < miny) miny = pts[i + 1]
      if (pts[i + 1] > maxy) maxy = pts[i + 1]
    }
  }
  const flatten = (edge) => {
    if (!edge) return
    if (edge.vertices && edge.vertices.length) {
      const pts = []
      const v = edge.vertices
      for (let i = 0; i < v.length; i++) {
        const p = P2(v[i])
        pts.push(p[0], p[1])
        const bulge = v[i].bulge
        if (bulge && edge.isClosed ? true : i + 1 < v.length) {
          const q = P2(v[(i + 1) % v.length])
          const arc = bulgeArc(p[0], p[1], q[0], q[1], bulge)
          if (arc) arcPoints(arc[0], arc[1], arc[2], arc[3], arc[4], chordFor(arc[2], tol), pts)
        }
      }
      track(pts)
      if (edge.isClosed) loops.push(pts)
      else chains.push(pts)
      return
    }
    if (edge.center && edge.radius > 0) {
      const ccw = edge.counterClockWise !== false
      const s = ccw ? edge.startAngle : edge.endAngle
      const sweep = normalizeSweep(edge.startAngle, edge.endAngle, ccw)
      const pts = []
      arcPoints(edge.center.x, edge.center.y, edge.radius, s, sweep, chordFor(edge.radius, tol), pts)
      track(pts)
      chains.push(pts)
      return
    }
    if (edge.majorAxisEndPoint && edge.minorToMajorRatio !== undefined) {
      const c = edge.center, mj = edge.majorAxisEndPoint, k = edge.minorToMajorRatio
      const a0 = edge.startAngle || 0
      const sweep = normalizeSweep(a0, edge.endAngle === undefined ? a0 + TWO_PI : edge.endAngle, true)
      const r = Math.max(Math.hypot(mj.x, mj.y), Math.hypot(mj.y * k, mj.x * k))
      const pts = []
      const n = clamp(Math.ceil((sweep * r) / Math.max(chordFor(r, tol), 1e-9)), 16, 256)
      for (let i = 0; i <= n; i++) {
        const a = a0 + (sweep * i) / n
        pts.push(c.x + mj.x * Math.cos(a) + (-mj.y * k) * Math.sin(a), c.y + mj.y * Math.cos(a) + (mj.x * k) * Math.sin(a))
      }
      track(pts)
      chains.push(pts)
      return
    }
    const a = edge.start, b = edge.end
    if (a && b) { const pts = [a.x, a.y, b.x, b.y]; track(pts); chains.push(pts) }
  }
  for (const path of h.paths || []) {
    if (path.isPolyline || (!path.edges && path.entities)) {
      for (const e of path.entities || []) {
        if (e && e.vertices && e.vertices.length) flatten(e)
      }
      if (!path.entities && path.vertices && path.vertices.length) flatten(path)
    } else {
      for (const edge of path.edges || []) flatten(edge)
    }
  }
  // 把首尾相接的链串成闭合环
  const size = Math.max(maxx - minx, maxy - miny, 1)
  const tolJoin = size * 1e-6
  const used = chains.map(() => false)
  for (let i = 0; i < chains.length; i++) {
    if (used[i]) continue
    used[i] = true
    const loop = chains[i].slice()
    let guard = chains.length + 2
    while (guard-- > 0) {
      const ex = loop[loop.length - 2], ey = loop[loop.length - 1]
      if (Math.hypot(ex - loop[0], ey - loop[1]) <= tolJoin) break
      let k = -1, flip = false
      for (let j = 0; j < chains.length && k < 0; j++) {
        if (used[j]) continue
        const c = chains[j]
        if (Math.hypot(c[0] - ex, c[1] - ey) <= tolJoin) { k = j; flip = false; continue }
        if (Math.hypot(c[c.length - 2] - ex, c[c.length - 1] - ey) <= tolJoin) { k = j; flip = true }
      }
      if (k < 0) break
      used[k] = true
      const c = chains[k]
      if (flip) { for (let q = c.length - 2; q >= 0; q -= 2) loop.push(c[q], c[q + 1]) } else { for (let q = 2; q < c.length; q += 2) loop.push(c[q], c[q + 1]) }
    }
    if (loop.length >= 6) loops.push(loop)
  }
  return loops
}

function fillHatch(h, ld, m, color, meta) {
  const loops = hatchLoops(h, ld.tol)
  if (!loops.length) return
  const solid = h.isSolid || (h.pattern && /SOLID/i.test(h.pattern.name || ''))
  if (solid) {
    const tris = triangulateLoops(loops)
    if (tris) {
      for (let i = 0; i < tris.length; i += 6) ld.tri(m, tris[i], tris[i + 1], tris[i + 2], tris[i + 3], tris[i + 4], tris[i + 5], color, meta)
      return
    }
  }
  for (const l of loops) ld.polyline(m, l, null, true, color, meta)
}

// ---------------------------------------------------------------------------
// 图元展开
// ---------------------------------------------------------------------------
function polylineVerts(e) {
  const pts = [], bul = [], w0 = [], w1 = []
  for (const v of e.vertices || []) {
    const p = v.location ? P2(v.location) : P2(v)
    pts.push(p[0], p[1])
    bul.push(v.bulge || 0)
    w0.push(v.startWidth || 0)
    w1.push(v.endWidth || 0)
  }
  return { pts, bul, w0, w1 }
}

/** 带宽度的折线段 → 梯形填充（局部坐标） */
function wideSegment(ld, m, x1, y1, x2, y2, wa, wb, color, meta) {
  const dx = x2 - x1, dy = y2 - y1
  const len = Math.hypot(dx, dy)
  if (!(len > 0)) return
  const nx = -dy / len, ny = dx / len
  ld.quad(m, [x1 + nx * wa / 2, y1 + ny * wa / 2, x1 - nx * wa / 2, y1 - ny * wa / 2, x2 - nx * wb / 2, y2 - ny * wb / 2, x2 + nx * wb / 2, y2 + ny * wb / 2], color, meta)
}

function strokePolylineEntity(ld, m, e, color, meta) {
  const { pts, bul, w0, w1 } = polylineVerts(e)
  const n = pts.length / 2
  if (n < 2) return
  const cw = e.constantWidth || 0
  let wide = cw > 0
  if (!wide) for (let i = 0; i < n; i++) if (w0[i] > 0 || w1[i] > 0) { wide = true; break }
  if (wide) {
    const last = e.isClosed ? n : n - 1
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % n
      const wa = cw || w1[i] || w0[i] || 0, wb = cw || w0[j] || w1[j] || 0
      if (wa > 0 || wb > 0) wideSegment(ld, m, pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1], wa, wb, color, meta)
      const arc = bul[i] ? bulgeArc(pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1], bul[i]) : null
      if (arc) ld.arc(m, arc[0], arc[1], arc[2], arc[3], arc[4], color, meta)
    }
  } else {
    ld.polyline(m, pts, bul, !!e.isClosed, color, meta)
  }
}

function proxyGeometries(ld, m, list, color, meta) {
  for (const g of list || []) {
    try {
      if (g && g.center && g.radius > 0) {
        let a0 = g.startAngle, sweep
        if (isNum(g.startAngle) && isNum(g.endAngle)) sweep = normalizeSweep(g.startAngle, g.endAngle)
        else sweep = Math.abs(g.sweepAngle || TWO_PI)
        if (!isNum(a0)) a0 = g.startVectorDirection ? Math.atan2(g.startVectorDirection.y, g.startVectorDirection.x) : 0
        ld.arc(m, g.center.x, g.center.y, g.radius, a0, sweep, color, meta)
      } else if (g && g.points && g.points.length >= 2) {
        ld.polyline(m, g.points.map(p => { const q = P2(p); return q }).flat(), null, false, color, meta)
      } else if (g && g.start && g.end) {
        ld.line(m, g.start.x, g.start.y, g.end.x, g.end.y, color, meta)
      }
    } catch (err) { /* ignore */ }
  }
}

/**
 * 展开一个图元（含块参照递归）
 */
function walkEntity(e, m, ctx, st, ld) {
  if (!e || st.depth > 48) return
  let name = e.constructor && e.constructor.name
  if (!name || name === 'Object') name = String(e.objectName || '').replace(/^AcDb/, '')
  if (e.isInvisible) return

  // 图层与颜色（块内 0 层 / ByBlock 的图元跟随块参照）
  let layer = ctx.insertLayer, rgb = ctx.insertRgb
  try {
    const ln = e.layer ? e.layer.name : null
    if (!(st.depth > 0 && (ln === '0' || !ln))) {
      layer = st.addLayer(e.layer)
      rgb = st.layerRgb[layer]
    }
  } catch (err) { /* ignore */ }
  let color = st.layerColor[layer]
  let own = null, byBlock = false
  try {
    own = rgbOfColor(e.color)
    byBlock = !own && !!e.color && !!e.color.isByBlock
    const resolved = own || (byBlock ? (ctx.blockRgb || rgb) : null) || rgb || [255, 255, 255]
    color = packColor(resolved[0], resolved[1], resolved[2])
  } catch (err) { /* ignore */ }
  const meta = layer
  const childCtx = { blockRgb: own || (byBlock ? ctx.blockRgb : null) || rgb, insertLayer: layer, insertRgb: rgb }

  try {
    switch (name) {
      case 'Line': {
        ld.line(m, e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y, color, meta)
        break
      }
      case 'LwPolyline':
      case 'Polyline':
      case 'Polyline2D': {
        strokePolylineEntity(ld, m, e, color, meta)
        break
      }
      case 'Polyline3D':
      case 'PolylineMesh':
      case 'PolylinePFace':
      case 'PolylineFaceMesh': {
        const v = polylineVerts(e)
        ld.polyline(m, v.pts, null, false, color, meta)
        break
      }
      case 'Arc': {
        ld.arc(m, e.center.x, e.center.y, e.radius, e.startAngle, normalizeSweep(e.startAngle, e.endAngle), color, meta)
        break
      }
      case 'Circle': {
        ld.arc(m, e.center.x, e.center.y, e.radius, 0, TWO_PI, color, meta)
        break
      }
      case 'Ellipse': {
        const c = e.center, mj = e.majorAxisEndPoint || e.majorAxis, k = e.radiusRatio || 1
        const full = e.isFullEllipse || e.startParameter === undefined || e.endParameter === undefined
        const a0 = full ? 0 : e.startParameter
        const sweep = full ? TWO_PI : normalizeSweep(a0, e.endParameter)
        const scale = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]), 1e-12)
        const r = Math.max(Math.hypot(mj.x, mj.y), Math.hypot(mj.y * k, mj.x * k))
        const n = clamp(Math.ceil((sweep * r * scale) / Math.max(chordFor(r * scale, ld.tol), 1e-9)), 24, 512)
        const pts = []
        for (let i = 0; i <= n; i++) {
          const a = a0 + (sweep * i) / n
          pts.push(c.x + mj.x * Math.cos(a) + (-mj.y * k) * Math.sin(a), c.y + mj.y * Math.cos(a) + (mj.x * k) * Math.sin(a))
        }
        ld.polyline(m, pts, null, false, color, meta)
        break
      }
      case 'Spline': {
        const pts = splinePolyline(e, ld.tol)
        if (pts) ld.polyline(m, pts, null, false, color, meta)
        break
      }
      case 'TextEntity':
      case 'AttributeEntity': {
        const str = cleanText(e.value)
        if (!str) break
        const hA = e.horizontalAlignment | 0, vA = e.verticalAlignment | 0
        let p = e.insertPoint, aH = 0, aV = 0, rot = e.rotation || 0
        if (hA === 3 || hA === 5) {
          // 对齐 / 适应：两点之间，居中
          if (e.insertPoint && e.alignmentPoint) {
            const q1 = P2(e.insertPoint), q2 = P2(e.alignmentPoint)
            p = { x: (q1[0] + q2[0]) / 2, y: (q1[1] + q2[1]) / 2 }
            rot = Math.atan2(q2[1] - q1[1], q2[0] - q1[0])
          }
          aH = 1
        } else if (hA || vA) {
          p = e.alignmentPoint || e.insertPoint
          aH = hA === 1 || hA === 4 ? 1 : hA === 2 ? 2 : 0
          aV = vA === 1 ? 1 : vA === 2 ? 2 : vA === 3 ? 3 : 0
          if (hA === 4 && !vA) aV = 2
        }
        if (!p) break
        ld.text(m, p.x, p.y, e.height, rot, color, layer, str, aH, aV, e.widthFactor)
        break
      }
      case 'MText': {
        const lines = mtextToLines(e.value)
        const p = e.insertPoint
        if (!lines.length || !p) break
        const att = e.attachmentPoint | 0
        const aH = att % 3 === 1 ? 0 : att % 3 === 2 ? 1 : 2
        const top = att >= 1 && att <= 3, mid = att >= 4 && att <= 6
        const lh = e.height * (e.lineSpacing || 1) * 1.667
        const rot = e.rotation || 0
        for (let i = 0; i < lines.length; i++) {
          if (top) ld.text(m, p.x, p.y - i * lh, e.height, rot, color, layer, lines[i], aH, 3)
          else if (mid) ld.text(m, p.x, p.y - (i - (lines.length - 1) / 2) * lh, e.height, rot, color, layer, lines[i], aH, 2)
          else ld.text(m, p.x, p.y + (lines.length - 1 - i) * lh, e.height, rot, color, layer, lines[i], aH, 1)
        }
        break
      }
      case 'Insert': {
        const br = e.block
        if (!br || !br.entities) break
        const base = (br.blockEntity && br.blockEntity.basePoint) || br.basePoint || null
        const bx = base ? (isNum(base.x) ? base.x : base[0] || 0) : 0, by = base ? (isNum(base.y) ? base.y : base[1] || 0) : 0
        const rot = e.rotation || 0, cr = Math.cos(rot), sr = Math.sin(rot), xs = e.xScale || 1, ys = e.yScale || 1
        const ip = e.insertPoint || { x: 0, y: 0 }
        const cols = e.isMultiple ? Math.max(1, e.columnCount | 0) : 1, rows = e.isMultiple ? Math.max(1, e.rowCount | 0) : 1
        for (let rr = 0; rr < rows; rr++) {
          for (let cc = 0; cc < cols; cc++) {
            const dx = cc * (e.columnSpacing || 0), dy = rr * (e.rowSpacing || 0)
            let mm = mul(m, [cr * xs, sr * xs, -sr * ys, cr * ys, ip.x + cr * dx - sr * dy, ip.y + sr * dx + cr * dy])
            if (bx || by) mm = mul(mm, [1, 0, 0, 1, -bx, -by])
            st.depth++
            for (const c of br.entities) walkEntity(c, mm, childCtx, st, ld)
            st.depth--
          }
        }
        try { for (const at of e.attributes || []) walkEntity(at, m, childCtx, st, ld) } catch (err) { /* ignore */ }
        break
      }
      case 'Hatch': {
        fillHatch(e, ld, m, color, meta)
        break
      }
      case 'Solid':
      case 'Trace': {
        const c = [e.firstCorner, e.secondCorner, e.fourthCorner, e.thirdCorner]
        if (c.every(Boolean)) ld.quad(m, [c[0].x, c[0].y, c[1].x, c[1].y, c[2].x, c[2].y, c[3].x, c[3].y], color, meta)
        break
      }
      case 'Point': {
        if (e.location) ld.point(m, e.location.x, e.location.y, color, layer | (1 << 16))
        break
      }
      case 'Leader': {
        const pts = []
        for (const v of e.vertices || []) pts.push(v.x, v.y)
        ld.polyline(m, pts, null, false, color, meta)
        break
      }
      case 'MLine': {
        const pts = []
        for (const v of e.vertices || []) { const q = v.location ? P2(v.location) : P2(v); pts.push(q[0], q[1]) }
        ld.polyline(m, pts, null, false, color, meta)
        break
      }
      case 'Viewport': {
        if (!st.inPaper || e.id === 1) break
        const w = e.width, hgt = e.height
        if (!(w > 0 && hgt > 0) || !(e.viewHeight > 0) || !e.center) break
        const cx = m[0] * e.center.x + m[2] * e.center.y + m[4], cy = m[1] * e.center.x + m[3] * e.center.y + m[5]
        const vw = w * Math.abs(m[0]), vh = hgt * Math.abs(m[3])
        ld.viewports.push([cx, cy, vw, vh, e.viewCenter ? e.viewCenter.x : 0, e.viewCenter ? e.viewCenter.y : 0, e.viewHeight])
        ld.polyline(m, [cx - vw / 2, cy - vh / 2, cx + vw / 2, cy - vh / 2, cx + vw / 2, cy + vh / 2, cx - vw / 2, cy + vh / 2], null, true, color, meta)
        break
      }
      case 'AttributeDefinition':
      case 'Wipeout':
      case 'ImageEntity':
      case 'Ole2Frame':
      case 'Seqend':
      case 'Shape': {
        break
      }
      default: {
        if (name.startsWith('Dimension')) {
          const br = e.block
          if (br && br.entities) {
            st.depth++
            for (const c of br.entities) walkEntity(c, m, childCtx, st, ld)
            st.depth--
          } else {
            // 无匿名块时的简化画法
            const d = e.definitionPoint, q1 = e.firstPoint, q2 = e.secondPoint
            if (d && q1 && q2) {
              ld.line(m, q1.x, q1.y, d.x, d.y, color, meta)
              ld.line(m, q2.x, q2.y, d.x, d.y, color, meta)
              ld.line(m, q1.x, q1.y, q2.x, q2.y, color, meta)
            }
          }
        } else {
          proxyGeometries(ld, m, e.proxyGeometries, color, meta)
          st.skipped[name] = (st.skipped[name] || 0) + 1
        }
      }
    }
  } catch (err) {
    st.errors++
  }
}

/** 粗略估算模型空间范围，用于确定曲线细分精度 */
function roughExtent(ents) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
  const take = (p) => {
    if (!p) return
    const x = isNum(p.x) ? p.x : p[0], y = isNum(p.y) ? p.y : p[1]
    if (isNum(x) && isNum(y) && Math.abs(x) < COORD_LIMIT && Math.abs(y) < COORD_LIMIT) {
      if (x < minx) minx = x
      if (x > maxx) maxx = x
      if (y < miny) miny = y
      if (y > maxy) maxy = y
    }
  }
  const step = Math.max(1, Math.floor(ents.length / 4000))
  for (let i = 0; i < ents.length; i += step) {
    const e = ents[i]
    try {
      take(e.startPoint); take(e.endPoint); take(e.center); take(e.insertPoint); take(e.location)
      if (e.vertices && e.vertices[0]) take(e.vertices[0].location || e.vertices[0])
      if (e.controlPoints && e.controlPoints[0]) take(e.controlPoints[0])
    } catch (err) { /* ignore */ }
  }
  const d = Math.max(maxx - minx, maxy - miny)
  return isNum(d) && d > 0 ? d : 1000
}

// ---------------------------------------------------------------------------
// 分箱与序列化
// ---------------------------------------------------------------------------
const CLIP_T = [0, 0]
/** Liang–Barsky：线段与矩形求交，返回 [t0, t1] 或 null */
function clipSeg(x1, y1, x2, y2, xmin, ymin, xmax, ymax) {
  const dx = x2 - x1, dy = y2 - y1
  let t0 = 0, t1 = 1
  const edges = [-dx, x1 - xmin, dx, xmax - x1, -dy, y1 - ymin, dy, ymax - y1]
  for (let i = 0; i < 8; i += 2) {
    const p = edges[i], q = edges[i + 1]
    if (p === 0) { if (q < 0) return null; continue }
    const r = q / p
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r } else { if (r < t0) return null; if (r < t1) t1 = r }
  }
  if (!(t1 - t0 > 1e-12)) return null
  CLIP_T[0] = t0; CLIP_T[1] = t1
  return CLIP_T
}

const newCell = () => ({ l: new Sink(64), a: new Sink(16), t: new Sink(16), p: new Sink(8), texts: [], strings: [] })

/** 把一个布局的几何按网格分箱 */
function binLayout(ld, fallbackExt) {
  let [minx, miny, maxx, maxy] = ld.bounds
  if (!(maxx > minx) || !(maxy > miny)) [minx, miny, maxx, maxy] = fallbackExt
  const padX = (maxx - minx) * 0.01 || 1, padY = (maxy - miny) * 0.01 || 1
  minx -= padX; maxx += padX; miny -= padY; maxy += padY
  const w = maxx - minx, h = maxy - miny, maxDim = Math.max(w, h)
  const prims = ld.lines.n / 6 + ld.arcs.n / 7 + ld.tris.n / 8 + ld.points.n / 4
  const div = prims < 20000 ? 16 : 48
  const cols = clamp(Math.ceil(w / (maxDim / div)), 1, 64)
  const rows = clamp(Math.ceil(h / (maxDim / div)), 1, 64)
  const cw = w / cols, ch = h / rows
  const n = cols * rows
  const cells = new Array(n + 1)
  const cell = (i) => cells[i] || (cells[i] = newCell())
  const colOf = (x) => clamp(Math.floor((x - minx) / cw), 0, cols - 1)
  const rowOf = (y) => clamp(Math.floor((y - miny) / ch), 0, rows - 1)
  const forEachCell = (x1, y1, x2, y2, fn) => {
    const c0 = colOf(x1), c1 = colOf(x2), r0 = rowOf(y1), r1 = rowOf(y2)
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > TOO_MANY_CELLS) { fn(n); return }
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r * cols + c)
  }

  // 线段：按单元精确裁切
  const L = ld.lines, F = L.f, W = L.w
  for (let i = 0; i < L.n; i += 6) {
    const x1 = F[i], y1 = F[i + 1], x2 = F[i + 2], y2 = F[i + 3], color = W[i + 4], meta = W[i + 5]
    const c0 = colOf(Math.min(x1, x2)), c1 = colOf(Math.max(x1, x2)), r0 = rowOf(Math.min(y1, y2)), r1 = rowOf(Math.max(y1, y2))
    if (c0 === c1 && r0 === r1) { cell(r0 * cols + c0).l.push6(x1, y1, x2, y2, color, meta); continue }
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > TOO_MANY_CELLS) { cell(n).l.push6(x1, y1, x2, y2, color, meta); continue }
    const dx = x2 - x1, dy = y2 - y1
    for (let r = r0; r <= r1; r++) {
      const ymin = miny + r * ch
      for (let c = c0; c <= c1; c++) {
        const xmin = minx + c * cw
        const t = clipSeg(x1, y1, x2, y2, xmin, ymin, xmin + cw, ymin + ch)
        if (!t) continue
        cell(r * cols + c).l.push6(x1 + dx * t[0], y1 + dy * t[0], x1 + dx * t[1], y1 + dy * t[1], color, meta)
      }
    }
  }
  // 圆弧 / 三角形 / 点：按包围盒归入所碰到的单元
  const A = ld.arcs
  for (let i = 0; i < A.n; i += 7) {
    const cx = A.f[i], cy = A.f[i + 1], r = A.f[i + 2]
    forEachCell(cx - r, cy - r, cx + r, cy + r, (k) => { cell(k).a.push7(A.f[i], A.f[i + 1], A.f[i + 2], A.f[i + 3], A.f[i + 4], A.w[i + 5], A.w[i + 6]) })
  }
  const T = ld.tris
  for (let i = 0; i < T.n; i += 8) {
    const x1 = T.f[i], y1 = T.f[i + 1], x2 = T.f[i + 2], y2 = T.f[i + 3], x3 = T.f[i + 4], y3 = T.f[i + 5]
    forEachCell(Math.min(x1, x2, x3), Math.min(y1, y2, y3), Math.max(x1, x2, x3), Math.max(y1, y2, y3), (k) => { cell(k).t.push8(x1, y1, x2, y2, x3, y3, T.w[i + 6], T.w[i + 7]) })
  }
  const P = ld.points
  for (let i = 0; i < P.n; i += 4) {
    const x = P.f[i], y = P.f[i + 1]
    forEachCell(x, y, x, y, (k) => { cell(k).p.push4(x, y, P.w[i + 2], P.w[i + 3]) })
  }
  // 文字
  const TX = ld.texts
  for (let i = 0; i < TX.length; i += 9) {
    const w = approxWidth(TX[i + 7]) * TX[i + 2] * TX[i + 8]
    const hw = (w * Math.abs(Math.cos(TX[i + 3])) + TX[i + 2] * Math.abs(Math.sin(TX[i + 3]))) / 2
    const hh = (w * Math.abs(Math.sin(TX[i + 3])) + TX[i + 2] * Math.abs(Math.cos(TX[i + 3]))) / 2
    forEachCell(TX[i] - hw, TX[i + 1] - hh, TX[i] + hw, TX[i + 1] + hh, (k) => { cell(k).texts.push(i) })
  }

  // 计算每个单元的字节数（数据 + 字符串，4 字节对齐）
  let bytes = 0
  const enc = ENC || new TextEncoder()
  for (let k = 0; k <= n; k++) {
    const c = cells[k]
    if (!c) { cells[k] = null; continue }
    let strBytes = 0
    for (const ti of c.texts) {
      const bytesArr = enc.encode(TX[ti + 7])
      c.strings.push(bytesArr)
      strBytes += bytesArr.length
    }
    c.strBytes = strBytes
    c.bytes = (c.l.n + c.a.n + c.t.n + c.p.n) * 4 + c.texts.length * 32 + ((strBytes + 3) & ~3)
    if (c.bytes === 0) { cells[k] = null; continue }
    bytes += c.bytes
  }
  return { cols, rows, cw, ch, minx, miny, cells, bytes }
}

/** 把分箱结果写入最终缓冲 */
function writeBin(bin, buf, dirOff, dataOff) {
  const u32 = new Uint32Array(buf), f32 = new Float32Array(buf), u8 = new Uint8Array(buf)
  let d = dirOff >> 2, p = dataOff
  for (let k = 0; k < bin.cells.length; k++) {
    const c = bin.cells[k]
    u32[d++] = p - dataOff
    u32[d++] = c ? c.l.n / 6 : 0
    u32[d++] = c ? c.a.n / 7 : 0
    u32[d++] = c ? c.t.n / 8 : 0
    u32[d++] = c ? c.p.n / 4 : 0
    u32[d++] = c ? c.texts.length : 0
    u32[d++] = c ? c.strBytes : 0
    if (!c) continue
    const copy = (sink) => { if (!sink.n) return; u8.set(new Uint8Array(sink.w.buffer, 0, sink.n * 4), p); p += sink.n * 4 }
    copy(c.l); copy(c.a); copy(c.t); copy(c.p)
    const TX = bin.texts
    for (let i = 0; i < c.texts.length; i++) {
      const t = c.texts[i]
      const base = p >> 2
      f32[base] = TX[t]; f32[base + 1] = TX[t + 1]; f32[base + 2] = TX[t + 2]; f32[base + 3] = TX[t + 3]
      u32[base + 4] = TX[t + 4]
      u32[base + 5] = (TX[t + 5] & 0xffff) | ((TX[t + 6] & 0xffff) << 16)
      u32[base + 6] = c.strings[i].length
      f32[base + 7] = TX[t + 8]
      p += 32
    }
    for (const s of c.strings) { u8.set(s, p); p += s.length }
    p += (4 - (p & 3)) & 3
  }
}

/** 读取几何包的元数据与布局表（只需文件头到布局表这一段） */
export function parsePackPrefix(buf) {
  const u32 = new Uint32Array(buf)
  if (u32[0] !== PACK_MAGIC) throw new Error('几何包格式不正确')
  if (u32[1] !== PACK_VERSION) throw new Error('几何包版本不受支持')
  const jsonLen = u32[2]
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, HEADER_BYTES, jsonLen)))
  const o = HEADER_BYTES + jsonLen
  const n = new Uint32Array(buf, o, 1)[0]
  const rec = new Uint32Array(buf, o + 4, n * 6)
  const grid = new Float32Array(buf, o + 4 + n * 24, n * 4)
  const layouts = meta.layouts.map((lm, i) => ({
    ...lm,
    dirOff: rec[i * 6], dataOff: rec[i * 6 + 1], cols: rec[i * 6 + 2], rows: rec[i * 6 + 3], cells: rec[i * 6 + 4], bytes: rec[i * 6 + 5],
    x0: grid[i * 4], y0: grid[i * 4 + 1], cw: grid[i * 4 + 2], ch: grid[i * 4 + 3]
  }))
  return { ...meta, layouts, prefixBytes: o + 4 + n * 40 }
}

// ---------------------------------------------------------------------------
// 文档 → 几何包
// ---------------------------------------------------------------------------
/**
 * @param doc acad-ts 的 CadDocument
 * @param opts.onProgress(stage, ratio) 进度回调：stage 为 'collect'（收集图元）/ 'bin'（分箱）/ 'write'（写出）
 * @returns {{ buffer: ArrayBuffer, stats: object }}
 */
export function buildPack(doc, opts = {}) {
  const report = (stage, ratio) => { if (opts.onProgress) { try { opts.onProgress(stage, ratio) } catch (e) { /* ignore */ } } }

  // 图层表
  const layers = []
  const layerMap = new Map()
  const st = { depth: 0, inPaper: false, errors: 0, skipped: {}, layerRgb: [], layerColor: [], addLayer: null }
  st.addLayer = (layer) => {
    let name = '0'
    try { name = layer && layer.name ? String(layer.name) : '0' } catch (e) { /* ignore */ }
    let i = layerMap.get(name)
    if (i === undefined) {
      i = layers.length
      if (i >= 4095) return 0
      layerMap.set(name, i)
      const rgb = rgbOfColor(layer && layer.color) || [255, 255, 255]
      let on = true
      try { on = layer.isOn !== false && !((layer.layerFlags & 1) !== 0) } catch (e) { /* ignore */ }
      layers.push([name, packColor(rgb[0], rgb[1], rgb[2]), on ? 1 : 0])
      st.layerRgb[i] = rgb
      st.layerColor[i] = layers[i][1]
    }
    return i
  }
  try { for (const l of Array.from(doc.layers || [])) st.addLayer(l) } catch (e) { /* ignore */ }

  // 枚举布局：模型空间 + 各图纸空间
  const layouts = []
  let modelEnts = []
  try { modelEnts = Array.from(doc.modelSpace.entities || []) } catch (e) { /* ignore */ }
  const tol = roughExtent(modelEnts) / 4000
  const collect = (br, name, isModel) => {
    const ld = new LayoutData(tol)
    st.inPaper = !isModel
    let ents = []
    try { ents = Array.from(br.entities || []) } catch (e) { /* ignore */ }
    for (let i = 0; i < ents.length; i++) {
      walkEntity(ents[i], IDENTITY, { blockRgb: null, insertLayer: 0, insertRgb: [255, 255, 255] }, st, ld)
      if ((i & 2047) === 0) report('collect', i / Math.max(1, ents.length))
    }
    layouts.push({ name, isModel, ld, block: br })
  }
  collect(doc.modelSpace, 'Model', true)
  let paper = []
  try {
    paper = Array.from(doc.blockRecords || []).filter(br => br && /^\*Paper_Space/i.test(br.name || '') && br !== doc.modelSpace)
  } catch (e) { /* ignore */ }
  paper.forEach((br, i) => {
    let name = '布局' + (i + 1)
    try { const lo = br.layout; if (lo && (lo.layoutName || lo.name)) name = lo.layoutName || lo.name } catch (e) { /* ignore */ }
    collect(br, name, false)
  })

  // 分箱
  const bins = layouts.map((l, i) => {
    report('bin', i / layouts.length)
    const ext = l.isModel ? [0, 0, 1, 1] : [0, 0, 420, 297]
    let fb = ext
    if (!l.isModel) {
      try { const lo = l.block.layout; if (lo && lo.minLimits && isNum(lo.minLimits.x) && isNum(lo.maxLimits.x) && lo.maxLimits.x > lo.minLimits.x) fb = [lo.minLimits.x, lo.minLimits.y, lo.maxLimits.x, lo.maxLimits.y] } catch (e) { /* ignore */ }
    }
    const bin = binLayout(l.ld, fb)
    bin.texts = l.ld.texts
    const b = l.ld.bounds
    bin.ext = (b[2] > b[0] && isFinite(b[0])) ? [b[0], b[1], b[2], b[3]] : fb
    bin.viewports = l.ld.viewports
    bin.counts = { line: l.ld.lines.n / 6, arc: l.ld.arcs.n / 7, tri: l.ld.tris.n / 8, point: l.ld.points.n / 4, text: l.ld.texts.length / 9 }
    l.ld = null
    return bin
  })

  // 元数据与总大小
  const meta = {
    v: PACK_VERSION, generator: 'gcfast', created: Date.now(), layers,
    layouts: bins.map(b => ({ name: layouts[bins.indexOf(b)].name, model: layouts[bins.indexOf(b)].isModel, ext: b.ext, viewports: b.viewports, counts: b.counts }))
  }
  let jsonBytes = new TextEncoder().encode(JSON.stringify(meta))
  const jsonLen = jsonBytes.length + ((4 - ((HEADER_BYTES + jsonBytes.length) % 4)) % 4)
  const tableBytes = 4 + bins.length * 40
  let off = HEADER_BYTES + jsonLen + tableBytes
  for (const b of bins) {
    b.dirOff = off
    off += b.cells.length * DIR_WORDS * 4
    b.dataOff = off
    off += b.bytes
  }
  const total = off
  report('write', 0)
  const buf = new ArrayBuffer(total)
  const u8 = new Uint8Array(buf), u32 = new Uint32Array(buf), f32 = new Float32Array(buf)
  u32[0] = PACK_MAGIC; u32[1] = PACK_VERSION; u32[2] = jsonLen
  u8.fill(0x20, HEADER_BYTES, HEADER_BYTES + jsonLen)
  u8.set(jsonBytes, HEADER_BYTES)
  const t = HEADER_BYTES + jsonLen
  u32[t >> 2] = bins.length
  bins.forEach((b, i) => {
    const r = (t >> 2) + 1 + i * 10
    u32[r] = b.dirOff; u32[r + 1] = b.dataOff; u32[r + 2] = b.cols; u32[r + 3] = b.rows; u32[r + 4] = b.cells.length; u32[r + 5] = b.bytes
    f32[r + 6] = b.minx; f32[r + 7] = b.miny; f32[r + 8] = b.cw; f32[r + 9] = b.ch
  })
  bins.forEach((b, i) => { writeBin(b, buf, b.dirOff, b.dataOff); report('write', (i + 1) / bins.length) })
  if (u8.length !== total) throw new Error('几何包大小计算错误')

  const stats = {
    bytes: total, layouts: bins.length, layers: layers.length, errors: st.errors, skipped: st.skipped,
    entities: modelEnts.length, primitives: bins.reduce((a, b) => a + (b.counts.line + b.counts.arc + b.counts.tri + b.counts.point), 0)
  }
  return { buffer: buf, stats }
}
