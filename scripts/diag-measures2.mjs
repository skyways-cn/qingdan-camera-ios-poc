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
const lineText = r => r.cells.map(c => c.s).join(' ')
// 找含 "(编码" 或 "单价措施项目费表" 的页
const pages = new Set()
for (const r of rows) if (/单价措施项目费表|\(编码：/.test(lineText(r))) pages.add(r.page)
console.log('相关页', [...pages].slice(0, 30))
// 打印前 3 页完整单元格
for (const p of [...pages].slice(0, 3)) {
  console.log(`\n===== PAGE ${p} =====`)
  for (const r of rows.filter(r => r.page === p)) {
    const cs = r.cells.map(c => `${c.x.toFixed(1)}:${c.s}`).join(' | ')
    console.log(`y=${r.y.toFixed(1)}  ${cs}`)
  }
}
