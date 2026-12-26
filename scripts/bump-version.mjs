#!/usr/bin/env node
/**
 * 版本号升级脚本（遵循用户约定）
 *   小改动（日常更新/修复）：小数点后 +1，例如 1.0 → 1.1、1.1 → 1.2 … 1.9 → 2.0
 *   大改动（架构/代际升级）：整数位 +1 且小数位归 0，例如 1.x → 2.0
 *
 * 用法：
 *   node scripts/bump-version.mjs minor     # 小改动 +0.1（默认）
 *   node scripts/bump-version.mjs major     # 大改动 整数位 +1
 *   node scripts/bump-version.mjs show      # 仅查看当前版本
 *
 * 同步文件：
 *   src/version.js                  APP_VERSION / APP_VERSION_CODE（唯一来源）
 *   package.json                    version（映射为 x.y.0，符合 semver）
 *
 * 注意：安卓版本号（android/app/build.gradle 的 versionName / versionCode）自 2026-12-26
 * 起已与华为对齐并固定为 1.0.0 / 52，不再随本脚本自动升级；如需调整须手动修改。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const mode = (args[0] || 'minor').toLowerCase()

const versionFile = join(root, 'src', 'version.js')
const src = readFileSync(versionFile, 'utf8')
const verMatch = src.match(/APP_VERSION\s*=\s*'([^']+)'/)
const codeMatch = src.match(/APP_VERSION_CODE\s*=\s*(\d+)/)
if (!verMatch) {
  console.error('无法从 src/version.js 读取 APP_VERSION')
  process.exit(1)
}
const current = verMatch[1]
const currentCode = codeMatch ? Number(codeMatch[1]) : 1

if (mode === 'show') {
  console.log(`当前版本：${current}（versionCode ${currentCode}）`)
  process.exit(0)
}

const [majorStr, minorStr = '0'] = current.split('.')
let major = parseInt(majorStr, 10)
let minor = parseInt(minorStr, 10)
if (!Number.isFinite(major) || !Number.isFinite(minor)) {
  console.error(`无法解析当前版本号：${current}`)
  process.exit(1)
}

if (mode === 'major') {
  major += 1
  minor = 0
} else if (mode === 'minor') {
  minor += 1
  if (minor > 9) {
    // 小数点后只保留一位，超过 9 进位为整数位 +1
    major += 1
    minor = 0
  }
} else {
  console.error(`未知参数：${mode}（可用：minor | major | show）`)
  process.exit(1)
}

const next = `${major}.${minor}`
const nextCode = currentCode + 1

// 1) src/version.js
writeFileSync(
  versionFile,
  src
    .replace(/APP_VERSION\s*=\s*'[^']+'/, `APP_VERSION = '${next}'`)
    .replace(/APP_VERSION_CODE\s*=\s*\d+/, `APP_VERSION_CODE = ${nextCode}`),
  'utf8'
)

// 2) package.json（映射为 semver：主.次.修订 → x.y.0）
const pkgFile = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
pkg.version = `${major}.${minor}.0`
writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

// 3) 安卓版本号已固定（与华为对齐 1.0.0 / 52），不再自动升级

console.log(`版本已升级：${current} → ${next}（versionCode ${currentCode} → ${nextCode}）`)
console.log('已同步：src/version.js、package.json（安卓版本号已固定，不再自动升级）')
console.log('提示：重新构建前请确认 SettingsView 通过 APP_VERSION 显示版本号，无需手动改各处文案。')
