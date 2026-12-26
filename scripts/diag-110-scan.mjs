import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const PDF = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(PDF))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const model = pt.buildTableModel(rows)
const seqOf = model.seqIndex.rowSeq
const dataIdx = model.seqIndex.dataIdx
const inName = c => Math.abs(c.x - model.nameX) < model.nameTol
const inDesc = c => model.descX != null && Math.abs(c.x - model.descX) < model.descTol
const nameText = c => { const s=pt.clean(c.s); if(!s||pt.isUnitCell(s)||pt.isNumCell(s)) return ''; return /[\u4e00-\u9fa5]/.test(s)?s:'' }

// 找出所有「非数据行，同时有名称列文字与特征列文字」的行
let cnt = 0
const samples = []
for (let j = 0; j < rows.length; j++) {
  if (model.dataRows.has(j)) continue
  const cs = rows[j].cells || []
  const n = cs.filter(c=>inName(c)&&nameText(c)).map(nameText).join('')
  const d = cs.filter(c=>inDesc(c)&&nameText(c)).map(nameText).join('')
  if (n && d) {
    cnt++
    const prev = dataIdx.filter(x=>x<j).slice(-1)[0]
    const next = dataIdx.filter(x=>x>j)[0]
    samples.push({j, p:rows[j].page, prev, prevSeq:seqOf.get(prev), next, nextSeq:seqOf.get(next), n, d})
  }
}
console.log('同行含名称列+特征列文字的非数据行总数:', cnt)
for (const s of samples.slice(0, 40)) {
  console.log(`  j=${s.j} p=${s.p} 前D=${s.prev}(seq${s.prevSeq}) 后D=${s.next}(seq${s.nextSeq}) | 名「${s.n}」 | 特「${s.d.slice(0,50)}」`)
}
