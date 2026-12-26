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
for (let i = 1; i <= pdf.numPages; i++) {
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
}
console.log('=== 含 措施 / 表S 的行 ===')
for (let i = 0; i < rows.length; i++) {
  const full = rows[i].cells.map(c => c.s).join('')
  if (/单价措施项目费|措施项目|^\s*表S/i.test(full) || /^表S\.\d+$/.test(full.trim())) {
    console.log(`i=${i} p=${rows[i].page}: ${rows[i].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}
