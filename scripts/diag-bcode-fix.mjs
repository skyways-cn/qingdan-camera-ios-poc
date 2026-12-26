import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const F = sub => readdirSync(DIR).find(f => f.includes(sub))
async function load(sub) {
  const f = F(sub)
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
  }
  return { f, rows, model: tbl.buildTableModel(rows), parsed: imp.parsePdfSemanticV2(rows, f) }
}
const { parsed } = await load('1.滨江')
let bcodes = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  if (/^B00\d$/.test(it.code)) bcodes.push({ code: it.code, name: it.name, sec: s.name, total: it.totalPrice, conf: it.confidence })
}
console.log('识别到的 B00x 补充码:', bcodes.length)
bcodes.forEach(x => console.log(`  ${x.code} | ${x.name} | 分部=${x.sec} | 合价=${x.total} | ${x.conf}`))
console.log('B码合计:', bcodes.reduce((s,x)=>s+x.total,0).toFixed(2))
// 总项数、总价
let total=0, price=0
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) { total++; price += it.totalPrice||0 }
console.log('总项数:', total, '总价:', price.toFixed(2))
