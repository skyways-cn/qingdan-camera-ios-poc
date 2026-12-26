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
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {}
}
const model = tbl.buildTableModel(rows)
let first = -1
for (let i=0;i<rows.length;i++) if(model.dataRows.has(i)){first=i;break}
console.log('首次数据行 idx',first,'page',rows[first]?.page)
for(let i=Math.max(0,first-6);i<first+8;i++){
  const r=rows[i]
  console.log(`P${r.page} #${i} ${model.dataRows.has(i)?'[DATA]':'      '} ${(r.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')}`)
}
