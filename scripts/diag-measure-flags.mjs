import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const f = readdirSync(DIR).find(x => x.includes('返乡创业园'))
const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
const parsed = imp.parsePdfSemanticV2(rows, f)
let total = 0, topSections = 0, subSections = 0, measureUnits = 0
for (const sp of parsed.singleProjects) for (const u of sp.units) {
  let hasM = false
  for (const s of u.sections) {
    total++
    if (s.isMeasure) { hasM = true; topSections++ } else if (s.subOfMeasure) subSections++; else topSections++
  }
  if (hasM) measureUnits++
  for (const it of u.sections.flatMap(s => s.items)) {}
}
const items = parsed.singleProjects.flatMap(sp => sp.units.flatMap(u => u.sections.flatMap(s => s.items))).length
console.log({ items, totalSections: total, topSections, subSections, measureUnits })
const u0 = parsed.singleProjects[0].units[0]
console.log('食堂建筑 分部标记:', u0.sections.map(s => `${s.name}${s.isMeasure ? '[M]' : ''}${s.subOfMeasure ? '[SUB]' : ''}`).join(' | '))
