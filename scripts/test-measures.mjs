/** 措施项目识别专项验收（真实返乡 PDF + 真实识别链）：
 *  1) 措施项目统一归入一个「措施项目」分部分项；措施表里无计价单位的标题行（0117xx）作为其子分部
 *  2) 措施子分部（6 位国标分部码 + 名称 + 金额）带 subOfMeasure 标记，能被前端折叠展示
 *  3) (编码：011702) / 701) 等编码标注不串进清单项名称
 *  4) 措施表末尾的「表S.1 / 表S.3」表号标签不混入清单项名称
 *  5) 措施总标题（单价措施项目费）不与子分部名粘连，也不残留为独立分部名 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const PDF = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(PDF))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const parsed = imp.parsePdfSemanticV2(rows, 'x.pdf')

let pass = 0, fail = 0
const ok = (msg, cond) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg) } }
const eq = (msg, a, b) => ok(msg + ` (= ${b})`, a === b)

const allSections = [], allItems = []
for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) {
  allSections.push({ unit: u.name, sec: s.name, code: s.code, items: s.items, isMeasure: !!s.isMeasure, subOfMeasure: !!s.subOfMeasure })
  for (const it of s.items) allItems.push({ ...it, unit: u.name, sec: s.name })
}
const topSections = allSections.filter(s => !s.subOfMeasure)
const subSections = allSections.filter(s => s.subOfMeasure)
const secNames = new Set(allSections.map(s => s.sec))

console.log('措施项目识别｜返乡创业园')
eq('单项 1', parsed.singleProjects.length, 1)
eq('清单项总数 3317', allItems.length, 3317)
eq('顶级分部 208（含措施项目父分部）', topSections.length, 208)
eq('措施子分部 22', subSections.length, 22)
eq('低置信 0', allItems.filter(i => i.confidence === 'low').length, 0)
eq('中置信 0', allItems.filter(i => i.confidence === 'medium').length, 0)

// 1) 措施项目统一为一个分部分项，子分部带父子标记
const measureParents = allSections.filter(s => s.isMeasure)
eq('措施项目父分部 20（建筑单位 8 + 安装/空调等 12）', measureParents.length, 20)
ok('措施项目父分部名称统一为「措施项目」', measureParents.every(s => s.sec === '措施项目'))
ok('措施项目父分部都带 isMeasure 标记', measureParents.length > 0 && measureParents.every(s => s.isMeasure))
ok('无「单价措施项目费 / 技术措施项目 / 施工洞口技术措施项目」残留分部名',
  !allSections.some(s => /单价措施项目费|技术措施项目/.test(s.sec)))
// 食堂（建筑、装饰工程）单位：措施项目在最后，下面 3 个子分部
const canteen = parsed.singleProjects[0].units.find(u => /食堂（建筑/.test(u.name))
ok('食堂建筑单位最后一个顶级分部是「措施项目」',
  !!canteen && (() => { const tops = canteen.sections.filter(s => !s.subOfMeasure); return tops[tops.length - 1]?.name === '措施项目' && tops[tops.length - 1]?.isMeasure })())
const canteenSubs = (canteen?.sections || []).filter(s => s.subOfMeasure).map(s => s.name + ':' + s.code)
eq('食堂建筑措施项目下 3 个子分部（混凝土模板/脚手架/垂直运输 + 6 位码）',
  canteenSubs.join('|'), '混凝土模板及支架(撑):011702|脚手架工程:011701|垂直运输:011703')
ok('食堂建筑措施项目父分部自身无清单项，项都在子分部里',
  canteen && canteen.sections.find(s => s.isMeasure).items.length === 0)
// 安装单位：措施项目直接带清单项（脚手架搭拆）
const install = parsed.singleProjects[0].units.find(u => /食堂\(安装工程\)/.test(u.name))
ok('食堂安装单位「措施项目」直接包含脚手架搭拆',
  !!install && install.sections.some(s => s.isMeasure && s.items.length === 1 && s.items[0].code === '031301017001'))
// 空调单位：不再出现数字命名分部（33/29/44/28）
ok('无数字命名分部（序号误当分部码的 33/29/44/28）', !allSections.some(s => /^\d{1,3}$/.test(s.sec)))

// 2) 措施子分部识别 + 6 位码
for (const name of ['混凝土模板及支架(撑)', '脚手架工程', '垂直运输', '大型机械设备进出场及安拆']) {
  ok(`措施子分部「${name}」已识别`, secNames.has(name))
}
ok('混凝土模板及支架(撑) 带 6 位码 011702', allSections.some(s => s.sec === '混凝土模板及支架(撑)' && s.code === '011702'))
ok('脚手架工程 带 6 位码 011701', allSections.some(s => s.sec === '脚手架工程' && s.code === '011701'))
ok('垂直运输 带 6 位码 011703', allSections.some(s => s.sec === '垂直运输' && s.code === '011703'))
ok('大型机械设备进出场及安拆 带 6 位码 011705', allSections.some(s => s.sec === '大型机械设备进出场及安拆' && s.code === '011705'))
ok('所有子分部都在措施项目父分部之后（父子连续）', (() => {
  for (const u of parsed.singleProjects[0].units) {
    for (let i = 0; i < u.sections.length; i++) {
      if (u.sections[i].subOfMeasure) {
        const prev = u.sections[i - 1]
        if (!prev || !(prev.isMeasure || prev.subOfMeasure)) return false
      }
    }
  }
  return true
})())

// 3) 编码标注不串进清单项名称
const codeNoteName = allItems.filter(i => /编码[:：]|\(011\d{3}\)|\d{3}\)$/.test(i.name))
eq('名称含编码标注项 0', codeNoteName.length, 0)
const baseLiang = allItems.filter(i => i.code === '011702005002')
ok('011702005002 首项名称为「基础梁」而非「(编码：011702)基础梁」', baseLiang.length > 0 && baseLiang.every(i => i.name === '基础梁'))

// 4) 表号标签不混入名称
const tableTag = allItems.filter(i => /表\s*S\.?\s*\d|表[A-Za-z]\.?\d/.test(i.name))
eq('名称含「表S.x」表号项 0', tableTag.length, 0)
const canteenStairs = allItems.filter(i => i.code === '011702024002' && /食堂（建筑/.test(i.unit))
ok('食堂措施末项「楼梯」名称完整且无表号（原「楼梯表S.1」）', canteenStairs.length > 0 && canteenStairs.every(i => i.name === '楼梯'))
const canteenBasket = allItems.filter(i => i.code === '011701008001' && /食堂（建筑/.test(i.unit))
ok('食堂措施末项「外装饰吊篮」名称完整且无表号（原「外装饰吊篮表S.3」）', canteenBasket.length > 0 && canteenBasket.every(i => i.name === '外装饰吊篮'))
const rain = allItems.filter(i => i.code === '011702023001')
ok('「雨篷、悬挑板、阳台板」名称无表号', rain.length > 0 && rain.every(i => i.name === '雨篷、悬挑板、阳台板'))

// 5) 分部名无粘连
const glued = allSections.filter(s => /单价措施项目费(混凝土模板|脚手架|垂直运输|大型机械)|心单价|费表S/.test(s.sec))
eq('分部名粘连 0', glued.length, 0)

// 6) 最终落库结构（buildProject）：措施父子分部通过 parentId 关联，子分部保留 subOfMeasure 标记
const built = imp.buildProject(parsed, { projectName: '返乡创业园' })
let builtParents = 0, builtChildren = 0, badParent = 0, builtTop = 0
for (const sp of built.singles) for (const u of sp.units) {
  const ids = new Set(u.sections.map(s => s.id))
  for (const s of u.sections) {
    if (s.isMeasure) builtParents++
    if (!s.parentId) builtTop++
    if (s.subOfMeasure) {
      builtChildren++
      if (!s.parentId || !ids.has(s.parentId)) badParent++
    }
  }
}
eq('落库后措施项目父分部 20', builtParents, 20)
ok('落库后措施子分部 22 且都通过 parentId 挂在父分部下', builtChildren === 22 && badParent === 0)
eq('落库后顶级分部 208', builtTop, 208)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
