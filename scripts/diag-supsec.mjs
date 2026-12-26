import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items)) }
const r = imp.parsePdfSemanticV2(rows, p)
for (const sp of r.singleProjects) for (const u of sp.units) {
  console.log(`[单位] ${u.name}`)
  for (const s of u.sections) {
    const sup = s.items.filter(it => /^\d{2}[A-Za-z]/.test(it.code)).length
    console.log(`   [分部] ${s.name}  项${s.items.length}  其中补充码${sup}`)
  }
}
