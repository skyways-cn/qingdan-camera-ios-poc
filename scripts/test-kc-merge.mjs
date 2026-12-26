import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Node ESM 不解析无扩展名 import；生成临时副本把 './db' 指向真实文件
const ROOT = process.cwd()
const src = readFileSync(`${ROOT}/src/utils/kcMerge.js`, 'utf8')
  .replace("from './db'", "from '../src/utils/db.js'")
writeFileSync(`${ROOT}/scripts/_kcMerge_tmp.mjs`, src)
const { mergeKcProjects } = await import(pathToFileURL(`${ROOT}/scripts/_kcMerge_tmp.mjs`).href)

let pass = 0, fail = 0
function eq(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}\n      实际：${JSON.stringify(actual)}\n      期望：${JSON.stringify(expected)}`) }
}
function ok(label, cond) { eq(label, !!cond, true) }

// 构造两个同项目 .KC：A 导出单项1（含措施父子分部、照片、图纸）；
// B 导出单项1的重叠部分（同码清单项更丰富描述）+ 新增单项2（含照片、图纸索引）
const kcA = {
  format: 'GCXC_KC', version: 1,
  scope: { type: 'single', projectName: '返乡创业园', singleName: '1#楼' },
  project: {
    id: 'P1', name: '返乡创业园', createdAt: 1000,
    singles: [{
      id: 'S1', name: '1#楼', code: '',
      units: [{
        id: 'U1', name: '建筑工程', code: '',
        sections: [
          { id: 'C1', name: '土石方工程', code: '0101', items: [
            { id: 'I1', code: '010101001001', name: '平整场地', unit: 'm2', quantity: 100, unitPrice: 5, description: ' descA' },
            { id: 'I2', code: '010101002001', name: '挖一般土方', unit: 'm3', quantity: 200 }
          ]},
          { id: 'CM', name: '措施项目', code: '', isMeasure: true, items: [] },
          { id: 'CS1', name: '脚手架工程', code: '011701', subOfMeasure: true, parentId: 'CM', items: [
            { id: 'I3', code: '011701002001', name: '砌筑高度在3.6m以外的砖块内墙脚手架', unit: 'm2' }
          ]}
        ]
      }]
    }]
  },
  photos: [
    { id: 'PH1', projectId: 'P1', singleId: 'S1', divisionId: 'U1', sectionId: 'C1', itemId: 'I1', dataUrl: 'data:image/jpeg;base64,AAAA', createdAt: 10 },
    // 悬空照片（itemId 不在导出范围）
    { id: 'PHX', projectId: 'P1', itemId: 'I_NOT_EXIST', dataUrl: 'data:image/jpeg;base64,XXXX' }
  ],
  drawings: [
    { id: 'D1', projectId: 'P1', singleId: 'S1', unitId: '', singleIds: ['S1'], unitIds: [], name: '建施-01', data: 'BASE64_DWG_1', size: 100 }
  ]
}

const kcB = {
  format: 'GCXC_KC', version: 1,
  scope: { type: 'single', projectName: '返乡创业园', singleName: '1#楼+2#楼' },
  project: {
    id: 'P1', name: '返乡创业园', createdAt: 2000,
    singles: [
      {
        id: 'S1', name: '1#楼', code: '',
        units: [{
          id: 'U1', name: '建筑工程', code: '',
          sections: [
            { id: 'C1', name: '土石方工程', code: '0101', items: [
              // 与 kcA 同分部同码清单项，应去重并保留更丰富描述
              { id: 'I4', code: '010101001001', name: '平整场地', unit: 'm2', quantity: 100, unitPrice: 5, description: ' 更长的项目特征描述' },
              { id: 'I5', code: '010101003001', name: '挖沟槽土方', unit: 'm3', quantity: 300 }
            ]}
          ]
        }]
      },
      {
        id: 'S2', name: '2#楼', code: '',
        units: [{
          id: 'U2', name: '建筑工程', code: '',
          sections: [
            { id: 'C2', name: '土石方工程', code: '0101', items: [
              // 不同单项下同码属于不同清单项，不去重
              { id: 'I6', code: '010101001001', name: '平整场地', unit: 'm2', quantity: 80 }
            ]}
          ]
        }]
      }
    ]
  },
  photos: [
    { id: 'PH2', projectId: 'P1', singleId: 'S1', divisionId: 'U1', sectionId: 'C1', itemId: 'I4', dataUrl: 'data:image/jpeg;base64,BBBB', createdAt: 20 },
    // 与 PH2 内容完全相同的重复照片（挂在同一清单项语义 key 上）
    { id: 'PH2D', projectId: 'P1', singleId: 'S1', divisionId: 'U1', sectionId: 'C1', itemId: 'I4', dataUrl: 'data:image/jpeg;base64,BBBB', createdAt: 21 }
  ],
  drawings: [
    // 与 kcA 内容相同的图纸，但可见索引多引用了 S2
    { id: 'D2', projectId: 'P1', singleId: 'S1', unitId: '', singleIds: ['S1', 'S2'], unitIds: [], name: '建施-01', data: 'BASE64_DWG_1', size: 100 },
    { id: 'D3', projectId: 'P1', singleId: 'S2', unitId: '', singleIds: ['S2'], unitIds: [], name: '结施-01', data: 'BASE64_DWG_2', size: 200 }
  ]
}

console.log('== 场景1：同项目两份 .KC 合并 ==')
const r = mergeKcProjects([kcA, kcB])
eq('同项目', r.stats.sameProject, true)
eq('单项 2', r.stats.singleCount, 2)
eq('单位 2', r.stats.unitCount, 2)
eq('分部 5（1#楼土石方+措施父+措施子，2#楼土石方）', r.stats.sectionCount, 4)
eq('清单项 5（1#楼去重 1 项同码）', r.stats.itemCount, 5)
eq('重复清单项 1', r.stats.duplicateItems, 1)
eq('照片 2（重复内容去重 1，悬空跳过 1）', r.stats.photoCount, 2)
eq('重复照片 1', r.stats.duplicatePhotos, 1)
eq('跳过照片 1', r.stats.skippedPhotos, 1)
eq('图纸 2（相同内容去重 1）', r.stats.drawingCount, 2)
eq('重复图纸 1', r.stats.duplicateDrawings, 1)
eq('createdAt 取最早', r.project.createdAt, 1000)
ok('工程 ID 已重新分配', r.project.id !== 'P1')

// 检查措施父子分部 parentId 重映射
const u1 = r.project.singles.find(s => s.name === '1#楼').units[0]
const measureParent = u1.sections.find(s => s.isMeasure)
const measureChild = u1.sections.find(s => s.subOfMeasure)
ok('措施父分部存在', !!measureParent)
ok('措施子分部 parentId 指向新父分部', measureChild && measureChild.parentId === measureParent.id)
ok('措施子分部 parentId 非旧 ID', measureChild && measureChild.parentId !== 'CM')

// 检查照片引用全部指向合并后新 ID
const allItemIds = new Set()
const allSecIds = new Set()
const allUnitIds = new Set()
const allSingleIds = new Set()
for (const sp of r.project.singles) {
  allSingleIds.add(sp.id)
  for (const u of sp.units) {
    allUnitIds.add(u.id)
    for (const s of u.sections) { allSecIds.add(s.id); for (const it of s.items) allItemIds.add(it.id) }
  }
}
ok('照片1 itemId 有效', allItemIds.has(r.photos[0].itemId))
ok('照片1 singleId 有效', allSingleIds.has(r.photos[0].singleId))
ok('照片1 divisionId 有效', allUnitIds.has(r.photos[0].divisionId))
ok('照片1 sectionId 有效', allSecIds.has(r.photos[0].sectionId))
ok('照片2 itemId 有效', allItemIds.has(r.photos[1].itemId))
ok('照片 projectId 指向新工程', r.photos.every(p => p.projectId === r.project.id))

// 检查图纸跨层级索引合并与新 ID
const d01 = r.drawings.find(d => d.name === '建施-01')
ok('建施-01 合并了 S1/S2 两个单项引用', d01 && d01.singleIds.length === 2 && d01.singleIds.every(id => allSingleIds.has(id)))
ok('图纸 projectId 指向新工程', r.drawings.every(d => d.projectId === r.project.id))
ok('图纸 ID 全部重新分配', r.drawings.every(d => d.id !== 'D1' && d.id !== 'D2' && d.id !== 'D3'))

// 检查更丰富描述被保留
const flatItems = []
for (const sp of r.project.singles) for (const u of sp.units) for (const s of u.sections) flatItems.push(...s.items)
eq('同码清单项保留更丰富描述', flatItems.find(it => it.code === '010101001001' && it.description).description, ' 更长的项目特征描述')

console.log('\n== 场景2：自定义工程名 + 不同项目名告警 ==')
const kcC = JSON.parse(JSON.stringify(kcB))
kcC.project.name = '另一个工程'
const r2 = mergeKcProjects([kcA, kcC], { projectName: '合并后统一工程' })
eq('同项目检测为 false', r2.stats.sameProject, false)
eq('项目名集合', r2.stats.projectNames, ['返乡创业园', '另一个工程'])
eq('使用自定义工程名', r2.project.name, '合并后统一工程')

console.log('\n== 场景3：同一工程整包 + 子范围重复导出（大量重叠）==')
const fullKc = {
  format: 'GCXC_KC', version: 1,
  project: kcA.project,
  photos: kcA.photos,
  drawings: kcA.drawings
}
const r3 = mergeKcProjects([fullKc, kcA])
eq('完全重叠时清单项不翻倍', r3.stats.itemCount, 3)
eq('完全重叠时照片不翻倍', r3.stats.photoCount, 1)
eq('完全重叠时图纸不翻倍', r3.stats.drawingCount, 1)
eq('重复清单项 3', r3.stats.duplicateItems, 3)

console.log('\n== 场景4：参数校验 ==')
let err1 = '', err2 = ''
try { mergeKcProjects([]) } catch (e) { err1 = e.message }
try { mergeKcProjects([kcA]) } catch (e) { err2 = e.message }
ok('空数组报错', /没有可合并/.test(err1))
ok('单文件报错', /至少选择 2 个/.test(err2))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
