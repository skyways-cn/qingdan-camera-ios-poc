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
const sub = process.argv[2]
const { rows, model, parsed } = await load(sub)
console.log('MODEL', JSON.stringify({codeX:model.codeX,totalX:model.totalX,nameX:model.nameX,descX:model.descX,unitX:model.unitX}))
// 提取 PDF 中所有「名称列文字 + 合价列金额」标题行（分部小计）
const pdfSecAmts = []
for (let i = 0; i < rows.length; i++) {
  const cells = rows[i].cells || []
  if (model.dataRows.has(i)) continue
  const name = cells.filter(c => Math.abs(c.x - model.nameX) <= 30 && /[\u4e00-\u9fa5]/.test(tbl.clean(c.s))).map(c => tbl.clean(c.s)).join('')
  const amt = cells.filter(c => Math.abs(c.x - model.totalX) <= 55 && /^-?[\d,]+(\.\d+)?$/.test(tbl.clean(c.s))).map(c => tbl.toNum(c.s))
  if (name && amt.length && !/合计|小计|暂估|其中/.test(name)) pdfSecAmts.push({ name, amt: amt[0], page: rows[i].page, i })
}
console.log('PDF 分部标题金额行数:', pdfSecAmts.length)
pdfSecAmts.slice(0, 60).forEach(x => console.log(`  P${x.page} #${x.i} ${x.name} = ${x.amt}`))
console.log('PDF 分部标题金额合计:', pdfSecAmts.reduce((s,x)=>s+x.amt,0).toFixed(2))
// 识别分部合价合计
const rec = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
  rec.push({ name: s.name, amt: s.items.reduce((a,b)=>a+(b.totalPrice||0),0), n: s.items.length })
}
console.log('识别分部数:', rec.length, '合计:', rec.reduce((s,x)=>s+x.amt,0).toFixed(2))
