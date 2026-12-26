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
let cnt=0
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  if (/柱支撑|高度超过3\.6m|每增加1m|每超过1m|钢支撑/.test(it.name||'') || /011702002004|011702006004|011702016001/.test(it.code||'')) {
    console.log(`p=${it.page} code=[${it.code}] name=[${it.name}] desc=[${(it.description||'').slice(0,60)}] unit=[${it.unit}] qty=[${it.quantity}] total=[${it.totalPrice}] sec=[${s.name}]`)
    if(++cnt>60) break
  }
}
