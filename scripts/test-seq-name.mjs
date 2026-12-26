/** 「每条清单项唯一对应 1 个序号」名称反查纠偏专项验收（真实返乡 PDF + 真实识别链）：
 *  1) 序号 98「柱支撑高度超过3.6m，每增加1m 钢支撑」不被拆成 2 个项目名称
 *  2) 序号 99「电梯井壁」不吞入前项续行「1m 钢支撑」
 *  3) 同类折行（102/103/104、墙支撑/圈梁）名称归位准确
 *  4) 序号唯一性：无「每超过1m钢支撑XX」这类串名残片，钢筋项名称不回归 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)

const PDF = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(PDF))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const model = pt.buildTableModel(rows)
const parsed = imp.parsePdfSemanticV2(rows, 'x.pdf')

let pass = 0, fail = 0
const ok = (msg, cond) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg) } }
const eq = (msg, a, b) => ok(msg + ` (= ${b})`, a === b)

const allItems = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections)
  for (const it of s.items) allItems.push({ ...it, sec: s.name })

console.log('序号反查名称纠偏｜返乡创业园')
eq('序号索引已建立', !!model.seqIndex, true)
eq('清单项总数 3317', allItems.length, 3317)
eq('低置信 0', allItems.filter(i => i.confidence === 'low').length, 0)

// 序号 → 数据行 → 解析名称
const seqOf = model.seqIndex.rowSeq
const bySeq = new Map()
for (const d of model.seqIndex.dataIdx) {
  const seq = seqOf.get(d)
  if (seq != null) bySeq.set(seq, pt.parseRowCells(rows, d, model))
}
// 序号 98 出现在多个单位工程，取全部并断言每个都完整
const seq98 = [...model.seqIndex.dataIdx].filter(d => seqOf.get(d) === 98).map(d => pt.parseRowCells(rows, d, model))
// 序号在每个单位工程内独立编号，故 11 处序号 98 是不同清单项：校验每处名称完整、无未完词结尾、无串名残片
ok(`序号 98 出现 ${seq98.length} 次且名称全部完整（无未完词/残片）`,
   seq98.length > 0 && seq98.every(it => it?.name && !/(每增加|每超过)$/.test(it.name) && !/^(1m钢支撑|撑)/.test(it.name)))
eq('序号 98 编码 011702002004', seq98[0]?.code, '011702002004')
// P19 具体行（避免同名序号跨单位覆盖）
const at = (d) => pt.parseRowCells(rows, d, model)?.name
eq('P19 序号 98「柱支撑高度超过3.6m，每增加1m钢支撑」', at(854), '柱支撑高度超过3.6m，每增加1m钢支撑')
eq('P19 序号 99「电梯井壁」（不吞 1m 钢支撑）', at(858), '电梯井壁')
eq('P19 序号 102「梁支撑高度超过3.6m，每超过1m钢支撑」', at(873), '梁支撑高度超过3.6m，每超过1m钢支撑')
eq('P19 序号 103「板支撑高度超过3.6m，每增加1m钢支撑平板」', at(877), '板支撑高度超过3.6m，每增加1m钢支撑平板')
eq('P19 序号 104「有梁板」', at(880), '有梁板')
// P20 脚手架折行（v8.2 修复点）：名称/特征折行并行且横跨编码行
eq('P20 序号 109「综合脚手架」', at(890), '综合脚手架')
eq('P20 序号 110「砌筑高度在3.6m以外的砖块内墙脚手架」', at(893), '砌筑高度在3.6m以外的砖块内墙脚手架')
eq('P20 序号 111「电梯井字脚手架」（不吞 110 名称后半）', at(895), '电梯井字脚手架')
const descOf = (d) => pt.parseRowCells(rows, d, model)?.description
eq('P20 序号 109 特征不含 110 特征前半', /砌筑高度在3\.6m以外/.test(descOf(890) || ''), false)
eq('P20 序号 110 特征含完整折行', /砌筑高度在3\.6m以外的砖块内墙脚手/.test(descOf(893) || ''), true)

// 全局禁止「每(增加|超过)1m钢支撑」后紧跟另一构件名的串名残片
const badMerge = allItems.filter(it => /每(增加|超过)1m钢支撑(电梯井壁|直形墙|圈梁|有梁板|梁支撑|板支撑|柱支撑|平板有梁板)/.test(it.name || ''))
eq('串名残片项 0', badMerge.length, 0)
const badPrefix = allItems.filter(it => /^(1m钢支撑|撑|每增加1m钢支撑|每超过1m钢支撑)/.test(it.name || ''))
eq('续行残片开头项 0', badPrefix.length, 0)
// 钢筋项名称不回归（v7.4 修复点）
const rebar = allItems.find(it => it.code === '010515001005')
eq('钢筋项名称不回归', rebar?.name, '直径(mm)≤10现浇构件钢筋-现浇构件带肋钢筋HRB400以内')
// 脚手架折行串名/截断全局禁止（v8.2 修复点）
const badScaffold = allItems.filter(it => /^(砌筑高度在3\.6m以外的|砖块内墙脚手架)/.test(it.name || '') && it.name !== '砌筑高度在3.6m以外的砖块内墙脚手架' && it.name !== '砖块内墙脚手架')
eq('脚手架名称截断/串名 0', badScaffold.length, 0)
const scaffoldOK = allItems.filter(it => it.code === '011701002001' && /脚手架工程/.test(it.sec))
eq('措施「脚手架工程」分部 011701002001 全部为完整名称', scaffoldOK.length >= 5 && scaffoldOK.every(it => it.name === '砌筑高度在3.6m以外的砖块内墙脚手架'), true)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
