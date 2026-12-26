import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const qt = await import(pathToFileURL(`${ROOT}/src/utils/quotaTable.js`).href)
let pass = 0, fail = 0
const ok = (msg, cond) => { if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg) } }
const eq = (msg, a, b) => ok(msg + ` (= ${b})`, a === b)

const rows = JSON.parse(readFileSync(`${ROOT}/scripts/_tx119_rows.json`, 'utf8'))
console.log('定额计价识别｜同心景苑1-19号楼')
const model = qt.buildQuotaModel(rows)
ok('列模型存在', !!model)
eq('定额数据行数 1867', model.dataRows.size, 1867)
ok('定额编号列 @83', Math.abs(model.codeX - 83.45) < 3)
ok('项目名称列 @120', Math.abs(model.nameX - 120.3) < 3)
ok('单价列 @353', Math.abs(model.priceX - 353.1) < 3)
ok('总价列 @429', Math.abs(model.totalX - 429.05) < 3)
ok('工资列 @469', Math.abs(model.wageX - 469.15) < 3)
ok('isQuotaCode 接受 A1-130', qt.isQuotaCode('A1-130'))
ok('isQuotaCode 接受 18×j2', qt.isQuotaCode('18×j2'))
ok('isQuotaCode 接受 A2-55换', qt.isQuotaCode('A2-55换'))
ok('isQuotaCode 拒绝 12位国标码', !qt.isQuotaCode('010401004001'))
ok('isQuotaCode 拒绝 纯中文', !qt.isQuotaCode('其中人工费'))

const parsed = imp.parsePdfSemanticV2(rows, '同心景苑1-19号楼')
const qsp = parsed.singleProjects.find(s => s.name.includes('定额计价'))
ok('定额单项工程存在', !!qsp)
eq('定额单位工程 25', qsp.units.length, 25)
let qItems = [], sections = 0
for (const u of qsp.units) for (const s of u.sections) { sections++; for (const it of s.items) qItems.push({ it, u, s }) }
eq('定额项 1867', qItems.length, 1867)
ok('章节数 > 150', sections > 150)
eq('定额项无项目特征 description', qItems.filter(x => x.it.description).length, 0)
eq('定额项无空名', qItems.filter(x => !x.it.name).length, 0)
// 首项核对
eq('首项定额编号', qItems[0].it.code, 'A1-130')
eq('首项名称', qItems[0].it.name, '场地平整30cm内')
eq('首项单位', qItems[0].it.unit, '1000m')
eq('首项单价', qItems[0].it.unitPrice, 339.16)
eq('首项总价', qItems[0].it.totalPrice, 704.77)
eq('首项工资', qItems[0].it.wage, 48.83)
// 清单侧不重复计数定额编号
const bill = parsed.singleProjects.filter(s => !s.name.includes('定额计价'))
let billA = 0
for (const sp of bill) for (const u of sp.units) for (const s of u.sections) for (const it of s.items) if (/^A\d+-/.test(it.code)) billA++
eq('清单侧 A* 定额编号 0（无重复）', billA, 0)
// 清单项数保持 4399
const billCount = bill.reduce((a, sp) => a + sp.units.reduce((b, u) => b + u.sections.reduce((c, s) => c + s.items.length, 0), 0), 0)
eq('清单项数不变 4399', billCount, 4399)

// 清单计价 PDF 不应触发定额识别
const billPdf = `${ROOT}/scripts/_seq_cache/1_滨江片区城乡一体化整体建设项目一期_中心地下停车场四期_合同价__扣除暂列金_.json`
// 无缓存时用 9、10号楼判断（定额为真实存在）
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
