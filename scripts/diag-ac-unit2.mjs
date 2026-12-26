import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const f = readdirSync(DIR).find(x => x.includes('返乡创业园'))
const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
const hits = []
for (let i = 0; i < rows.length; i++) if (rows[i].cells.some(c => /脚手架搭拆/.test(c.s))) hits.push([i, rows[i].page])
console.log('脚手架搭拆 行', hits.map(h => h.join(':')).join(' '))
// 看 p8 附近? 还是直接用 page 范围在 360-400 找
const cand = hits.find(([i], k) => rows[i].page >= 360)
if (cand) {
  const i = cand[0]
  console.log(`\n=== i=${i} p=${rows[i].page} ===`)
  for (let k = i - 10; k <= i + 4; k++) console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
}
