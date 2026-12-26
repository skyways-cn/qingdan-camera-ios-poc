import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const dir = process.argv[2]
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
const CODE = /^\d{9}$|^\d{12}$|^\d{2}[A-Za-z]{1,2}\d{2,4}$|^[A-Za-z]{2,6}\d{1,5}$/
const res = []
for (const f of files) {
  const data = new Uint8Array(readFileSync(`${dir}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {}
  }
  const model = tbl.buildTableModel(rows)
  // 模型认定的数据行中，编码列上的严格编码
  let modelCodeRows = 0
  const codeColSample = []
  if (model) for (const i of model.dataRows) {
    const cs = (rows[i].cells||[]).filter(c=>CODE.test(c.s.trim()) && (model.codeCols||[]).some(x=>Math.abs(c.x-x)<=model.codeTol))
    if (cs.length) { modelCodeRows++; if(codeColSample.length<5) codeColSample.push(cs[0].s) }
  }
  // 全表所有严格编码 cell（不限列）
  const allCodeCells = []
  for (let i=0;i<rows.length;i++) for (const c of (rows[i].cells||[])) if (CODE.test(c.s.trim())) allCodeCells.push(c.s.trim())
  // 汇总金额行（PDF 文本里 合计/总计 后面的数字）
  const totals = []
  for (let i=0;i<rows.length;i++){
    const line=(rows[i].cells||[]).map(c=>c.s).join(' ')
    if(/合\s*计|总\s*计|总造价|工程造价/.test(line) && /\d{4,}/.test(line)){
      const nums=line.match(/\d{1,3}(?:,\d{3})*\.\d{2}/g)
      if(nums) totals.push({page:rows[i].page, line:line.slice(0,120), max:nums.map(n=>Number(n.replace(/,/g,''))).sort((a,b)=>b-a)[0]})
    }
  }
  const parsed = imp.parsePdfSemanticV2(rows, f)
  let itemCount=0
  for(const sp of parsed.singleProjects)for(const u of sp.units)for(const s of u.sections)itemCount+=s.items.length
  const r={file:f, modelCodeRows, allCodeCells:allCodeCells.length, itemCount, codeX:model?.codeX, codeCols:model?.codeCols, codeTol:model?.codeTol, nameX:model?.nameX, descX:model?.descX, codeColSample, totals:totals.slice(0,6)}
  res.push(r)
  console.log(`${f}\n  模型编码行=${modelCodeRows} 全表编码cell=${allCodeCells.length} 识别项=${itemCount} | codeX=${model?.codeX} codeCols=${JSON.stringify(model?.codeCols)} nameX=${model?.nameX} descX=${model?.descX} | 样本=${codeColSample.join(',')}`)
  if(totals.length) console.log('  PDF合计行:', totals.slice(0,3).map(t=>`P${t.page}:${t.max}`).join(' | '), ' 例:', totals[0].line)
  writeFileSync(`${ROOT}/scripts/batch-audit.json`, JSON.stringify(res,null,2))
}
