/** L3 编码语义层测试：真实编码分类 + 分部名映射 + 费用识别 */
import { pathToFileURL } from 'node:url'
const ROOT = process.cwd()
const cs = await import(pathToFileURL(`${ROOT}/src/utils/codeSemantics.js`).href)

let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg) } else { fail++; console.log('  ✗ ' + msg) } }

console.log('=== 国标 12 位码 ===')
const cases = [
  ['010401001001', 'standard', '砖砌体', '010401', '砌筑工程'],
  ['010101001001', 'standard', '土方工程', '010101', '土石方工程'],
  ['030507008019', 'standard', '安全防范系统工程', '030507', '建筑智能化工程'],
  ['030411001001', 'standard', '配管', '030411', '电气设备安装工程'],
  ['011702001001', 'standard', '混凝土模板及支架（撑）', '011702', '措施项目'],
  ['040501001001', 'standard', '管道铺设', '040501', '市政管网工程']
]
for (const [code, type, sname, skey, aname] of cases) {
  const r = cs.classifyCode(code)
  ok(r.type === type, `${code} 类型=${r.type}`)
  ok(r.sectionKey === skey, `${code} 分部键=${r.sectionKey}（期望 ${skey}）`)
  ok(r.sectionName === sname, `${code} 分部名=${r.sectionName}（期望 ${sname}）`)
  ok(r.appendixName === aname, `${code} 附录=${r.appendixName}（期望 ${aname}）`)
}

console.log('\n=== 补充码 ===')
for (const code of ['03B001', '03B009', '01B005']) {
  const r = cs.classifyCode(code)
  ok(r.type === 'supplement', `${code} 类型=${r.type}`)
  ok(!!r.sectionKey && r.sectionKey.startsWith('SUP-'), `${code} 分部键=${r.sectionKey}`)
}

console.log('\n=== 费用码 ===')
for (const code of ['CS00001', 'CS00002', 'AQSGF-A', 'AQSGF-E']) {
  const r = cs.classifyCode(code)
  ok(r.type === 'fee', `${code} 类型=${r.type}`)
  ok(r.sectionKey === 'FEE', `${code} 分部键=${r.sectionKey}`)
}

console.log('\n=== 费用名识别 ===')
ok(cs.isFeeItem('CS00001', '安全文明环保费'), 'CS00001 安全文明环保费 → 费用项')
ok(cs.isFeeItem('', '临时设施费'), '临时设施费 → 费用项')
ok(!cs.isFeeItem('011701001001', '综合脚手架'), '综合脚手架（国标措施码）→ 按分部语义聚类，非费用项')
ok(!cs.isFeeItem('010401001001', '砖基础'), '砖基础 → 非费用项')

console.log('\n=== 分部排序 ===')
const keys = ['010401', '030507', 'FEE', 'SUP-03B', '011702']
keys.sort((a, b) => cs.sectionSortKey(a).localeCompare(cs.sectionSortKey(b)))
ok(keys[keys.length - 1] === 'FEE', '费用分部排最后：' + keys.join(' < '))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
