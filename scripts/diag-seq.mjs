import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const pdfPath = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(pdfPath))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) rows.push({ ...r, page: i })
}
const model = pt.buildTableModel(rows)
console.log('MODEL', JSON.stringify({codeX:model.codeX,nameX:model.nameX,descX:model.descX,unitX:model.unitX,qtyX:model.qtyX,totalX:model.totalX,codeCols:model.codeCols,dataRows:model.dataRows.size}))
// 序号列：编码左侧的纯正整数 cell 的 x 聚类
const seqXs=[]
for (const i of model.dataRows) for (const c of rows[i].cells) {
  if (/^\d{1,4}$/.test(c.s.trim()) && c.x < model.codeX - 8) seqXs.push(c.x)
}
const cnt={}
for (const x of seqXs) { const k=x.toFixed(1); cnt[k]=(cnt[k]||0)+1 }
console.log('序号列候选 x 分布', Object.entries(cnt).sort((a,b)=>b[1]-a[1]).slice(0,10))
// 数据行有序号的比例 + 序号连续性
const seqX = parseFloat(Object.entries(cnt).sort((a,b)=>b[1]-a[1])[0][0])
let withSeq=0, withoutSeq=0
for (const i of model.dataRows) {
  const has = rows[i].cells.some(c=>/^\d{1,4}$/.test(c.s.trim()) && Math.abs(c.x-seqX)<12)
  if(has) withSeq++; else withoutSeq++
}
console.log(`数据行 ${model.dataRows.size}：有序号 ${withSeq}，无序号 ${withoutSeq}`)
// 打印 P19 序号 90-100 数据行的序号/编码
console.log('\n=== P19 数据行序号对照 ===')
for (const i of model.dataRows) {
  if(rows[i].page!==19) continue
  const seq = rows[i].cells.find(c=>/^\d{1,4}$/.test(c.s.trim()) && Math.abs(c.x-seqX)<12)
  const code = rows[i].cells.find(c=>pt.isCodeCell(c.s) && Math.abs(c.x-model.codeX)<40)
  const name = rows[i].cells.filter(c=>Math.abs(c.x-model.nameX)<46).map(c=>c.s).join('')
  if(seq && +seq.s>=90 && +seq.s<=102) console.log(`  i=${i} seq=${seq.s} code=${code?.s} name=[${name}]`)
}
