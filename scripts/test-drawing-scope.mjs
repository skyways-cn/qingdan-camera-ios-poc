/**
 * 图纸跨层级索引 / 引用逻辑测试。
 * 用 esbuild 把真实生产代码（db.js / drawingLink.js / drawingScope.js）打包成 ESM，
 * 通过内存 stub 替掉 idb 与 @capacitor/preferences，断言真实代码行为。
 * 运行：node scripts/test-drawing-scope.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = process.cwd()

// ============ 内存 idb stub ============
const idbStub = `
const S = globalThis.__gcStub
function makeStore(name) {
  if (!S.stores[name]) S.stores[name] = new Map()
  const map = S.stores[name]
  return {
    put: async (v) => { map.set(v.id ?? v.key ?? v.hash, JSON.parse(JSON.stringify(v))); return v.id ?? v.key ?? v.hash },
    get: async (k) => { const v = map.get(k); return v ? JSON.parse(JSON.stringify(v)) : undefined },
    delete: async (k) => { map.delete(k) },
    getAll: async () => Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v))),
    getAllFromIndex: async (_idx, k) => Array.from(map.values()).filter(v => v.projectId === k || v.singleId === k || v.itemId === k || v.createdAt === k).map(v => JSON.parse(JSON.stringify(v))),
    createIndex: () => {},
    count: async () => map.size,
    openCursor: async () => null,
    openKeyCursor: async () => null
  }
}
const db = {
  get: (s,k) => makeStore(s).get(k),
  put: (s,v) => makeStore(s).put(v),
  delete: (s,k) => makeStore(s).delete(k),
  getAll: (s) => makeStore(s).getAll(),
  getAllFromIndex: (s,i,k) => makeStore(s).getAllFromIndex(i,k),
  count: (s) => makeStore(s).count(),
  transaction: (stores) => {
    const tx = {
      objectStore: (name) => makeStore(name),
      done: Promise.resolve()
    }
    return tx
  },
  createObjectStore: (name) => makeStore(name),
  deleteObjectStore: (name) => { S.stores[name] = new Map() },
  objectStoreNames: { contains: (n) => !!S.stores[n] }
}
export async function openDB() { return db }
`

const prefStub = `
const S = globalThis.__gcStub
export const Preferences = {
  get: async ({ key }) => ({ value: S.prefs[key] ?? null }),
  set: async ({ key, value }) => { S.prefs[key] = value }
}
`

globalThis.__gcStub = { stores: {}, prefs: {} }

const stubDir = mkdtempSync(join(tmpdir(), 'gcxc-scope-'))
writeFileSync(join(stubDir, 'idb.js'), idbStub)
writeFileSync(join(stubDir, 'prefs.js'), prefStub)
const ROOT_FWD = ROOT.replace(/\\/g, '/')
writeFileSync(join(stubDir, 'entry.js'), `
export * from '${ROOT_FWD}/src/utils/drawingScope.js'
export * from '${ROOT_FWD}/src/utils/db.js'
`)

const result = await build({
  entryPoints: [join(stubDir, 'entry.js')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  alias: {
    idb: join(stubDir, 'idb.js'),
    '@capacitor/preferences': join(stubDir, 'prefs.js'),
    '@': join(ROOT, 'src')
  },
  logLevel: 'silent'
})
const outFile = join(stubDir, 'bundle.mjs')
writeFileSync(outFile, result.outputFiles[0].text)
const m = await import('file://' + outFile.replace(/\\/g, '/'))

// ============ 测试数据 ============
const P = 'p1', S1 = 's1', S2 = 's2', U1 = 'u1', U2 = 'u2'
const project = {
  id: P, name: '测试工程', singles: [
    { id: S1, name: '单项1', units: [
      { id: U1, name: '单位1', sections: [{ id: 'sec1', items: [{ id: 'it1' }, { id: 'it2' }] }] },
      { id: U2, name: '单位2', sections: [{ id: 'sec2', items: [{ id: 'it3' }] }] }
    ] },
    { id: S2, name: '单项2', units: [] }
  ]
}
globalThis.__gcStub.stores.projects = new Map([[P, project]])

let pass = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg) }
  else { throw new Error('断言失败：' + msg) }
}
function ids(list) { return list.map(d => d.id).sort().join(',') }

// ============ 测试 1：低层级导入 → 所有高层级索引同步 ============
console.log('\n[1] 单位工程导入图纸 → 单项/工程索引同步')
const unitMeta = await m.saveDrawing({
  id: 'd_unit', projectId: P, singleId: S1, unitId: U1, name: '单位图纸.dwg'
}, new ArrayBuffer(8))
ok(ids(await m.getUnitDrawings(U1)) === 'd_unit', '单位工程列表含该图纸')
ok(ids(await m.getSingleDrawings(S1)) === 'd_unit', '单项工程列表同步含该图纸')
ok(ids(await m.getDrawingsByProjectAll(P)) === 'd_unit', '工程列表同步含该图纸')
ok(unitMeta.singleIds.includes(S1) && unitMeta.unitIds.includes(U1), 'meta 索引数组写入正确')

// ============ 测试 2：单项工程导入 → 工程索引同步，单位工程不可见 ============
console.log('\n[2] 单项工程导入图纸 → 工程同步、单位不可见')
await m.saveDrawing({ id: 'd_single', projectId: P, singleId: S1, unitId: '', name: '单项图纸.dwg' }, new ArrayBuffer(8))
ok(ids(await m.getSingleDrawings(S1)).includes('d_single'), '单项工程列表含该图纸')
ok(ids(await m.getDrawingsByProjectAll(P)).includes('d_single'), '工程列表含该图纸')
ok(!ids(await m.getUnitDrawings(U1)).includes('d_single'), '单位工程列表默认不含单项图纸')

// ============ 测试 3：工程级导入 → 单项/单位不可见 ============
console.log('\n[3] 工程级导入图纸 → 仅工程可见')
await m.saveDrawing({ id: 'd_proj', projectId: P, name: '工程图纸.dwg' }, new ArrayBuffer(8))
ok(ids(await m.getProjectDrawings(P)) === 'd_proj', '工程级列表含该图纸')
ok(!ids(await m.getSingleDrawings(S1)).includes('d_proj'), '单项工程列表不含工程级图纸')
ok(!ids(await m.getUnitDrawings(U1)).includes('d_proj'), '单位工程列表不含工程级图纸')

// ============ 测试 4：单位工程引用单项图纸 ============
console.log('\n[4] 单位工程引用单项图纸')
let cands = await m.getReferenceCandidates({ projectId: P, singleId: S1, unitId: U2 })
let singleGroup = cands.find(g => g.key === 'single')
ok(singleGroup.list.some(d => d.id === 'd_single'), '候选含本单项工程图纸')
ok(singleGroup.list.some(d => d.id === 'd_unit'), '候选含本单项下其它单位工程导入的图纸')
ok(!singleGroup.list.some(d => d.id === 'd_proj'), '单项图纸候选不含工程级图纸')
cands = await m.getReferenceCandidates({ projectId: P, singleId: S1, unitId: U1 })
ok(!cands.find(g => g.key === 'single').list.some(d => d.id === 'd_unit'), '候选排除已在本单位可见的图纸')
let ref = await m.referenceDrawingToScope('d_single', { projectId: P, singleId: S1, unitId: U2 })
ok(ref.ok && ref.linked === 1, `引用成功并自动关联 ${ref.linked} 个清单项`)
ok(ids(await m.getUnitDrawings(U2)).includes('d_single'), '单位工程列表含被引用的单项图纸')
let refItem = globalThis.__gcStub.stores.projects.get(P).singles[0].units[1].sections[0].items[0]
ok(refItem.drawingIds && refItem.drawingIds.includes('d_single'), '单位工程清单项自动关联该图纸')

// ============ 测试 5：单位工程引用工程级图纸 ============
console.log('\n[5] 单位工程引用工程级图纸')
cands = await m.getReferenceCandidates({ projectId: P, singleId: S1, unitId: U2 })
let projGroup = cands.find(g => g.key === 'project')
ok(projGroup.list.some(d => d.id === 'd_proj'), '候选含工程级图纸')
ref = await m.referenceDrawingToScope('d_proj', { projectId: P, singleId: S1, unitId: U2 })
ok(ref.ok, '引用工程级图纸成功')
ok(ids(await m.getUnitDrawings(U2)).includes('d_proj'), '单位工程列表含被引用的工程级图纸')
ok(ids(await m.getSingleDrawings(S1)).includes('d_proj'), '父单项工程索引同步更新')
ok(!ids(await m.getUnitDrawings(U1)).includes('d_proj'), '另一个单位工程不受影响')

// ============ 测试 6：单项工程引用工程级图纸 ============
console.log('\n[6] 单项工程引用工程级图纸')
cands = await m.getReferenceCandidates({ projectId: P, singleId: S2, unitId: '' })
ok(cands.length === 1 && cands[0].key === 'project', '单项工程只有工程级候选')
ok(cands[0].list.some(d => d.id === 'd_proj'), '候选含工程级图纸')
ref = await m.referenceDrawingToScope('d_proj', { projectId: P, singleId: S2, unitId: '' })
ok(ref.ok && ref.linked === 0, '单项工程引用成功且不自动关联清单项')
ok(ids(await m.getSingleDrawings(S2)).includes('d_proj'), '单项2列表含被引用的工程级图纸')

// ============ 测试 7：重复引用去重 ============
console.log('\n[7] 重复引用去重')
let meta = await m.getDrawingMeta('d_proj')
let before = meta.unitIds.filter(x => x === U2).length
await m.referenceDrawingToScope('d_proj', { projectId: P, singleId: S1, unitId: U2 })
meta = await m.getDrawingMeta('d_proj')
ok(meta.unitIds.filter(x => x === U2).length === before, '重复引用不产生重复索引')

// ============ 测试 8：取消引用不影响其它层级 ============
console.log('\n[8] 取消单位工程引用')
// 先让 U1 也引用该图纸，验证「仍有其它单位引用时父单项保留」
await m.referenceDrawingToScope('d_proj', { projectId: P, singleId: S1, unitId: U1 })
await m.unreferenceDrawingFromScope('d_proj', { projectId: P, singleId: S1, unitId: U2 }, { siblingUnitIds: [U1, U2] })
ok(!ids(await m.getUnitDrawings(U2)).includes('d_proj'), '单位2列表不再含该图纸')
ok(ids(await m.getSingleDrawings(S1)).includes('d_proj'), '父单项仍含该图纸（单位1仍引用）')
await m.unreferenceDrawingFromScope('d_proj', { projectId: P, singleId: S1, unitId: U1 }, { siblingUnitIds: [U1, U2] })
ok(!ids(await m.getSingleDrawings(S1)).includes('d_proj'), '所有单位取消后父单项同步移除')

// ============ 测试 9：原生拥有的图纸不可被当作引用 ============
console.log('\n[9] 归属判断')
ok(m.isOwnedAtScope(await m.getDrawingMeta('d_unit'), { projectId: P, singleId: S1, unitId: U1 }), '单位工程原生图纸被识别为拥有')
ok(!m.isOwnedAtScope(await m.getDrawingMeta('d_single'), { projectId: P, singleId: S1, unitId: U1 }), '单位工程内单项图纸被识别为引用')
ok(m.isOwnedAtScope(await m.getDrawingMeta('d_proj'), { projectId: P }), '工程内全部图纸视为工程拥有')

console.log(`\n全部通过：${pass} 项断言`)
