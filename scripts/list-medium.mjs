import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const cs = await import(pathToFileURL(`${ROOT}/src/utils/codeSemantics.js`).href)
const dir = process.argv[2]
const outFile = process.argv[3] || 'scripts/_medium_items.json'
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
const all = []
for (const f of files) {
  const t0 = Date.now()
  const data = new Uint8Array(readFileSync(`${dir}/${f}`))
  let pdf
  try { pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise }
  catch (e) { console.log('ERR', f, e.message); continue }
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
  }
  let parsed
  try { parsed = imp.parsePdfSemanticV2(rows, f) }
  catch (e) { console.log('ERR parse', f, e.message); continue }
  const mediums = []
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
    if (it.confidence !== 'medium') continue
    const c = cs.classifyCode(it.code, it.supplementByContext)
    mediums.push({ code: it.code, name: it.name, description: (it.description || '').slice(0, 60), unit: it.unit,
      quantity: it.quantity, unitPrice: it.unitPrice, totalPrice: it.totalPrice, wage: it.wage,
      single: sp.name, unitName: u.name, section: s.name, page: it.page, codeType: c.type })
  }
  all.push({ file: f, pages: pdf.numPages, mediumCount: mediums.length, mediums })
  console.log(`${f} | 中置信 ${mediums.length} | ${Date.now() - t0}ms`)
  writeFileSync(outFile, JSON.stringify(all, null, 2))
}
console.log('DONE ->', outFile, 'total', all.reduce((a, b) => a + b.mediumCount, 0))
