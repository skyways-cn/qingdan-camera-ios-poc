// 诊断：逐行打印指定页的所有 row（含 cell 文本与 x），用于观察分部标题行形态
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const p = process.argv[2]
const from = Number(process.argv[3] || 1)
const to = Number(process.argv[4] || 3)
const kw = process.argv[5] || ''
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
console.log('页数', pdf.numPages)
for (let i = from; i <= Math.min(to, pdf.numPages); i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  console.log(`\n========== PAGE ${i} (${rs.length} rows) ==========`)
  for (const r of rs) {
    const line = (r.cells || []).map(cc => `${JSON.stringify(cc.s)}@${Math.round(cc.x)}`).join('  ')
    if (kw && !line.includes(kw)) continue
    console.log(line)
  }
}
