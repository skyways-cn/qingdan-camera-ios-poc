import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
for (const sub of ['铅山', '江永', '信州', '电梯', '弋阳', '柴桑', '九江']) {
  const f = readdirSync(DIR).find(x => x.includes(sub))
  if (!f) continue
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  const model = pt.buildTableModel(rows)
  if (!model) { console.log(sub, 'NO MODEL'); continue }
  const samples = []
  for (let i = 0; i < rows.length; i++) {
    if (model.dataRows.has(i)) continue
    for (const c of rows[i].cells || []) {
      const s = String(c.s).trim()
      if (/^\d{2,4}$/.test(s) && Math.abs(c.x - model.codeX) <= 22) samples.push(`x-codeX=${(c.x-model.codeX).toFixed(1)} [${rows[i].cells.map(z=>z.s).join('|')}]`)
    }
  }
  console.log(`\n${sub} codeX=${model.codeX} 命中${samples.length}`)
  for (const s of samples.slice(0, 6)) console.log('  ', s)
}
