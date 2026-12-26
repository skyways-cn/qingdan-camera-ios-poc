import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const F = sub => readdirSync(DIR).find(f => f.includes(sub))
const sub = process.argv[2]
const f = F(sub)
const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
}
const model = tbl.buildTableModel(rows)
const parsed = imp.parsePdfSemanticV2(rows, f)
// PDF 分部标题行：名称列(x≈130) + 合价列(金额 x≈433~447)
const pdfSec = []
for (let i = 0; i < rows.length; i++) {
  const cells = rows[i].cells || []
  if (model.dataRows.has(i)) continue
  const name = cells.filter(c => Math.abs(c.x - 130) <= 25 && /[\u4e00-\u9fa5]/.test(tbl.clean(c.s))).map(c => tbl.clean(c.s)).join('')
  const amtC = cells.filter(c => Math.abs(c.x - 433) <= 25 && /^-?[\d,]+\.\d{2}$/.test(tbl.clean(c.s)))
  if (name && amtC.length && !/合计|小计|暂估|其中|工程名称/.test(name)) {
    pdfSec.push({ name, amt: parseFloat(amtC[0].s.replace(/,/g,'')), page: rows[i].page })
  }
}
// 识别分部合价
const rec = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections)
  rec.push({ name: s.name, amt: s.items.reduce((a,b)=>a+(b.totalPrice||0),0), n: s.items.length })
console.log('PDF分部标题行数:', pdfSec.length, '合计:', pdfSec.reduce((s,x)=>s+x.amt,0).toFixed(2))
console.log('识别分部数:', rec.length, '合计:', rec.reduce((s,x)=>s+x.amt,0).toFixed(2))
// 按名称匹配对比
console.log('=== PDF标题行 vs 识别分部（按名匹配，差异>1元）===')
for (const p of pdfSec) {
  const m = rec.find(r => r.name === p.name)
  if (!m || Math.abs(m.amt - p.amt) > 1) console.log(`  P${p.page} ${p.name}: PDF=${p.amt} 识别=${m?m.amt:'无此分部'}(${m?m.n:0}项) 差=${m?(p.amt-m.amt).toFixed(2):'-'}`)
}
