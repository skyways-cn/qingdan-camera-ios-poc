import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pdfPath = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(pdfPath))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) rows.push({ ...r, page: i })
}
console.log('=== 全部 6位码@85.8 标题行 + 后3行 ===')
for (let i = 0; i < rows.length; i++) {
  const c = rows[i].cells.find(z => /^0\d{5}$/.test(z.s.trim()) && Math.abs(z.x - 85.8) < 20)
  if (!c) continue
  console.log(`\n--- i=${i} p=${rows[i].page} ---`)
  for (let k = i; k <= i + 2; k++) {
    console.log(`  ${k}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}
