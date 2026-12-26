// 诊断：找出「4位分部码 + 金额」标题行（铅山格式），按工程名称分块打印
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
const pageOf = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) { rows.push(r); pageOf.push(i) }
}
const model = tbl.buildTableModel(rows)
console.log('总行', rows.length, '数据行', model.dataRows.size, 'codeX', Math.round(model.codeX), 'nameX', Math.round(model.nameX), 'unitX', Math.round(model.unitX), 'totalX', Math.round(model.totalX))
let unit = ''
for (let i = 0; i < rows.length; i++) {
  const cells = rows[i].cells || []
  const full = cells.map(c => c.s).join('').replace(/\s/g, '')
  const nv = imp.parseNameLine(cells)
  if (nv && /清单与计价表|清单计价表/.test(full) === false) { /* name line */ }
  if (nv) { unit = nv; console.log(`\n【单位工程行】P${pageOf[i]} ${unit}`) }
  if (model.dataRows.has(i)) continue
  if (cells.some(c => tbl.isCodeCell(c.s))) continue
  if (cells.some(c => tbl.isUnitCell(c.s))) continue
  const codeCell = cells.find(c => Math.abs(c.x - model.codeX) < 40 && /^\d{2,4}[A-Za-z]?\d{0,2}$/.test(tbl.clean(c.s)))
  const amt = cells.find(c => c.x > model.unitX && tbl.isNumCell(c.s) && tbl.clean(c.s).length >= 3)
  if (codeCell && amt) {
    const nm = cells.filter(c => tbl.clean(c.s) && /[\u4e00-\u9fa5A-Za-z]/.test(c.s) && Math.abs(c.x - model.nameX) < 40).map(c => tbl.clean(c.s)).join('')
    if (/本页|合计|小计|注：|金额|暂估/.test(nm)) continue
    console.log(`P${pageOf[i]}  ${tbl.clean(codeCell.s).padEnd(8)} ${tbl.clean(amt.s).padStart(14)}  ${nm}`)
  }
}
