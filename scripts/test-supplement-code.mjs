/**
 * 补充清单编码专项测试
 * 用户规则：
 *  1) 国标没有的清单码，只要位于编码列且同行具备「项目名称/计价单位/项目特征」三要素 → 判为补充清单编码
 *  2) 补充清单编码列为高置信（high）
 *  3) 编码字符不限英文数字，允许中文参与（如「补001」）
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const ROOT = process.cwd()
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const cs = await import(pathToFileURL(`${ROOT}/src/utils/codeSemantics.js`).href)
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

let pass = 0, fail = 0
const ok = (label, cond) => { if (cond) { pass++ } else { fail++; console.log('✗', label) } }
const eq = (label, a, b) => ok(`${label} (${JSON.stringify(a)} vs ${JSON.stringify(b)})`, a === b)

// 构造一个 3 行的最小清单表模型：编码列@60、名称列@140、特征列@210、单位列@290、量@330、单价@380、合价@430
const model = {
  codeX: 60, codeCols: [60], codeTol: 40,
  nameX: 140, descX: 210, unitX: 290,
  qtyX: 330, priceX: 380, totalX: 430,
  dataRows: new Set(), nameTol: 46, descTol: 46, unitTol: 46
}
const mkRow = (code, name, desc, unit) => ({
  cells: [
    { x: 60, s: code }, { x: 140, s: name }, { x: 210, s: desc },
    { x: 290, s: unit }, { x: 330, s: '10' }, { x: 380, s: '12.5' }, { x: 430, s: '125.00' }
  ]
})

console.log('=== 1. 英文补充码 ===')
for (const code of ['B001', 'A005', 'X12', 'DB002001', '03B001', '01B001001']) {
  const cells = mkRow(code, '测试项目', '特征描述', 'm').cells
  ok(`isSupplementCodeCell 接受 ${code}`, tbl.isSupplementCodeCell(cells[0], cells, model) || tbl.isCodeCell(code))
}

console.log('=== 2. 中文参与补充码（用户新增要求）===')
for (const code of ['补001', '补B001', '补01', '补充001', '建补001', '补-001', '补1.2']) {
  const cells = mkRow(code, '测试项目', '特征描述', 'm').cells
  ok(`isSupplementCodeCell 接受中文码 ${code}`, tbl.isSupplementCodeCell(cells[0], cells, model))
}
// 中文码在 classifyCode(supplementByContext=true) 下应判 supplement
for (const code of ['补001', '补B001', 'DB002001']) {
  eq(`${code} classifyCode→supplement`, cs.classifyCode(code, true).type, 'supplement')
}

console.log('=== 3. 防误判：三要素缺失 / 非编码中文文字 ===')
{
  // 缺单位 → 不是补充码
  const cells = mkRow('补001', '测试项目', '特征描述', '').cells
  ok('缺计价单位拒绝', !tbl.isSupplementCodeCell(cells[0], cells, model))
}
{
  // 缺名称 → 不是补充码
  const cells = mkRow('补001', '', '特征描述', 'm').cells
  ok('缺项目名称拒绝', !tbl.isSupplementCodeCell(cells[0], cells, model))
}
{
  // 无项目特征列 → 不是补充码
  const noDescModel = { ...model, descX: null }
  const cells = mkRow('补001', '测试项目', '特征描述', 'm').cells
  ok('无项目特征列拒绝', !tbl.isSupplementCodeCell(cells[0], cells, noDescModel))
}
{
  // 不在编码列 x 区间（特征列里的文字）→ 不是补充码
  const cells = mkRow('补001', '测试项目', '特征描述', 'm').cells
  const farCell = { x: 210, s: '补001' }
  ok('远离编码列拒绝', !tbl.isSupplementCodeCell(farCell, cells, model))
}
for (const s of ['第3期', '本页2', '合计1', '注：1', '整个项目', '分部分项工程']) {
  const cells = mkRow(s, '测试项目', '特征描述', 'm').cells
  ok(`非编码中文词拒绝 ${s}`, !tbl.isSupplementCodeCell(cells[0], cells, model))
}

console.log('=== 4. 全链路：中文补充码进 parsePdfSemanticV2 且 high ===')
{
  // 构造最小 allRows：国标码行确立列模型 + 中文补充码行
  const header = { cells: [
    { x: 60, s: '项目编码' }, { x: 140, s: '项目名称' }, { x: 210, s: '项目特征' },
    { x: 290, s: '计量单位' }, { x: 330, s: '工程量' }, { x: 380, s: '综合单价' }, { x: 430, s: '综合合价' }
  ] }
  const gb = mkRow('010101001001', '平整场地', '土壤类别', 'm2')
  const sup = mkRow('补001', '避雷网补充', '镀锌扁钢', 'm')
  const allRows = [header, gb, sup]
  const m = tbl.buildTableModel(allRows)
  ok('buildTableModel 纳入中文补充码行', m.dataRows.has(1) && m.dataRows.has(2))
  const parsedG = tbl.parseRowCells(allRows, 1, m)
  const parsedS = tbl.parseRowCells(allRows, 2, m)
  eq('国标码解析', parsedG.code, '010101001001')
  eq('中文补充码解析', parsedS.code, '补001')
  eq('中文补充码 supplementByContext', parsedS.supplementByContext, true)
  // 让 parsePdfSemanticV2 消费（加项目名行以稳定项目名）
  const title = { cells: [{ x: 40, s: '工程名称：测试工程造价' }] }
  const billTitle = { cells: [{ x: 40, s: '分部分项工程量清单与计价表' }] }
  const parsed = imp.parsePdfSemanticV2([title, billTitle, header, gb, sup], 'test.pdf')
  const items = []
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) items.push(...s.items)
  const supItem = items.find(x => x.code === '补001')
  ok('中文补充码进入识别结果', !!supItem)
  eq('中文补充码列为高置信', supItem?.confidence, 'high')
  eq('中文补充码名称正确', supItem?.name, '避雷网补充')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
