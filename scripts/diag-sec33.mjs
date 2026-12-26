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
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
  if (/^\d{2}$/.test(s.name)) {
    console.log(`单位[${u.name}] 分部[${s.name}] code=${s.code} n=${s.items.length} items=${s.items.map(i=>i.code+' '+i.name+' p'+i.page).join('; ')}`)
  }
}
