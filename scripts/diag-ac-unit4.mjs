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
const pages = new Set()
for (const r of rows) if (r.cells.some(c => /工程名称.*食堂.*空调工程/.test(c.s))) pages.add(r.page)
console.log('食堂(空调工程) 页', [...pages])
const pg = [...pages].sort((a,b)=>a-b)
for (const p of pg) {
  const rs = rows.map((r,i)=>[i,r]).filter(([i,r]) => r.page === p)
  if (rs.some(([i,r]) => /031301017001/.test(r.cells.map(c=>c.s).join('')))) {
    const ii = rs.find(([i,r]) => /031301017001/.test(r.cells.map(c=>c.s).join('')))[0]
    console.log(`\n=== p=${p} i=${ii} ===`)
    for (let k = ii - 8; k <= ii + 2; k++) console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
    break
  }
}
