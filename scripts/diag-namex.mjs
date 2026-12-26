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
for (let i = 1; i <= pdf.numPages; i++) {
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {}
}
const model = tbl.buildTableModel(rows)
const CODE = /^\d{9}$|^\d{12}$|^\d{2}[A-Za-z]{1,2}\d{2,4}$|^[A-Za-z]{2,6}\d{1,5}$/
const hasCn = s => /[\u4e00-\u9fa5]/.test(s)
// nameCands 按 x 聚类统计（只统计 dataRows）
const xCount = new Map()
for (const i of model.dataRows) for (const c of (rows[i].cells||[])) {
  const s = tbl.clean(c.s)
  if (hasCn(s) && !tbl.isUnitCell(s) && c.x > model.codeX + 8 && c.x < model.unitX - 8) {
    const x = Math.round(c.x/5)*5
    xCount.set(x, (xCount.get(x)||0)+1)
  }
}
console.log('dataRows内中文cell x分布:', [...xCount.entries()].sort((a,b)=>b[1]-a[1]).slice(0,15))
// 找出中文 cell 在 x<120 的 dataRows 样本
let shown = 0
for (const i of model.dataRows) {
  const near = (rows[i].cells||[]).filter(c=>{const s=tbl.clean(c.s);return hasCn(s)&&c.x>model.codeX+8&&c.x<120})
  if (near.length && shown < 8) {
    console.log(`P${rows[i].page} #${i} 近编码中文:`, (rows[i].cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | '))
    shown++
  }
}
// 找 x≈230 编码的样本行
let shown2 = 0
for (let i=0;i<rows.length;i++) for (const c of (rows[i].cells||[])) {
  if (CODE.test(c.s.trim()) && Math.abs(c.x-230)<20 && shown2<5) {
    console.log(`x≈230编码 P${rows[i].page} #${i}:`, (rows[i].cells||[]).map(cc=>`${cc.s}@${Math.round(cc.x)}`).join(' | '))
    shown2++
  }
}
