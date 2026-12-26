import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const startPage = Number(process.argv[3]||1), endPage = Number(process.argv[4]||3)
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {}
}
const model = tbl.buildTableModel(rows)
console.log('MODEL', JSON.stringify({codeX:model?.codeX,codeCols:model?.codeCols,nameX:model?.nameX,descX:model?.descX,unitX:model?.unitX,qtyX:model?.qtyX,priceX:model?.priceX,totalX:model?.totalX,dataRows:model?.dataRows?.size}))
for (let i=0;i<rows.length;i++){
  const r=rows[i]
  if(r.page<startPage||r.page>endPage) continue
  const cs=(r.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')
  if(cs.trim()) console.log(`P${r.page} #${i} ${model?.dataRows?.has(i)?'[DATA]':'      '} ${cs}`)
}
