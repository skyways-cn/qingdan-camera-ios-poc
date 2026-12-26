import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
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
  return { f, rows, model: tbl.buildTableModel(rows), parsed: imp.parsePdfSemanticV2(rows, f) }
}
const mode = process.argv[2]
if (mode === 'bj1') {
  // 滨江1：PDF 汇总表分部分项合计 vs 识别项合价合计
  const { rows, parsed } = await load('1.滨江')
  console.log('=== 滨江1 汇总表/合计行原文 ===')
  for (let i = 0; i < rows.length; i++) {
    const l = (rows[i].cells || []).map(c => c.s).join('').replace(/\s/g, '')
    if (/分部分项工程量清单计价合计|分部分项工程费|分部分项合计|工程总造价|单位工程/.test(l) && /\d{5,}/.test(l)) {
      if (i < 120) console.log(`P${rows[i].page} #${i}: ${(rows[i].cells || []).map(c => `${c.s}@${Math.round(c.x)}`).join(' | ')}`)
    }
  }
  // 统计识别项合价分布：按分部求和
  console.log('=== 滨江1 分部合价合计 ===')
  for (const sp of parsed.singleProjects) for (const u of sp.units) {
    let sum = 0
    for (const s of u.sections) {
      const ss = s.items.reduce((a, b) => a + (b.totalPrice || 0), 0)
      sum += ss
      console.log(`  ${s.name}: ${ss.toFixed(2)} (${s.items.length}项)`)
    }
    console.log('  单位合计:', sum.toFixed(2))
  }
}
if (mode === 'bj21') {
  const { rows, parsed } = await load('2-1.滨江')
  console.log('=== 滨江2-1 汇总表/合计行原文 ===')
  for (let i = 0; i < rows.length; i++) {
    const l = (rows[i].cells || []).map(c => c.s).join('').replace(/\s/g, '')
    if (/分部分项工程量清单计价合计|分部分项工程费|分部分项合计|工程总造价/.test(l) && /\d{5,}/.test(l)) {
      if (i < 120) console.log(`P${rows[i].page} #${i}: ${(rows[i].cells || []).map(c => `${c.s}@${Math.round(c.x)}`).join(' | ')}`)
    }
  }
  console.log('=== 滨江2-1 分部合价合计 ===')
  for (const sp of parsed.singleProjects) for (const u of sp.units) {
    let sum = 0
    for (const s of u.sections) {
      const ss = s.items.reduce((a, b) => a + (b.totalPrice || 0), 0)
      sum += ss
      console.log(`  ${s.name}: ${ss.toFixed(2)} (${s.items.length}项)`)
    }
    console.log('  单位合计:', sum.toFixed(2))
  }
}
