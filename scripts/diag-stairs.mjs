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
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
  if (it.code === '011702024002' || it.code === '011702024003' || it.code === '011702024001') console.log(`${u.name.slice(0,14)} | ${s.name} | ${it.code} | [${it.name}] | desc=[${(it.description||'').slice(0,40)}]`)
}
