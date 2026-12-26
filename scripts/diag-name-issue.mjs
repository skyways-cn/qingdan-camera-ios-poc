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
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const parsed = imp.parsePdfSemanticV2(rows, 'x.pdf')
let odd=0, samples=[]
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  const nm = it.name||''
  // 疑似串名/残片：以"1m钢支撑/撑/每增加/每超过"开头，或名称含"钢支撑"后紧跟别的项目名
  if (/^(1m钢支撑|撑|每增加|每超过|1m|钢支撑)/.test(nm) || /每(增加|超过)1m钢支撑.*(电梯井壁|直形墙|圈梁|有梁板|平板|梁支撑|板支撑|柱支撑)/.test(nm)) {
    odd++
    if(samples.length<40) samples.push(`${it.code} [${nm}] desc=[${(it.description||'').slice(0,30)}] ${s.name}`)
  }
}
console.log('疑似串名/残片项数', odd)
samples.forEach(s=>console.log(' ', s))
