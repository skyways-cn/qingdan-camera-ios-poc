import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const f = readdirSync(DIR).find(x => x.includes('返乡创业园'))
const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
const model = pt.buildTableModel(rows)
let n = 0
for (let i = 0; i < rows.length; i++) {
  if (!model.dataRows.has(i)) continue
  if (rows[i].cells.some(c => String(c.s).trim() === '011702024002') && rows[i].page >= 35 && rows[i].page <= 40) {
    console.log(`\n=== i=${i} p=${rows[i].page} seq=${model.seqIndex?.rowSeq.get(i)} ===`)
    for (let k = i - 3; k <= i + 5; k++) console.log(`  ${k}${model.dataRows.has(k)?'[D]':'   '}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
    if (++n >= 1) break
  }
}
