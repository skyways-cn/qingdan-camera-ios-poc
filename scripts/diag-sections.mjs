// 诊断：提取 PDF 中真实的分部标题行（名称列文本 + 合价列数字，无编码），并对比当前 V2 的分部结果
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
const pageOf = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) { rows.push(r); pageOf.push(i) }
}
const model = tbl.buildTableModel(rows)
console.log('总行', rows.length, '数据行', model ? model.dataRows.size : 0, 'nameX', model && Math.round(model.nameX), 'unitX', model && Math.round(model.unitX), 'totalX', model && Math.round(model.totalX))

// 候选分部标题：非数据行；有中文文本落在名称列附近；且有数字（合价）；无编码；无单位
const heads = []
for (let i = 0; i < rows.length; i++) {
  if (model && model.dataRows.has(i)) continue
  const cells = rows[i].cells || []
  if (!cells.length) continue
  if (cells.some(c => tbl.isCodeCell(c.s))) continue
  const nameCells = cells.filter(c => tbl.clean(c.s) && /[\u4e00-\u9fa5A-Za-z]/.test(c.s) && Math.abs(c.x - model.nameX) < 30)
  const numCells = cells.filter(c => tbl.isNumCell(c.s) && c.x > model.unitX - 20 && tbl.clean(c.s).length >= 4)
  if (!nameCells.length || !numCells.length) continue
  const txt = nameCells.map(c => tbl.clean(c.s)).join('')
  if (/汇总表|计价表|本页小计|合计|注：|工程名称|标段|其中/.test(txt)) continue
  if (txt.length > 24) continue
  heads.push({ i, page: pageOf[i], txt, x: Math.round(nameCells[0].x), num: tbl.clean(numCells[numCells.length - 1].s) })
}
console.log('\n=== PDF 中疑似分部标题行 (' + heads.length + ') ===')
for (const h of heads) console.log(`P${h.page} #${h.i}  x=${h.x}  "${h.txt}"  = ${h.num}`)

// 当前 V2 结果
const r = imp.parsePdfSemanticV2(rows, p)
console.log('\n=== 当前 V2 解析结果 ===')
for (const sp of r.singleProjects) {
  console.log('单项工程:', sp.name)
  for (const u of sp.units) {
    console.log('  单位工程:', u.name, ' 分部数', u.sections.length)
    for (const s of u.sections) {
      console.log(`    - [${s.code}] ${s.name} : ${s.items.length} 项  首项=${s.items[0] && s.items[0].code} ${s.items[0] && s.items[0].name}`)
    }
  }
}
