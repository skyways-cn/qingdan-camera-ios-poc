/**
 * Worker 作用域内的旧内核 API 垫片。
 * 主线程的 src/polyfills.js 不会作用于 Worker，这里补齐 acad-ts 可能用到的较新 API。
 */
if (typeof Array.prototype.at !== 'function') {
  const at = function at(index) {
    const len = this.length >>> 0
    const n = Math.trunc(Number(index)) || 0
    return this[n < 0 ? len + n : n]
  }
  Array.prototype.at = at
  if (typeof String.prototype.at !== 'function') {
    String.prototype.at = function (index) { return at.call(this, index) }
  }
}

if (typeof Object.hasOwn !== 'function') {
  Object.hasOwn = function hasOwn(obj, key) {
    return obj != null && Object.prototype.hasOwnProperty.call(Object(obj), key)
  }
}

if (typeof Promise.allSettled !== 'function') {
  Promise.allSettled = function allSettled(list) {
    return Promise.all(Array.from(list || [], item => Promise.resolve(item).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason })
    )))
  }
}

if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() {
    let resolve
    let reject
    const promise = new this((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
}
