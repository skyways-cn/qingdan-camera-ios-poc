import { readFileSync } from 'node:fs'
const rows = JSON.parse(readFileSync('scripts/_tx119_rows.json', 'utf8'))

// 定额表(表-01)数据行：序号@~63 + 定额编号@~83（含换/×/字母前缀）
const QUOTA_CODE = /^[A-Za-z]?\d{1,3}([-－—][A-Za-z0-9.]+)?(换|补|×[A-Za-z]\d+|\.\d+)?$|^[A-Za-z]\d+[-－—]?\d*$|^\d+换$/
const isQuotaCode = (s) => {
  s = (s || '').trim()
  if (!/[A-Za-z换×xX\-－—]/.test(s)) return false  // 必须含字母/换/×/连字符，排除纯数字序号与工程量
  if (s.length > 16) return false
  return /^[A-Za-z0-9][A-Za-z0-9.\-－—×xX换]*$/.test(s) && /\d/.test(s)
}
let quotaRows = []
let gbRows = []
for (let i = 0; i < rows.length; i++) {
  const cs = rows[i].cells || []
  const qc = cs.find(c => c.x >= 74 && c.x <= 100 && isQuotaCode(c.s))
  const seq = cs.find(c => c.x >= 55 && c.x <= 72 && /^\d{1,3}$/.test((c.s || '').trim()))
  if (qc && seq) quotaRows.push({ i, page: rows[i].page, seq: +seq.s.trim(), code: qc.s.trim(), line: cs.map(c => c.s + '@' + Math.round(c.x)).join(' | ') })
  const gb = cs.find(c => /^\d{12}$/.test((c.s || '').trim()))
  if (gb) gbRows.push({ i, page: rows[i].page, code: gb.s.trim(), x: Math.round(gb.x) })
}
console.log('定额表行(序号+定额编号):', quotaRows.length)
console.log('清单表行(12位国标码):', gbRows.length)
console.log('定额编号样本:', quotaRows.slice(0, 12).map(r => r.code).join(', '))
console.log('定额表页范围:', quotaRows[0]?.page, '~', quotaRows[quotaRows.length - 1]?.page)
console.log('清单表页范围:', gbRows[0]?.page, '~', gbRows[gbRows.length - 1]?.page)

// 按"工程名称：同心景苑X#"分单位工程，统计每个单位工程的定额项数与序号连续性
const unitRows = []
for (let i = 0; i < rows.length; i++) {
  const c0 = (rows[i].cells || [])[0]
  if (c0 && /^工程名称：/.test(c0.s)) {
    const nm = c0.s.replace(/^工程名称：/, '').trim()
    unitRows.push({ i, page: rows[i].page, nm })
  }
}
console.log('工程名称行总数:', unitRows.length)
// 不同单位工程名（去重保序）
const uniq = [...new Set(unitRows.map(u => u.nm))]
console.log('不同工程名称数:', uniq.length)
console.log('前30个工程名称:', uniq.slice(0, 30).join(' ; '))

// 序号连续性校验：把定额行按出现顺序分组，遇到 seq 回退/重复即新表
let groups = [], cur = []
for (const r of quotaRows) {
  if (cur.length && r.seq <= cur[cur.length - 1].seq) { groups.push(cur); cur = [] }
  cur.push(r)
}
if (cur.length) groups.push(cur)
console.log('定额序号连续段数:', groups.length)
console.log('各段 项数/起止序号:', groups.slice(0, 30).map(g => `${g.length}(${g[0].seq}~${g[g.length-1].seq})`).join(' '))
const gaps = []
for (const g of groups) for (let k = 1; k < g.length; k++) if (g[k].seq !== g[k - 1].seq + 1) gaps.push({ page: g[k].page, from: g[k - 1].seq, to: g[k].seq })
console.log('序号段内跳号数:', gaps.length, gaps.slice(0, 15))
