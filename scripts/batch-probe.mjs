import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const dir = process.argv[2]
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
for (const f of files) {
  const data = new Uint8Array(readFileSync(`${dir}/${f}`))
  try {
    const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
    let chars = 0
    for (let i = 1; i <= Math.min(pdf.numPages, 8); i++) {
      const c = await (await pdf.getPage(i)).getTextContent()
      chars += c.items.reduce((s, it) => s + (it.str ? it.str.length : 0), 0)
    }
    console.log(`${f}\t页数=${pdf.numPages}\t前8页字符=${chars}\t${chars < 200 ? '疑似扫描件/无文本层' : '有文本层'}`)
  } catch (e) {
    console.log(`${f}\tERROR ${e.message}`)
  }
}
