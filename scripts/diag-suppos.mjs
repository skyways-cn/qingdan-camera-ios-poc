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
const idxs = [...model.dataRows].sort((a,b)=>a-b)
for (let k = 0; k < idxs.length; k++) {
  const it = tbl.parseRowCells(rows, idxs[k], model)
  if (!it) continue
  if (/^\d{2}[A-Za-z]/.test(it.code)) {
    console.log(`--- 补充项 @row${idxs[k]}: ${it.code} | ${it.name}`)
    for (let d = -4; d <= 4; d++) {
      const ii = idxs[k+d]
      if (ii === undefined) continue
      const x = tbl.parseRowCells(rows, ii, model)
      console.log(`   ${d===0?'>>':'  '} @${ii} y=${rows[ii].y.toFixed(0)} ${x ? x.code + ' | ' + x.name : '(无数据)'}`)
    }
  }
}
