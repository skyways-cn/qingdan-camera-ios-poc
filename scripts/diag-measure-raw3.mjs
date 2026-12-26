import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
for (const sub of ['弋阳县殡仪馆改扩建工程.PDF', '1.滨江片区', '柴桑区第三中学', '上饶某单位健身房']) {
  const f = readdirSync(DIR).find(x => x.includes(sub))
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  let hit = -1
  for (let i = 0; i < rows.length; i++) {
    if (/措施项目/.test(rows[i].cells.map(c => c.s).join('')) && rows[i].cells.length <= 3) { hit = i; break }
  }
  console.log(`\n##### ${f.slice(0, 30)} 命中i=${hit}`)
  if (hit < 0) continue
  for (let k = Math.max(0, hit - 3); k <= Math.min(rows.length - 1, hit + 16); k++) {
    console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}
