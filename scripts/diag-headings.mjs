// 诊断：列出 PDF 中「非数据行」的文本，观察真实的分部标题形态
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) rows.push({ ...r, page: i })
}
const model = tbl.buildTableModel(rows)
console.log('总行数', rows.length, '数据行', model ? model.dataRows.size : 0)
console.log('codeX', model && model.codeX, 'codeCols', model && model.codeCols, 'nameX', model && model.nameX, 'descX', model && model.descX, 'unitX', model && model.unitX)
let count = 0
for (let i = 0; i < rows.length; i++) {
  if (model && model.dataRows.has(i)) continue
  const cells = rows[i].cells || []
  const line = cells.map(c => c.s).join(' | ')
  const t = line.replace(/\s+/g, '')
  if (!t) continue
  if (/第\s*\d+\s*页|共\s*\d+\s*页|本页小计|合计|项目编码|序号|项目名称|项目特征|计量单位|工程量|综合单价|综合合价|工程名称|标段|清单与计价表|表-|造价软件|注：/.test(t)) continue
  if (t.length > 60) continue
  count++
  console.log(`P${rows[i].page} #${i} [${t.length}] ${line}  || xs: ${cells.map(c => Math.round(c.x)).join(',')}`)
}
console.log('候选标题行数', count)
