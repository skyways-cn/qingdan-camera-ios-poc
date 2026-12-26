import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const pdfPath = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(pdfPath))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) rows.push({ ...r, page: i })
}
console.log('总行数', rows.length)
// 找含 "柱支撑高度" 或 "每增加1m" 或 "钢支撑" 的行
let hitIdx = []
for (let i = 0; i < rows.length; i++) {
  const full = rows[i].cells.map(c=>c.s).join('')
  if (/柱支撑高度|每增加1m|钢支撑/.test(full)) hitIdx.push(i)
}
console.log('命中行数', hitIdx.length, '索引', hitIdx.slice(0,20))
for (const i of hitIdx.slice(0,15)) {
  console.log(`\n--- i=${i} p=${rows[i].page} ---`)
  for (let k = Math.max(0,i-3); k <= Math.min(rows.length-1,i+4); k++) {
    console.log(`  ${k}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}
