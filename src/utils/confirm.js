import { reactive } from 'vue'

/**
 * 全局中文确认弹窗状态。
 * 安卓 WebView 的原生 confirm() 按钮是系统英文 "OK / Cancel"，
 * 因此所有删除等二次确认统一改用应用内弹窗（ConfirmDialog.vue），按钮固定为中文。
 */
export const confirmState = reactive({
  visible: false,
  title: '提示',
  message: '',
  confirmText: '确定',
  cancelText: '取消',
  danger: false,
  resolve: null
})

/**
 * 打开确认弹窗，返回 Promise<boolean>：点击确定 resolve(true)，取消/返回键 resolve(false)。
 * @param {{title?: string, message?: string, confirmText?: string, cancelText?: string, danger?: boolean}|string} options
 */
export function askConfirm(options) {
  const opts = typeof options === 'string' ? { message: options } : (options || {})
  // 若上一次弹窗尚未关闭，先按取消处理，避免 Promise 永远悬空
  if (confirmState.resolve) {
    const prev = confirmState.resolve
    confirmState.resolve = null
    prev(false)
  }
  return new Promise(resolve => {
    confirmState.title = opts.title || '提示'
    confirmState.message = opts.message || ''
    confirmState.confirmText = opts.confirmText || '确定'
    confirmState.cancelText = opts.cancelText || '取消'
    confirmState.danger = !!opts.danger
    confirmState.resolve = resolve
    confirmState.visible = true
  })
}

export function resolveConfirm(ok) {
  if (!confirmState.visible && !confirmState.resolve) return
  const resolve = confirmState.resolve
  confirmState.visible = false
  confirmState.resolve = null
  if (resolve) resolve(!!ok)
}
