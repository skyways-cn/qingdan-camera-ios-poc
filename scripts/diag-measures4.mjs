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
const patCodeNote = /^\(?编码[:：]?\d{3,6}\)?$|^\d{3,6}\)$/
const pat6 = /^0\d{5}$/
let noteRows = [], code6Title = [], sTable = 0
for (let i = 0; i < rows.length; i++) {
  for (const c of rows[i].cells) {
    if (patCodeNote.test(c.s.trim())) noteRows.push({ i, page: rows[i].page, x: c.x.toFixed(1), s: c.s.trim() })
    if (pat6.test(c.s.trim()) && Math.abs(c.x - 85.8) < 20) code6Title.push({ i, page: rows[i].page, x: c.x.toFixed(1), line: rows[i].cells.map(z=>z.s).join(' | ') })
  }
  const full = rows[i].cells.map(c=>c.s).join('')
  if (/^表S\.\d+$/.test(full.trim())) sTable++
}
console.log('编码标注行(单独cell)数', noteRows.length, '样例', noteRows.slice(0,12))
console.log('6位分部码@85.8 行数', code6Title.length, '样例', code6Title.slice(0,15))
console.log('表S.x 行数', sTable)
// 统计当前识别里名称含 "(编码" 或 纯6位码标注的项
const parsed = imp.parsePdfSemanticV2(rows, 'x.pdf')
let badName = 0, samples = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  if (/编码[:：]|^\(\d{3,6}\)/.test(it.name)) { badName++; if (samples.length<15) samples.push({code:it.code,name:it.name,sec:s.name}) }
}
console.log('当前名称含编码标注的项数', badName, samples)
