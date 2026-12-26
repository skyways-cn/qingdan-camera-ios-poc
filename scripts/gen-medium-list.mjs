import { readFileSync, writeFileSync } from 'node:fs'
const m = JSON.parse(readFileSync('scripts/_medium_items.json', 'utf8'))
const L = []
const p = (s = '') => L.push(s)
p('# 工程管理相机 · 中置信项完整清单（v7.7）')
p('')
p('> 中置信（`confidence === "medium"`）= 补充清单码（`01B001` / `03B001` 等）、9 位国标码、自定义/其他码，按 v7.3 规则在导入预览中高亮待人工核对。')
p('> 共 **311 项**，全部为清单计价部分；定额计价项（v7.7 新增）按定额编号确定性识别，均为高置信，不进入本队列。')
p('')
p('## 一、按文件汇总')
p('')
p('| 文件 | 中置信项数 | 编码类型 |')
p('|---|---:|---|')
for (const f of m) {
  if (!f.mediumCount) continue
  const types = {}
  for (const it of f.mediums) types[it.codeType] = (types[it.codeType] || 0) + 1
  const tStr = Object.entries(types).map(([k, v]) => `${k}:${v}`).join(' / ')
  p(`| ${f.file} | ${f.mediumCount} | ${tStr} |`)
}
p(`| **合计** | **${m.reduce((a, b) => a + b.mediumCount, 0)}** | supplement:273 / other:38 |`)
p('')
p('## 二、按「编码 + 名称」归类（128 组）')
p('')
p('| 次数 | 编码 | 名称 | 类型 | 单位 | 出现文件数 |')
p('|---:|---|---|---|---:|---|')
const codeMap = new Map()
for (const f of m) for (const it of f.mediums) {
  const k = it.code + '|' + it.name + '|' + it.codeType
  if (!codeMap.has(k)) codeMap.set(k, { ...it, count: 0, files: new Set() })
  const e = codeMap.get(k); e.count++; e.files.add(f.file)
}
const arr = [...codeMap.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
for (const e of arr) p(`| ${e.count} | ${e.code} | ${e.name || '(空)'} | ${e.codeType} | ${e.unit || '-'} | ${e.files.size} |`)
p('')
p('## 三、逐文件明细')
p('')
for (const f of m) {
  if (!f.mediumCount) continue
  p(`### ${f.file}（${f.mediumCount} 项）`)
  p('')
  p('| 编码 | 名称 | 单位 | 单价 | 合价 | 分部 | 单位工程 | 类型 |')
  p('|---|---|---|---:|---:|---|---|---|')
  for (const it of f.mediums) {
    p(`| ${it.code} | ${it.name || '(空)'} | ${it.unit || '-'} | ${it.unitPrice || '-'} | ${it.totalPrice || '-'} | ${it.section || '-'} | ${it.unitName || '-'} | ${it.codeType} |`)
  }
  p('')
}
writeFileSync('E:/APP/工程管理相机/中置信项清单.md', L.join('\n'), 'utf8')
console.log('DONE -> E:/APP/工程管理相机/中置信项清单.md', L.length, 'lines')
