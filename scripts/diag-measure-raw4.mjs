import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
for (const [sub, code] of [['弋阳县殡仪馆改扩建工程.PDF', '011702001001'], ['1.滨江片区', '050403001001'], ['柴桑区第三中学', '011705001001'], ['上饶某单位健身房', '0117']]) {
  const f = readdirSync(DIR).find(x => x.includes(sub))
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  let hit = -1
  for (let i = 0; i < rows.length; i++) { const t = rows[i].cells.map(c => c.s).join(''); if (t.includes(code) && rows[i].cells.length >= 4) { hit = i; break } }
  console.log(`\n##### ${f.slice(0, 30)} 首个措施项行 i=${hit}`)
  if (hit < 0) continue
  for (let k = Math.max(0, hit - 8); k <= Math.min(rows.length - 1, hit + 6); k++) {
    console.log(`  ${k} p${rows[k].page}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}
