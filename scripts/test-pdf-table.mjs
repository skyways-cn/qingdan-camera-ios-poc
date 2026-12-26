/** L2 表格结构层测试：真实样本验证列模型 + 名称跨行合并 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)

let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg) } else { fail++; console.log('  ✗ ' + msg) } }

async function extractRows(path) {
  const data = new Uint8Array(readFileSync(path))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const allRows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent()
    allRows.push(...imp.pdfItemsToRows(c.items))
  }
  return allRows
}

const CASES = [
  {
    name: '江永', path: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF',
    checks: [
      { kw: '03B009', nameHas: '报警柱', unit: '个', qty: 2 },
      { kw: '030507008019', nameHas: '监控', unit: '台' }
    ]
  },
  {
    name: '铅山', path: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF',
    checks: [
      { kw: '010103002001', nameHas: '余方弃置', unit: 'm3' },
      { kw: '010302004001', nameHas: '护筒', unit: 'm', qty: 7870 }
    ]
  },
  {
    name: '信州', path: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf',
    checks: [
      { kw: '010401001001', nameHas: '砖基础', unit: 'm3', qty: 3.868 },
      { kw: '010401004001', nameHas: '多孔砖墙', unit: 'm3' }
    ]
  }
]

for (const c of CASES) {
  console.log('\n=== ' + c.name + ' ===')
  const allRows = await extractRows(c.path)
  const model = tbl.buildTableModel(allRows)
  ok(!!model, '列模型建立成功')
  if (!model) continue
  console.log(`  列中心: code=${model.codeX.toFixed(0)} name=${model.nameX.toFixed(0)} desc=${model.descX ? model.descX.toFixed(0) : '-'} unit=${model.unitX.toFixed(0)} qty=${model.qtyX.toFixed(0)} price=${model.priceX.toFixed(0)} total=${model.totalX.toFixed(0)}`)
  console.log(`  数据行: ${model.dataRows.size}`)
  for (const chk of c.checks) {
    // 找编码所在行
    let rowIdx = -1
    for (const i of model.dataRows) {
      if ((allRows[i].cells || []).some(x => tbl.clean(x.s) === chk.kw)) { rowIdx = i; break }
    }
    if (rowIdx < 0) { ok(false, `${chk.kw} 行未找到`); continue }
    const r = tbl.parseRowCells(allRows, rowIdx, model)
    ok(!!r, `${chk.kw} 解析成功`)
    if (!r) continue
    ok(r.name.includes(chk.nameHas), `${chk.kw} 名称「${r.name}」含「${chk.nameHas}」`)
    if (chk.unit) ok(r.unit === chk.unit, `${chk.kw} 单位=${r.unit}（期望 ${chk.unit}）`)
    if (chk.qty != null) ok(Math.abs(r.quantity - chk.qty) < 0.01, `${chk.kw} 工程量=${r.quantity}（期望 ${chk.qty}）`)
    console.log(`     特征: ${String(r.description).slice(0, 40)}`)
  }
}

console.log('\n=== 特征碎片不得识别为清单项（v6.9） ===')
ok(!tbl.isCodeCell('6x33mm') && !tbl.isCodeCell('900MHz') && !tbl.isCodeCell('1050kg') && !tbl.isCodeCell('x121mm'), '设备规格碎片不是编码')
{
  const yRows = await extractRows('E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF')
  const yModel = tbl.buildTableModel(yRows)
  const idx1 = yRows.findIndex(r => (r.cells || []).some(c => tbl.clean(c.s) === '6x33mm'))
  const idx2 = yRows.findIndex(r => (r.cells || []).some(c => tbl.clean(c.s) === '900MHz'))
  ok(idx1 >= 0 && !yModel.dataRows.has(idx1), '江永「6x33mm」行（特征列）不算数据行')
  ok(idx2 >= 0 && !yModel.dataRows.has(idx2), '江永「900MHz」行（特征列）不算数据行')

  const qRows = await extractRows('E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF')
  const qModel = tbl.buildTableModel(qRows)
  const idx3 = qRows.findIndex(r => (r.cells || []).some(c => tbl.clean(c.s) === '14J936'))
  ok(idx3 >= 0 && !qModel.dataRows.has(idx3), '铅山「14J936」图集号行（特征列）不算数据行')
  const idx4 = qRows.findIndex(r => (r.cells || []).some(c => tbl.clean(c.s) === '00010104'))
  ok(idx4 >= 0 && !qModel.dataRows.has(idx4), '铅山「00010104」（人材机表 8 位编码）不算数据行')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
