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
for (let i = 1; i <= pdf.numPages; i++) { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items)) }
const model = tbl.buildTableModel(rows)
const r = imp.parsePdfSemanticV2(rows, p)
let total = 0, items = 0
for (const sp of r.singleProjects) for (const u of sp.units) {
  let usum = 0, uc = 0
  for (const s of u.sections) for (const it of s.items) { usum += it.totalPrice; uc++ }
  total += usum; items += uc
  console.log(`${sp.name.slice(0,10)} | ${u.name.slice(0,22).padEnd(22)} 分部${String(u.sections.length).padStart(2)} 项${String(uc).padStart(3)} 合计=${usum.toFixed(2)}`)
}
console.log(`总计: 数据行=${model?model.dataRows.size:0} 解析项=${items} 总价=${total.toFixed(2)}`)
