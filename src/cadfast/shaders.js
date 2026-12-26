/** 图纸查看器（快速模式）的 WebGL2 着色器与几何工具函数。不依赖第三方库。 */

const WEBGL2_MSG = '当前设备 WebView 不支持 WebGL2 图形渲染，无法在应用内查看图纸，请用外部应用打开'
export const GPU_BUDGET = 96 * 1024 * 1024 // 显存缓存上限
export const SNAPSHOT_LIMIT = 220000 // 可见图元超过该数量时，交互期间使用快照
export const TEXT_CAP = 2000 // 单帧最多绘制的文字数
export const MAX_VISIBLE_CHUNKS = 12

export const LINE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 aSeg;
layout(location=1) in vec2 aMeta;
uniform vec2 uCenterHi;
uniform vec2 uCenterLo;
uniform vec2 uScale;
uniform vec2 uViewport;
uniform float uHalf;
uniform float uPoint;
uniform sampler2D uLayerTex;
out vec2 vPx;
flat out vec3 vColor;
flat out float vPoint;
void main() {
  uint meta = floatBitsToUint(aMeta.y);
  int layer = int(meta & 65535u);
  int cls = int(meta >> 16);
  float vis = texelFetch(uLayerTex, ivec2(layer, 0), 0).r;
  uint c = floatBitsToUint(aMeta.x);
  vColor = vec3(float(c & 255u), float((c >> 8u) & 255u), float((c >> 16u) & 255u)) / 255.0;
  vec2 p1 = ((aSeg.xy - uCenterHi) - uCenterLo) * uScale;
  vec2 p2 = ((aSeg.zw - uCenterHi) - uCenterLo) * uScale;
  int v = gl_VertexID;
  float t = (v == 0 || v == 1 || v == 3) ? 0.0 : 1.0;
  float s = (v == 1 || v == 2 || v == 4) ? 1.0 : -1.0;
  vec2 pos;
  float halfW;
  if (cls == 1) {
    halfW = uPoint;
    vPx = vec2(s, t * 2.0 - 1.0) * halfW;
    pos = p1 + vPx;
  } else {
    vec2 d = p2 - p1;
    float len = length(d);
    vec2 dir = len > 0.0 ? d / len : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    halfW = uHalf;
    vPx = vec2(0.0, s * halfW);
    pos = mix(p1, p2, t) + nrm * (s * halfW) + dir * ((t * 2.0 - 1.0) * halfW);
  }
  vPoint = cls == 1 ? 1.0 : 0.0;
  gl_Position = vec4(pos.x / (uViewport.x * 0.5), -pos.y / (uViewport.y * 0.5), 0.0, 1.0);
  if (vis < 0.5) gl_Position = vec4(6.0, 6.0, 6.0, 1.0);
}`
export const LINE_FS = `#version 300 es
precision highp float;
in vec2 vPx;
flat in vec3 vColor;
flat in float vPoint;
uniform float uHalf;
out vec4 outColor;
void main() {
  float a = clamp(uHalf + 0.5 - abs(vPx.y), 0.0, 1.0);
  if (vPoint > 0.5) a *= clamp(uHalf + 0.5 - abs(vPx.x), 0.0, 1.0);
  outColor = vec4(vColor * a, a);
}`
export const TRI_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a0;
layout(location=1) in vec2 a1;
layout(location=2) in vec2 a2;
layout(location=3) in vec2 aMeta;
uniform vec2 uCenterHi;
uniform vec2 uCenterLo;
uniform vec2 uScale;
uniform vec2 uViewport;
uniform sampler2D uLayerTex;
flat out vec3 vColor;
void main() {
  uint meta = floatBitsToUint(aMeta.y);
  int layer = int(meta & 65535u);
  float vis = texelFetch(uLayerTex, ivec2(layer, 0), 0).r;
  uint c = floatBitsToUint(aMeta.x);
  vColor = vec3(float(c & 255u), float((c >> 8u) & 255u), float((c >> 16u) & 255u)) / 255.0;
  int v = gl_VertexID;
  vec2 p = v == 0 ? a0 : (v == 1 ? a1 : a2);
  vec2 pos = ((p - uCenterHi) - uCenterLo) * uScale;
  gl_Position = vec4(pos.x / (uViewport.x * 0.5), -pos.y / (uViewport.y * 0.5), 0.0, 1.0);
  if (vis < 0.5) gl_Position = vec4(6.0, 6.0, 6.0, 1.0);
}`
export const TRI_FS = `#version 300 es
precision mediump float;
flat in vec3 vColor;
uniform float uAlpha;
out vec4 outColor;
void main() { outColor = vec4(vColor * uAlpha, uAlpha); }`
export const BLIT_VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`
export const BLIT_FS = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uSize;
uniform vec2 uOff;
uniform float uZoom;
uniform float uSnap;
out vec4 outColor;
void main() {
  vec2 p = gl_FragCoord.xy;
  if (uSnap > 0.5) p = (p - uSize * 0.5 - uOff) / uZoom + uSize * 0.5;
  if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, uSize))) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  outColor = texture(uTex, p / uSize);
}`

