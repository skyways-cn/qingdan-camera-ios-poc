/**
 * 诊断：列出低置信度（待核对）清单项在原始 PDF 文本行中的真实形态，
 * 用来判断哪些其实是「项目特征描述被拆成独立行」——如 图集号 / 带单位的设备规格。
 * 用法：node scripts/diag-low.mjs [样本key]
 */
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

async function loadRows(p) {
  const data = new Uint8Array(readFileSync(p))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent()
    rows.push(...imp.pdfItemsToRows(c.items))
  }
  return rows
}

const want = process.argv[2] || ''
for (const [label, p] of SAMPLES) {
  if (want && !label.includes(want)) continue
  const rows = await loadRows(p)
  const model = tbl.buildTableModel(rows)
  const parsed = imp.parsePdfSemanticV2(rows, p)
  const lows = []
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const sec of u.sections) for (const it of sec.items) {
    if (it.confidence === 'low') lows.push({ sp: sp.name, u: u.name, sec: sec.name, it })
  }
  console.log(`\n======== ${label}: 低置信度 ${lows.length} 项 ========`)
  // 找到每个低置信项在 allRows 中的原始行（按 code 定位最近的数据行）
  let shown = 0
  for (const rec of lows) {
    if (shown >= 28) { console.log(`... 还有 ${lows.length - shown} 项`); break }
    shown++
    const it = rec.it
    console.log(`- [${rec.sec}] code=${it.code} name="${it.name}" unit="${it.unit}" qty=${it.quantity}`)
    // 找包含该 code 的数据行
    let rowIdx = -1
    for (let i = 0; i < rows.length; i++) {
      if (!model.dataRows.has(i)) continue
      const cells = rows[i].cells || []
      if (cells.some(c => tbl.clean(c.s) === it.code)) { rowIdx = i; break }
    }
    if (rowIdx < 0) { console.log('   (未找到原始行)'); continue }
    console.log('   本行:', (rows[rowIdx].cells || []).map(c => `[x=${Math.round(c.x)}]${tbl.clean(c.s)}`).join(' | '))
    for (let j = rowIdx - 1; j >= Math.max(0, rowIdx - 2); j--) {
      console.log(`   上行-${rowIdx - j}:`, (rows[j].cells || []).map(c => `[x=${Math.round(c.x)}]${tbl.clean(c.s)}`).join(' | '))
    }
    for (let j = rowIdx + 1; j <= Math.min(rows.length - 1, rowIdx + 2); j++) {
      console.log(`   下行+${j - rowIdx}:`, (rows[j].cells || []).map(c => `[x=${Math.round(c.x)}]${tbl.clean(c.s)}`).join(' | '))
    }
  }
}
