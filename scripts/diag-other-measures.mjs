import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const subs = ['上饶某单位健身房', '同心景苑公共租赁房项目工程造价鉴定意见书1-19', '弋阳县殡仪馆改扩建工程.PDF', '柴桑区第三中学', '1.滨江片区']
for (const sub of subs) {
  const f = readdirSync(DIR).find(x => x.includes(sub))
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {} }
  const parsed = imp.parsePdfSemanticV2(rows, f)
  console.log(`\n##### ${f.slice(0, 34)}`)
  let shown = 0
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
    if (!/措施/.test(s.name)) continue
    if (shown++ > 6) continue
    console.log(` 单位[${u.name.slice(0,18)}] 分部[${s.name}] code=${s.code} n=${s.items.length}`)
    for (const it of s.items.slice(0, 4)) console.log(`    ${it.code} | ${it.name} | ${it.unit} | ${it.quantity} | ${it.totalPrice} | desc=${(it.description||'').slice(0,30)}`)
  }
}
