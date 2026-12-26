import { readFileSync } from 'node:fs'
const rows = JSON.parse(readFileSync('scripts/_tx119_rows.json', 'utf8'))

// 定额表表头特征：含"工资"或"定额"+"编号"；工程名称行；章节行
let wageHdr = 0, chapterCnt = 0, engHdr = 0
const chapterSamples = []
const engSamples = []
for (let i = 0; i < rows.length; i++) {
  const cs = rows[i].cells || []
  const s = cs.map(c => c.s).join('|')
  if (/工资@/.test(s) && /编号@/.test(s)) wageHdr++
  // 章节行：名称列 @120 且以 第X章 开头，整行 cell 少
  const ch = cs.find(c => c.x >= 110 && c.x <= 135 && /^第[一二三四五六七八九十\d]+章/.test(c.s.trim()))
  if (ch && cs.length <= 4) { chapterCnt++; if (chapterSamples.length < 12) chapterSamples.push('P' + rows[i].page + ' ' + cs.map(c => c.s + '@' + Math.round(c.x)).join(' | ')) }
  const c0 = cs[0]
  if (c0 && /^工程名称：/.test(c0.s)) { engHdr++; if (engSamples.length < 8) engSamples.push('P' + rows[i].page + ' ' + c0.s) }
}
console.log('工资+编号表头行数', wageHdr)
console.log('章节行数', chapterCnt)
for (const s of chapterSamples) console.log('  ', s)
console.log('工程名称行数', engHdr)
for (const s of engSamples) console.log('  ', s)

// 定额表列锚点统计（在含定额编号的行上）
const colX = { seq: [], code: [], name: [], spec: [], unit: [], qty: [], price: [], wage1: [], total: [], wage2: [] }
const QUOTA = /^[A-Za-z]?\d{1,3}[-－—][A-Za-z0-9.]+|^[A-Za-z]\d+|\d+换|\d+×[A-Za-z]\d+/
let quotaData = 0
for (let i = 0; i < rows.length; i++) {
  const cs = rows[i].cells || []
  const code = cs.find(c => c.x >= 74 && c.x <= 100 && QUOTA.test(c.s.trim()))
  const seq = cs.find(c => c.x >= 55 && c.x <= 72 && /^\d{1,3}$/.test(c.s.trim()))
  if (!code || !seq) continue
  quotaData++
  for (const c of cs) {
    const x = c.x
    if (x >= 58 && x <= 72 && /^\d{1,3}$/.test(c.s.trim())) colX.seq.push(x)
    else if (x >= 74 && x <= 100) colX.code.push(x)
    else if (x >= 110 && x <= 150 && /[\u4e00-\u9fa5A-Za-z]/.test(c.s)) colX.name.push(x)
    else if (x >= 160 && x <= 270 && /[\u4e00-\u9fa5A-Za-z]/.test(c.s)) colX.spec.push(x)
    else if (x >= 275 && x <= 300 && /^[A-Za-z0-9㎡m³m2m3]+$/.test(c.s.trim())) colX.unit.push(x)
    else if (x >= 305 && x <= 335 && /^-?[\d.]+$/.test(c.s.trim())) colX.qty.push(x)
    else if (x >= 345 && x <= 375 && /^-?[\d.]+$/.test(c.s.trim())) colX.price.push(x)
    else if (x >= 390 && x <= 415 && /^-?[\d.]+$/.test(c.s.trim())) colX.wage1.push(x)
    else if (x >= 425 && x <= 450 && /^-?[\d.]+$/.test(c.s.trim())) colX.total.push(x)
    else if (x >= 465 && x <= 485 && /^-?[\d.]+$/.test(c.s.trim())) colX.wage2.push(x)
  }
}
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.floor(s.length / 2)] * 10) / 10 : null }
console.log('定额数据行', quotaData)
for (const [k, v] of Object.entries(colX)) console.log(' ', k, 'count', v.length, 'medianX', med(v))
