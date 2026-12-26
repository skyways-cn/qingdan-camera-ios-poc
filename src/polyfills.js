/**
 * 旧版安卓 WebView 运行时 API 垫片。
 * 在应用入口最先引入，避免第三方库（如 pdf.js 新版）在旧内核上因缺少新 API 直接报错。
 */

// ES2024 Promise.withResolvers（Chrome/WebView 119+ 才有）
if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() {
    let resolve
    let reject
    const promise = new this((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
}

// ---------- 以下为内置 CAD 图纸查看器（three / mlightcad）在旧 WebView 上的兼容垫片 ----------

// ES2020 Promise.allSettled
if (typeof Promise.allSettled !== 'function') {
  Promise.allSettled = function allSettled(list) {
    return Promise.all(Array.from(list || [], item => Promise.resolve(item).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason })
    )))
  }
}

// ES2022 Object.hasOwn
if (typeof Object.hasOwn !== 'function') {
  Object.hasOwn = function hasOwn(obj, key) {
    return obj != null && Object.prototype.hasOwnProperty.call(Object(obj), key)
  }
}

// ES2021 String.prototype.replaceAll
if (typeof String.prototype.replaceAll !== 'function') {
  String.prototype.replaceAll = function replaceAll(search, replacement) {
    if (search instanceof RegExp) {
      if (!search.global) throw new TypeError('replaceAll must be called with a global RegExp')
      return this.replace(search, replacement)
    }
    return this.split(String(search)).join(String(replacement))
  }
}

// ES2019 Array.prototype.flat / flatMap / Object.fromEntries / String.trimStart / trimEnd
if (typeof Array.prototype.flat !== 'function') {
  Array.prototype.flat = function flat(depth) {
    const d = depth === undefined ? 1 : Number(depth)
    return this.reduce((acc, val) => acc.concat(d > 0 && Array.isArray(val) ? val.flat(d - 1) : val), [])
  }
}
if (typeof Array.prototype.flatMap !== 'function') {
  Array.prototype.flatMap = function flatMap(fn, thisArg) {
    return this.map(fn, thisArg).flat()
  }
}
if (typeof Object.fromEntries !== 'function') {
  Object.fromEntries = function fromEntries(entries) {
    const out = {}
    for (const pair of entries) out[pair[0]] = pair[1]
    return out
  }
}
if (typeof String.prototype.trimStart !== 'function') {
  String.prototype.trimStart = function trimStart() { return this.replace(/^\s+/, '') }
}
if (typeof String.prototype.trimEnd !== 'function') {
  String.prototype.trimEnd = function trimEnd() { return this.replace(/\s+$/, '') }
}

// ES2022 Array.prototype.at / String.prototype.at
if (typeof Array.prototype.at !== 'function') {
  const at = function at(index) {
    const len = this.length >>> 0
    const n = Math.trunc(Number(index)) || 0
    return this[n < 0 ? len + n : n]
  }
  Array.prototype.at = at
  if (typeof String.prototype.at !== 'function') {
    String.prototype.at = function (index) {
      return at.call(this, index)
    }
  }
}

// structuredClone（旧 WebView 无原生实现；用于查看器内部记录深拷贝）
if (typeof window.structuredClone !== 'function') {
  window.structuredClone = function structuredClone(value) {
    const seen = new WeakMap()
    const clone = (v) => {
      if (v === null || typeof v !== 'object') return v
      if (seen.has(v)) return seen.get(v)
      if (v instanceof Date) return new Date(v.getTime())
      if (v instanceof RegExp) return new RegExp(v.source, v.flags)
      if (ArrayBuffer.isView(v)) {
        return new v.constructor(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
      }
      if (v instanceof ArrayBuffer) return v.slice(0)
      if (Array.isArray(v)) {
        const arr = []
        seen.set(v, arr)
        for (let i = 0; i < v.length; i++) arr[i] = clone(v[i])
        return arr
      }
      if (typeof Map === 'function' && v instanceof Map) {
        const m = new Map()
        seen.set(v, m)
        v.forEach((val, key) => m.set(clone(key), clone(val)))
        return m
      }
      if (typeof Set === 'function' && v instanceof Set) {
        const s = new Set()
        seen.set(v, s)
        v.forEach(val => s.add(clone(val)))
        return s
      }
      const out = {}
      seen.set(v, out)
      for (const key of Object.keys(v)) out[key] = clone(v[key])
      return out
    }
    return clone(value)
  }
}
