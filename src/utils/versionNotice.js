// 覆盖安装升级提示：用 Preferences 记录上次启动版本，覆盖安装时数据保留。
// 新版本首次启动时对比 versionCode，弹窗告知用户「旧版本 → 新版本」。
import { Preferences } from '@capacitor/preferences'
import { APP_VERSION, APP_VERSION_CODE } from '../version'

const KEY_VERSION = 'gcxc_last_version'
const KEY_CODE = 'gcxc_last_version_code'

// 升级提示功能首次引入时的基线版本：仅用于从「无记录功能的旧版本」冷启动升级时显示旧版本号。
// 之后每次都是新版本写入记录、下一版读取，不再依赖此常量。
const LEGACY_VERSION = '5.5'
const LEGACY_CODE = 22

/** 读取原生安装信息（首次安装时间 / 最后更新时间），判断是否覆盖安装升级 */
function readInstallInfo() {
  try {
    if (window.GcNative && typeof window.GcNative.getInstallInfo === 'function') {
      const raw = window.GcNative.getInstallInfo()
      return raw ? JSON.parse(raw) : null
    }
  } catch (e) { /* ignore */ }
  return null
}

/**
 * 检测是否为覆盖安装后的版本变化。
 * 无论结果如何，都会把当前版本写入存储，作为下次启动的对比基准。
 * @returns {Promise<{fromVersion,fromCode,toVersion,toCode,isUpgrade}|null>}
 *          null 表示无需提示（首次安装 / 版本相同 / 读取异常）
 */
export async function checkVersionUpgrade() {
  try {
    const [{ value: oldVersion }, { value: oldCodeStr }] = await Promise.all([
      Preferences.get({ key: KEY_VERSION }),
      Preferences.get({ key: KEY_CODE }),
    ])
    const oldCode = Number(oldCodeStr || 0)

    // 先落库当前版本，保证下次启动时以本次版本为基准
    await Promise.all([
      Preferences.set({ key: KEY_VERSION, value: APP_VERSION }),
      Preferences.set({ key: KEY_CODE, value: String(APP_VERSION_CODE) }),
    ])

    // 情况一：有历史记录（正常升级路径，版本号准确）
    if (oldVersion && oldCode) {
      if (oldCode === APP_VERSION_CODE) return null
      return {
        fromVersion: oldVersion,
        fromCode: oldCode,
        toVersion: APP_VERSION,
        toCode: APP_VERSION_CODE,
        isUpgrade: APP_VERSION_CODE > oldCode,
      }
    }

    // 情况二：无历史记录（首次引入本功能 / 数据被清理）
    // 用原生安装时间判断：覆盖安装时 lastUpdateTime 明显晚于 firstInstallTime
    const info = readInstallInfo()
    if (info && info.firstInstallTime > 0 && info.lastUpdateTime > 0) {
      const updatedGap = Number(info.lastUpdateTime) - Number(info.firstInstallTime)
      if (updatedGap > 1000) {
        return {
          fromVersion: LEGACY_VERSION,
          fromCode: LEGACY_CODE,
          toVersion: APP_VERSION,
          toCode: APP_VERSION_CODE,
          isUpgrade: true,
        }
      }
    }
    return null
  } catch (e) {
    // 浏览器调试或存储异常时静默跳过，不影响 APP 启动
    return null
  }
}
