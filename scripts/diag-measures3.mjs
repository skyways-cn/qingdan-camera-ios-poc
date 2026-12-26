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
const model = pt.buildTableModel(rows)
console.log('MODEL', JSON.stringify({ ...model, dataRows: model.dataRows.size }))
// P19 相关行：从 y=340 到 y=250 的识别判定
console.log('\n=== P19 措施项目区域逐行判定 ===')
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]
  if (r.page !== 19) continue
  const txt = r.cells.map(c => c.s).join(' | ')
  const isData = model.dataRows.has(i)
  let parsed = ''
  if (isData) { const it = pt.parseRowCells(rows, i, model); parsed = it ? `code=${it.code} name=${it.name}` : 'null' }
  console.log(`i=${i} y=${r.y.toFixed(1)} ${isData?'[DATA]':'[    ]'} ${parsed?' => '+parsed:''}  :: ${txt}`)
}
