import { readFileSync, writeFileSync } from 'node:fs'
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
const parsed = imp.parsePdfSemanticV2(rows, pdfPath.split('/').pop())
console.log('projectName', parsed.projectName, 'singles', parsed.singleProjects.length)
let totalItems = 0
const secList = []
for (const sp of parsed.singleProjects) {
  for (const u of sp.units) {
    for (const s of u.sections) {
      totalItems += s.items.length
      secList.push({ single: sp.name, unit: u.name, sec: s.name, n: s.items.length,
        firstCodes: s.items.slice(0,3).map(i=>i.code).join('|'),
        firstNames: s.items.slice(0,2).map(i=>i.name).join('|') })
    }
  }
}
console.log('totalItems', totalItems, 'sections', secList.length)
// 找出措施相关分部
console.log('\n=== 措施相关分部 ===')
for (const s of secList) if (/措施/.test(s.sec) || /措施/.test(s.unit)) console.log(JSON.stringify(s))
// 找出编码异常/名称含编码的项
console.log('\n=== 名称含编码的项（前80）===')
let cnt = 0
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  if (it.name && /^\s*[0-9A-Za-z\u4e00-\u9fa5]{0,4}\d{6,}/.test(it.name) || (it.name && /^\d{6,}/.test(it.name))) {
    if (cnt++ < 80) console.log(`code=[${it.code}] name=[${it.name.slice(0,60)}] unit=[${u.name}] sec=[${s.name}] p=${it.page}`)
  }
}
console.log('名称含编码项总数', cnt)
writeFileSync(`${ROOT}/scripts/_measures_sec.json`, JSON.stringify(secList, null, 2))
