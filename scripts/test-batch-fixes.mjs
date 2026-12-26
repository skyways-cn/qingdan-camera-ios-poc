/** 批量测试 5 处明确识别错误修复的回归验收（真实样本 + 真实解析代码） */
import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
let pass = 0, fail = 0
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n     期望: ${JSON.stringify(want)}\n     实际: ${JSON.stringify(got)}`}`)
  ok ? pass++ : fail++
}
const ok = (label, cond) => eq(label, !!cond, true)
const F = (sub) => readdirSync(DIR).find(f => f.includes(sub))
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
const allItems = (p) => { const out = []; for (const sp of p.singleProjects) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) out.push({ it, u, s, sp }); return out }
const allSecs = (p) => { const out = []; for (const sp of p.singleProjects) for (const u of sp.units) for (const s of u.sections) out.push({ s, u }); return out }

console.log('错误1｜同心景苑9、10号楼：列模型与名称')
{
  const { model, parsed } = await load('9、10号楼')
  ok('nameX 落在真实名称列 140.7', Math.abs(model.nameX - 140.74) < 2)
  const items = allItems(parsed)
  const billItems = items.filter(x => !x.sp.name.includes('定额计价'))
  eq('清单项 492', billItems.length, 492)
  eq('空名 0', items.filter(x => !x.it.name).length, 0)
  eq('低置信 0', items.filter(x => x.it.confidence === 'low').length, 0)
  eq('清单首项名称', billItems[0].it.name, '挖基坑土方')
  // 7.7 新增：定额计价表（表-01）独立识别
  const quotaItems = items.filter(x => x.sp.name.includes('定额计价'))
  ok('定额项已识别(>100)', quotaItems.length > 100)
  eq('定额项无项目特征', quotaItems.filter(x => x.it.description).length, 0)
}

console.log('错误2｜弋阳清标少量：巨型分部名拆分')
{
  const { parsed } = await load('清标少量')
  const secs = allSecs(parsed)
  eq('无超长分部名(>25字)', secs.filter(x => x.s.name.length > 25).length, 0)
  ok('单位工程含园建工程', allSecs(parsed).some(x => x.u.name === '园建工程'))
  const it = allItems(parsed).find(x => x.it.code === '040204001004')
  eq('人行道整形碾压名称不串后续分部', it.it.name, '人行道整形碾压')
}

console.log('错误3｜弋阳清标错漏项：双编码列规格误判')
{
  const { model, parsed } = await load('清标错漏项')
  eq('codeCols 只保留主编码列', model.codeCols.length, 1)
  const items = allItems(parsed)
  const specs = items.filter(x => /^(SC32|DN25|DN100|DN15|DN32)$/.test(x.it.code))
  eq('无规格误当编码', specs.length, 0)
  eq('低置信 0', items.filter(x => x.it.confidence === 'low').length, 0)
}

console.log('错误4｜返乡创业园：名称跨行合并越界')
{
  const { parsed } = await load('返乡创业园')
  const it = allItems(parsed).find(x => x.it.code === '010515001005')
  eq('钢筋项名称不串入下一项', it.it.name, '直径(mm)≤10现浇构件钢筋-现浇构件带肋钢筋HRB400以内')
  eq('疑似名称过长项(>45字)为 0', allItems(parsed).filter(x => x.it.name.length > 45).length, 0)
}

console.log('错误5｜滨江片区项目名跨页截断 + 封面大写金额串入')
{
  const check = async (sub, want) => {
    const { rows } = await load(sub)
    eq(`${sub.slice(0, 6)} 项目名`, imp.extractProjectName(rows), want)
  }
  await check('2-1.滨江', '滨江片区城乡一体化整体建设项目一期-中心地下停车场四期(合同内增减)')
  await check('3.滨江', '滨江片区城乡一体化整体建设项目一期-中心地下停车场四期--(设计变更）')
  await check('上饶某单位健身房改造.PDF', '上饶某单位健身房改造')
  await check('九江出入境', '中华人民共和国九江出入境边防检查站综合训练馆篮球场木地板铺设改造项目')
}

console.log('规则｜非国标清单码按「项目名称+计价单位+项目特征」三要素判定为补充清单编码')
{
  const { parsed } = await load('1.滨江')
  const items = allItems(parsed)
  const b = items.filter(x => /^B00\d$/.test(x.it.code))
  eq('滨江1 识别 B001~B007 共 7 项', b.length, 7)
  eq('B 码名称正确', b.map(x => x.it.name).join(','), 'LED福鹿,LED缤纷,LED时光,LED智慧树,LED知音,LED座椅,雾森装置')
  eq('B 码归入所在分部「亮化」', [...new Set(b.map(x => x.s.name))].join(','), '亮化')
  eq('B 码合价正确', Math.round(b.reduce((s, x) => s + x.it.totalPrice, 0) * 100) / 100, 3231511.34)
  eq('01B001001 洒水栓 识别', items.some(x => x.it.code === '01B001001' && x.it.name === '洒水栓'), true)
  const { parsed: p22 } = await load('2-2滨江')
  eq('滨江2-2 B012 箱变基础 识别', allItems(p22).some(x => x.it.code === 'B012' && x.it.name === '箱变基础'), true)
  const { parsed: pfx } = await load('返乡创业园')
  const db = allItems(pfx).filter(x => /^DB\d{6}$/.test(x.it.code))
  eq('返乡 DB 补充码 20 项', db.length, 20)
  eq('DB002001 排水沟盖板 识别', db.some(x => x.it.code === 'DB002001' && x.it.name === '排水沟盖板（直线型）'), true)
  // 上下文判定：isCodeCell 不认的码，isSupplementCodeCell + 三要素认
  eq('isCodeCell 拒绝单字母码 B001', tbl.isCodeCell('B001'), false)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
