import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const F = sub => readdirSync(DIR).find(f => f.includes(sub))
async function load(sub) {
  const f = F(sub)
  const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
  }
  return { f, rows, parsed: imp.parsePdfSemanticV2(rows, f) }
}
const mode = process.argv[2]
if (mode === 'jj') {
  const { parsed } = await load('九江出入境')
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items)
    console.log('九江识别项:', JSON.stringify(it))
}
if (mode === 'bcode') {
  // 检查所有19份中 B\d{2,3} 单字母补充码出现次数与位置
  for (const f of readdirSync(DIR).filter(x=>/\.(pdf|PDF)$/.test(x)).sort()) {
    const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
    const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
    const rows = []
    for (let i = 1; i <= pdf.numPages; i++) { try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {} }
    const hits = []
    for (let i=0;i<rows.length;i++) for (const c of (rows[i].cells||[])) if (/^[A-Z]\d{2,3}$/.test(String(c.s).trim())) hits.push({page:rows[i].page,s:String(c.s).trim(),x:Math.round(c.x)})
    if (hits.length) console.log(f.slice(0,30),'单字母码',hits.length,'样例:',hits.slice(0,6).map(h=>`${h.s}@${h.x}P${h.page}`).join(','))
  }
}
if (mode === 'tongxin') {
  const { parsed } = await load('同心景苑公共租赁房项目工程造价鉴定意见书1-19号楼')
  console.log('单项数:', parsed.singleProjects.length)
  for (const sp of parsed.singleProjects.slice(0,5)) {
    console.log('单项:', sp.name, '单位数:', sp.units.length)
    for (const u of sp.units.slice(0,3)) console.log('   单位:', u.name, '分部数:', u.sections.length, '项:', u.sections.reduce((a,s)=>a+s.items.length,0), '分部名:', u.sections.slice(0,4).map(s=>s.name).join('/'))
  }
}
