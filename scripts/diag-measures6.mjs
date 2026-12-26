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
for (const sp of parsed.singleProjects) for (const u of sp.units) {
  if (!/食堂（建筑/.test(u.name)) continue
  console.log('=== 单位:', u.name, '===')
  for (const s of u.sections) console.log(`  [${s.name}] code=${s.code} n=${s.items.length} codes=${s.items.slice(0,3).map(i=>i.code).join('|')}`)
}
