/** L4 层级验收：PDF 分部分项/单位工程层级必须与 PDF 一致（真实样本 + 真实解析代码） */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const S = 'E:/APP/工程管理相机/参考文件/'
const CASES = {
  jiangyong: S + '江永学校（智能化安装工程）(2).PDF',
  qianshan: S + '铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF',
  xinzhou: S + '信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf',
  elevator: S + '铅山城南新苑电梯层门漏水解决方案与报价.PDF'
}

async function parse(path) {
  const data = new Uint8Array(readFileSync(path))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent()
    rows.push(...imp.pdfItemsToRows(c.items))
  }
  return imp.parsePdfSemanticV2(rows, path)
}

let pass = 0, fail = 0
function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass++
  else { fail++; console.log(`  ✗ ${label}\n     期望: ${JSON.stringify(expected)}\n     实际: ${JSON.stringify(actual)}`) }
}
function unitSum(u) {
  let s = 0
  for (const sec of u.sections) for (const it of sec.items) s += Number(it.totalPrice) || 0
  return Math.round(s * 100) / 100
}
function allItems(r) {
  let n = 0
  for (const sp of r.singleProjects) for (const u of sp.units) for (const sec of u.sections) n += sec.items.length
  return n
}

// ===== 江永：单位工程 = PDF 标题行（16 个），分部 = PDF 分部标题行（跨行名称/金额夹中间也要拼对）=====
{
  console.log('江永学校：')
  const r = await parse(CASES.jiangyong)
  eq('单项工程数', r.singleProjects.length, 1)
  const sp = r.singleProjects[0]
  const unitNames = sp.units.map(u => u.name)
  eq('单位工程数', unitNames.length, 16)
  eq('单位工程顺序', unitNames, ['视频监控', '校园广播', '智慧教室', '教学录播', '报告厅', '会议室（2个）', '篮球馆', '综合管网', '计算机网络', '智慧图书馆', '计算机教室', '音乐舞蹈VR', '机房工程', '出入口管理', '电子巡更、五方通话', '校园虚拟电视台'])
  const u = (n) => sp.units.find(x => x.name === n)
  eq('视频监控分部', u('视频监控').sections.map(s => s.name), ['管理端设备', '前端设备', '一键报警系统', '传输线缆'])
  eq('校园广播分部（含跨行名称「广播中心机房主控设备」）', u('校园广播').sections.map(s => s.name), ['广播中心机房主控设备', '校园广播站', '前端设备', '辅助材料'])
  eq('智慧教室分部（无子分部→以单位名兜底）', u('智慧教室').sections.map(s => s.name), ['智慧教室'])
  eq('教学录播分部', u('教学录播').sections.map(s => s.name), ['精品录播', '常态化录播'])
  eq('会议室分部', u('会议室（2个）').sections.map(s => s.name), ['全体教师大型会议室', '行政会议室'])
  eq('篮球馆分部（单位内同名分部不误判为单位）', u('篮球馆').sections.map(s => s.name), ['篮球馆', '操场LED'])
  eq('音乐舞蹈VR分部', u('音乐舞蹈VR').sections.map(s => s.name), ['音乐教室', '舞蹈教室', 'VR教室'])
  eq('机房工程分部', u('机房工程').sections.map(s => s.name), ['UPS蓄电系统', '机房与地下室门禁系统'])
  eq('出入口管理分部', u('出入口管理').sections.map(s => s.name), ['安全门禁系统', '大门口升降柱', '电子围栏'])
  eq('校园虚拟电视台分部（含跨三行标题「LED演播室灯光与虚拟蓝箱」）', u('校园虚拟电视台').sections.map(s => s.name), ['虚拟演播', 'LED演播室灯光与虚拟蓝箱'])
  eq('清单项总数', allItems(r), 496)
  // 每个单位工程的清单项合价之和 == PDF 单位工程标题行金额
  const expectSum = {
    '视频监控': 878493.67, '校园广播': 381841.61, '智慧教室': 2425631.32, '教学录播': 1573239.78,
    '报告厅': 307618.36, '会议室（2个）': 282804.85, '篮球馆': 205663.11, '综合管网': 467949.29,
    '计算机网络': 693003.76, '智慧图书馆': 346121.47, '计算机教室': 660757.13, '音乐舞蹈VR': 485694.41,
    '机房工程': 136293.51, '出入口管理': 457007.82, '电子巡更、五方通话': 26740.51, '校园虚拟电视台': 186401.33
  }
  for (const [name, sum] of Object.entries(expectSum)) eq(`单位工程「${name}」合价`, unitSum(u(name)), sum)
}