function compile(gl, type, src) {
  const sh = gl.createShader(type)
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh)
    gl.deleteShader(sh)
    throw new Error('着色器编译失败：' + log)
  }
  return sh
}
export function program(gl, vs, fs) {
  const p = gl.createProgram()
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs))
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs))
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('着色器链接失败：' + gl.getProgramInfoLog(p))
  const u = {}
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name) }
  return { p, u }
}
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

/** 把圆弧按当前缩放细分为线段（6 个字：x1,y1,x2,y2,color,meta） */
export function tessellateArcs(arcs, scale, minPx) {
  const n = arcs ? arcs.length / 7 : 0
  if (!n) return null
  const W = new Uint32Array(arcs.buffer, arcs.byteOffset, arcs.length)
  let count = 0
  const nums = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const R = arcs[i * 7 + 2] * scale
    if (R < minPx) { nums[i] = 1; continue }
    const step = 2 * Math.acos(Math.max(-1, 1 - 1 / R))
    nums[i] = clamp(Math.ceil(arcs[i * 7 + 4] / step), 4, 160)
    count += nums[i]
  }
  const out = new Float32Array(count * 6)
  const outW = new Uint32Array(out.buffer)
  let k = 0
  for (let i = 0; i < n; i++) {
    const cx = arcs[i * 7], cy = arcs[i * 7 + 1], r = arcs[i * 7 + 2], a0 = arcs[i * 7 + 3], sweep = arcs[i * 7 + 4]
    const color = W[i * 7 + 5]
    let meta = W[i * 7 + 6]
    const m = nums[i]
    if (m === 1) {
      // 屏幕上很小的圆弧画成一个点，避免消失
      out[k] = cx; out[k + 1] = cy; out[k + 2] = cx; out[k + 3] = cy
      outW[k + 4] = color; outW[k + 5] = (meta & 0xffff) | (1 << 16)
      k += 6
      continue
    }
    let px = cx + r * Math.cos(a0), py = cy + r * Math.sin(a0)
    for (let j = 1; j <= m; j++) {
      const a = a0 + (sweep * j) / m
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a)
      out[k] = px; out[k + 1] = py; out[k + 2] = x; out[k + 3] = y
      outW[k + 4] = color; outW[k + 5] = meta
      k += 6
      px = x; py = y
    }
  }
  return out
}

export function cssColor(packed) {
  return 'rgb(' + (packed & 255) + ',' + ((packed >> 8) & 255) + ',' + ((packed >> 16) & 255) + ')'
}
function approxWidth(str) {
  let w = 0
  for (let i = 0; i < str.length; i++) w += str.charCodeAt(i) > 255 ? 1 : 0.62
  return w
}

