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
for (let i = 0; i < rows.length; i++) { if (/031301017001/.test(rows[i].cells.map(c => c.s).join('')) && rows[i].cells.some(c => /^0\d{2,}/.test(c.s) && c.s.length >= 12)) hits.push([i, rows[i].page]) }
console.log('命中行', hits.map(h => h.join(':')).join(' '))
// 打印第一个命中前 8 行
const i0 = hits.length ? hits[0][0] : -1
if (i0 >= 0) for (let k = i0 - 8; k <= i0 + 2; k++) console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
