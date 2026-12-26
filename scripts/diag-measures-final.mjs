import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pdfPath = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(pdfPath))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  const rs = imp.pdfItemsToRows(c.items)
  for (const r of rs) rows.push({ ...r, page: i })
}
const parsed = imp.parsePdfSemanticV2(rows, 'x.pdf')
let items=0, low=0, med=0, badCodeNote=0, badSec=0, secTotal=0
const secNames = new Set()
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
  secTotal++; secNames.add(s.name)
  if (/编码[:：]|单价措施项目费|心单价|费表S|^\d{3,6}\)$|\(编码/.test(s.name)) { badSec++; console.log('异常分部:', s.name) }
  for (const it of s.items) {
    items++
    if (it.confidence==='low') low++
    if (it.confidence==='medium') med++
    if (/编码[:：]|\(011\d{3}\)|\d{3}\)$/.test(it.name)) { badCodeNote++; if(badCodeNote<10) console.log('异常名称:', it.code, it.name) }
  }
}
console.log(`总项=${items} 分部=${secTotal} 低=${low} 中=${med} 名称含编码标注=${badCodeNote} 异常分部=${badSec}`)
console.log('措施子分部名:', [...secNames].filter(n=>/混凝土模板|脚手架工程|垂直运输|大型机械/.test(n)))
