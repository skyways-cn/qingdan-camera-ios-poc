/**
 * patch-wasm-memory.mjs
 *
 * 修改 LibreDWG wasm 二进制的 memory section，把初始内存从编译默认的 1GB 降到 32MB，
 * maximum 从 4GB 降到 512MB。
 *
 * 背景：@mlightcad/libredwg-web 编译的 wasm 默认 INITIAL_MEMORY=1GB（1024MB），
 * Android WebView 进程内存上限通常 256-512MB，连单个 wasm 实例都实例化失败
 * （WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance）。
 * 实测 data segment 仅 1MB，32MB 初始内存绰绰有余；ALLOW_MEMORY_GROWTH 开启，
 * 运行时按需增长到 100-200MB（解析大图），Android 能分配。
 *
 * 何时运行：
 *   - 首次部署或从 node_modules 重新复制 wasm 到 public/wasm/ 后
 *   - @mlightcad/libredwg-web 升级后（新 wasm 又是 1GB 初始内存）
 *
 * 用法：node scripts/patch-wasm-memory.mjs
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const wasmPath = path.resolve(__dirname, '../public/wasm/libredwg-web.wasm')

const NEW_INIT_PAGES = 512   // 32MB（512 * 64KB）
const NEW_MAX_PAGES = 8192   // 512MB（8192 * 64KB）

function readLEB(u, o) {
  let r = 0, s = 0
  for (;;) {
    const b = u[o++]
    r |= (b & 0x7f) << s
    s += 7
    if (!(b & 0x80)) break
  }
  return [r >>> 0, o]
}
function encodeLEB(value) {
  const bytes = []
  do {
    let b = value & 0x7f
    value = value >>> 7
    if (value !== 0) b |= 0x80
    bytes.push(b)
  } while (value !== 0)
  return Buffer.from(bytes)
}

const buf = fs.readFileSync(wasmPath)

// 找 memory section (id=5)
let off = 8
let memSecStart = -1, memSecEnd = -1
while (off < buf.length) {
  const secStart = off
  const id = buf[off++]
  const [size, sizeEnd] = readLEB(buf, off)
  off = sizeEnd + size
  if (id === 5) { memSecStart = secStart; memSecEnd = off; break; }
}
if (memSecStart < 0) {
  console.error('未找到 memory section (id=5)，wasm 文件可能已修改或格式不符')
  process.exit(1)
}

// 解析原值
let p = memSecStart + 1
const [, sizeEnd] = readLEB(buf, p); p = sizeEnd
const [count] = readLEB(buf, p); p += count < 128 ? 1 : 2
const flag = buf[p++]
const [initP, p2] = readLEB(buf, p); p = p2
let maxP = -1
if (flag === 1) { const [mp, p3] = readLEB(buf, p); maxP = mp; }

console.log(`原 memory: initial=${initP} pages (${(initP * 64 / 1024).toFixed(0)}MB) maximum=${maxP} pages (${(maxP * 64 / 1024).toFixed(0)}MB)`)

if (initP <= NEW_INIT_PAGES) {
  console.log(`当前 initial 已 <= ${NEW_INIT_PAGES} pages，可能已 patch 过，跳过`)
  process.exit(0)
}

// 构造新 memory section
const payload = Buffer.concat([encodeLEB(1), Buffer.from([0x01]), encodeLEB(NEW_INIT_PAGES), encodeLEB(NEW_MAX_PAGES)])
const newSection = Buffer.concat([Buffer.from([5]), encodeLEB(payload.length), payload])
console.log(`新 memory: initial=${NEW_INIT_PAGES} pages (${(NEW_INIT_PAGES * 64 / 1024).toFixed(0)}MB) maximum=${NEW_MAX_PAGES} pages (${(NEW_MAX_PAGES * 64 / 1024).toFixed(0)}MB)`)

// 重建 wasm
const newWasm = Buffer.concat([buf.slice(0, memSecStart), newSection, buf.slice(memSecEnd)])

// 验证
const valid = WebAssembly.validate(newWasm)
console.log(`WebAssembly.validate: ${valid}`)
if (!valid) {
  console.error('验证失败！不写入。')
  process.exit(1)
}

// 备份并写入
fs.writeFileSync(wasmPath + '.bak', buf)
fs.writeFileSync(wasmPath, newWasm)
console.log(`已写入。原 ${buf.length} bytes → 新 ${newWasm.length} bytes`)
console.log(`备份: ${wasmPath}.bak`)
