import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const files = readdirSync(DIR).filter(f => f.endsWith('.pdf')).sort()
for (const f of files) {
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  const model = pt.buildTableModel(rows)
  if (!model) continue
  const diffs = []
  for (const r of rows) {
    const cs = r.cells || []
    if (model.dataRows.has(rows.indexOf(r))) continue
    const code = cs.find(c => /^\d{2,4}$/.test(String(c.s).trim()) && Math.abs(c.x - model.codeX) <= 40)
    const nm = cs.find(c => /[\u4e00-\u9fa5]/.test(String(c.s)) && Math.abs(c.x - model.nameX) <= 30)
    const amt = cs.find(c => pt.isNumCell(String(c.s)) && Math.abs(c.x - model.totalX) <= 40)
    if (code && (nm || amt)) { diffs.push((code.x - model.codeX).toFixed(1)) }
  }
  if (diffs.length) {
    const uniq = {}
    for (const d of diffs) uniq[d] = (uniq[d] || 0) + 1
    console.log(f.slice(0, 22).padEnd(24), 'codeX=' + model.codeX, '2-4位码x-codeX 分布:', JSON.stringify(uniq))
  }
}
