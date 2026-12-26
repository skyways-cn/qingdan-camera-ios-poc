/** 校验：收紧编码规则后，编码列 x 位置是否有「旧规则匹配、新规则不匹配」的文本（即是否误杀真实编码） */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)

const SAMPLES = [
  ['江永', 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF'],
  ['铅山', 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF'],
  ['信州', 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf'],
  ['电梯', 'E:/APP/工程管理相机/参考文件/铅山城南新苑电梯层门漏水解决方案与报价.PDF']
]
const loose = s => { s = tbl.clean(s); return /^[0-9A-Za-z]{6,14}$/.test(s) && /\d/.test(s) && !/^\d{1,5}$/.test(s) }

for (const [label, p] of SAMPLES) {
  const data = new Uint8Array(readFileSync(p))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent()
    rows.push(...imp.pdfItemsToRows(c.items))
  }
  const model = tbl.buildTableModel(rows)
  if (!model) { console.log(label, '无模型'); continue }
  const cols = model.codeCols || [model.codeX]
  const tol = model.codeTol || 40
  const missed = new Map()
  let looseCount = 0, strictCount = 0
  for (const r of rows) for (const c of (r.cells || [])) {
    if (!cols.some(cx => Math.abs(c.x - cx) <= tol)) continue
    const s = tbl.clean(c.s)
    if (loose(s)) looseCount++
    if (tbl.isCodeCell(s)) strictCount++
    else if (loose(s)) missed.set(s, (missed.get(s) || 0) + 1)
  }
  console.log(`\n=== ${label} === codeCols=${cols.map(x => x.toFixed(0)).join(',')} 数据行=${model.dataRows.size}`)
  console.log(`  编码列内 loose=${looseCount} strict=${strictCount}`)
  console.log(`  被新规则排除的: ${missed.size ? [...missed.entries()].map(([s, n]) => `${s}×${n}`).join(' ') : '无'}`)
}
