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
// 找 食堂(空调工程) 的页
let page = -1
for (const r of rows) { if (r.cells.some(c => /食堂\(空调工程\)/.test(c.s))) { page = r.page; break } }
console.log('食堂(空调工程) 首页', page)
// 该页码范围内找 031301017001
const end = page + 12
for (let i = 0; i < rows.length; i++) {
  if (rows[i].page < page || rows[i].page > end) continue
  if (/031301017001/.test(rows[i].cells.map(c => c.s).join(''))) {
    console.log(`\n=== 命中 i=${i} p=${rows[i].page} ===`)
    for (let k = i - 8; k <= i + 4; k++) console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
    break
  }
}
