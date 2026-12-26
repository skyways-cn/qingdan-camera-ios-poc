import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const files = readdirSync(DIR).filter(f => f.endsWith('.pdf')).sort()
const RE = /措施|模板|脚手架|垂直运输|大型机械|超高|安全文明|夜间施工|二次搬运|冬雨季|已完工程|临时设施|赶工|优质|按质论价|总承包服务|措施项目费|单价措施/
for (const f of files) {
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  let parsed
  try { parsed = imp.parsePdfSemanticV2(rows, f) } catch (e) { console.log('ERR', f, e.message); continue }
  const secs = []
  let items = 0
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
    items += s.items.length
    if (RE.test(s.name)) secs.push(`${u.name.slice(0,14)}::[${s.name}](${s.items.length})`)
  }
  console.log(`\n### ${f.slice(0,26)} | 项${items} | 措施类分部${secs.length}`)
  for (const s of secs.slice(0, 14)) console.log('   ', s)
  if (secs.length > 14) console.log('    ... 共', secs.length)
}
