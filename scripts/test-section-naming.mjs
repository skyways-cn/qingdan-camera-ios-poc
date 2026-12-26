/** 单位工程 0/1 个分部分项时的分部分项命名规则回归 */
import { pathToFileURL } from 'node:url'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const it = (name, code) => ({ code, name, description: '', unit: '台', quantity: 1, unitPrice: 10, totalPrice: 10 })
let pass = 0, fail = 0
function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass++
  else { fail++; console.log(`✗ ${label}\n  期望: ${JSON.stringify(expected)}\n  实际: ${JSON.stringify(actual)}`) }
}
const build = (units) => imp.buildProject({
  fileName: 'x.xlsx', source: 'excel', projectName: '测试项目名称',
  singleProjects: [{ name: '单项一', units }]
}, { projectName: '测试项目名称' })

// 1) 无 sections，仅有 items → 包一层分部分项，名称跟随项目名称
let p = build([{ name: '单位A', items: [it('清单1', '030507001001')] }])
eq('无分部分项→分部分项名=项目名', p.singles[0].units[0].sections.map(s => s.name), ['测试项目名称'])

// 2) 只有一个分部分项且无名称 → 跟随项目名称
p = build([{ name: '单位B', sections: [{ name: '', code: '', items: [it('清单1', '030507001001')] }] }])
eq('唯一无名分部→项目名', p.singles[0].units[0].sections.map(s => s.name), ['测试项目名称'])

// 3) 只有一个分部分项且已有名称 → 保持原名
p = build([{ name: '单位C', sections: [{ name: '智能化工程', code: '0305', items: [it('清单1', '030507001001')] }] }])
eq('唯一有名分部→保持原名', p.singles[0].units[0].sections.map(s => s.name), ['智能化工程'])

// 4) 多个分部分项：无名分部不套用项目名（保持空，原逻辑）
p = build([{ name: '单位D', sections: [
  { name: '分部一', code: '', items: [it('清单1', '030507001001')] },
  { name: '', code: '', items: [it('清单2', '030507001002')] }
] }])
eq('多分部时无名分部不改名', p.singles[0].units[0].sections.map(s => s.name), ['分部一', ''])

// 5) 用户确认导入时修改的项目名生效
p = imp.buildProject({
  fileName: 'x.xlsx', source: 'excel', projectName: '解析时的名字',
  singleProjects: [{ name: '单项一', units: [{ name: '单位E', items: [it('清单1', '030507001001')] }] }]
}, { projectName: '最终工程名' })
eq('以最终确认工程名为准', p.singles[0].units[0].sections.map(s => s.name), ['最终工程名'])

console.log(`结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