// ===== 铅山：分部标题行只有 4 位分部码 + 金额（无名称），名称按国标附录还原；0001 这类非国标码保留原码 =====
{
  console.log('铅山工业园：')
  const r = await parse(CASES.qianshan)
  eq('单项工程数', r.singleProjects.length, 1)
  const sp = r.singleProjects[0]
  eq('单位工程顺序', sp.units.map(u => u.name), ['1#装配车间结构建筑工程', '地基处理工程（一期）', '园建工程', '1#装配车间安装工程', '智能化工程', '室外安装工程'])
  const u = (n) => sp.units.find(x => x.name === n)
  eq('1#装配车间结构建筑工程分部', u('1#装配车间结构建筑工程').sections.map(s => s.name), ['土石方工程', '桩基工程', '砌筑工程', '混凝土及钢筋混凝土工程', '金属结构工程', '门窗工程', '屋面及防水工程', '楼地面装饰工程', '墙、柱面装饰与隔断、幕墙工程', '天棚工程', '油漆、涂料、裱糊工程', '其他装饰工程', '措施项目'])
  eq('地基处理工程分部（非国标码保留原码）', u('地基处理工程（一期）').sections.map(s => s.name), ['0001', '0002', '0003', '措施项目'])
  eq('清单项总数', allItems(r), 688)
  // 单位工程清单项合价 = 分部分项合计 + 单价措施合计（PDF 汇总表）
  eq('1#装配车间结构建筑工程合价', unitSum(u('1#装配车间结构建筑工程')), 49620925.31)
  eq('地基处理工程（一期）合价', unitSum(u('地基处理工程（一期）')), 6200305.83)
}

// ===== 信州（新点软件，PDF 无分部标题行）：走编码前缀兜底，层级与项数不回归 =====
{
  console.log('信州安置：')
  const r = await parse(CASES.xinzhou)
  eq('清单项总数', allItems(r), 782)
  const unit = r.singleProjects[0].units.find(u => u.name === '1#土建装饰工程')
  eq('1#土建装饰工程分部', unit.sections.map(s => s.name), ['砖砌体', '砌块砌体', '现浇混凝土柱', '现浇混凝土梁', '现浇混凝土墙', '现浇混凝土板', '现浇混凝土楼梯', '场内预制混凝土构件', '混凝土及钢筋混凝土工程', '脚手架工程', '混凝土模板及支架（撑）', '垂直运输', '超高施工增加', '费用项目'])
  // 补充清单项不单独成分部：按 PDF 位置归入相邻普通项所在分部
  const secOf = (u, code) => {
    for (const s of u.sections) if (s.items.some(it => it.code === code)) return s.name
    return ''
  }
  eq('01B001 混凝土高层加价→现浇混凝土板', secOf(unit, '01B001'), '现浇混凝土板')
  eq('01B002 混凝土高层加价→现浇混凝土板', secOf(unit, '01B002'), '现浇混凝土板')
  eq('01B003 砌体加筋→混凝土及钢筋混凝土工程', secOf(unit, '01B003'), '混凝土及钢筋混凝土工程')
  const allUnits = r.singleProjects.flatMap(sp => sp.units)
  const unit2 = allUnits.find(u => u.name === '2#土建装饰工程')
  eq('2# 01B008 砌体加筋→混凝土及钢筋混凝土工程', secOf(unit2, '01B008'), '混凝土及钢筋混凝土工程')
  eq('无「补充项目」独立分部', allUnits.some(u => u.sections.some(s => /补充项目/.test(s.name))), false)
  eq('补充码清单项总数仍为 12', allUnits.reduce((n, u) => n + u.sections.reduce((m, s) => m + s.items.filter(it => /^\d{2}[A-Za-z]/.test(it.code)).length, 0), 0), 12)
}

// ===== 电梯报价（小样本：页眉跨行 + 层级标题块「单项工程/整个项目」）=====
{
  console.log('电梯报价：')
  const r = await parse(CASES.elevator)
  eq('清单项总数', allItems(r), 5)
  eq('项目名', r.projectName, '铅山城南新苑电梯层门漏水解决方案与报价')
  eq('单项工程名', r.singleProjects.map(sp => sp.name), ['铅山城南新苑电梯层门漏水解决方案与报价'])
  eq('单位工程名', r.singleProjects[0].units.map(u => u.name), ['铅山城南新苑电梯层门漏水解决方案与报价'])
  const secs = r.singleProjects[0].units[0].sections
  eq('分部名（PDF 的「整个项目」）', secs.map(s => s.name), ['整个项目'])
  eq('首项编码/名称', secs[0].items[0].code + '|' + secs[0].items[0].name, '03B001|橡胶地面阻水挡')
  eq('全部名称无层级标签混入', secs[0].items.some(it => /单项工程|整个项目|解决方案与报价/.test(it.name)), false)
  eq('末项描述不串页眉表头', secs[0].items[4].description, '1.钢板除锈')
  eq('分部合价', unitSum(r.singleProjects[0].units[0]), 172453.12)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
