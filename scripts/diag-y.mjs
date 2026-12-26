import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const p = process.argv[2]
const pg = Number(process.argv[3])
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const c = await (await pdf.getPage(pg)).getTextContent()
const rows = imp.pdfItemsToRows(c.items)
rows.forEach(r => console.log(`y=${r.y.toFixed(1)}  ` + r.cells.map(x => `"${x.s}"@${x.x.toFixed(0)}`).join('  ')))
