import { readFileSync } from 'node:fs'
const rows = JSON.parse(readFileSync('scripts/_tx119_rows.json', 'utf8'))
const tbl = await import('../src/utils/pdfTable.js')
const model = tbl.buildTableModel(rows)
console.log('当前列模型', JSON.stringify({ codeX: model?.codeX, codeCols: model?.codeCols, nameX: model?.nameX, descX: model?.descX, unitX: model?.unitX, qtyX: model?.qtyX, priceX: model?.priceX, totalX: model?.totalX, dataRows: model?.dataRows?.size }))

// 定额编号样式：出现在 x≈80~95 的 cell，形如 A1-130 / A11-41 / B1-2 / 47×j1. / 04换 等
const quotaRe = /^[A-Za-z]?\d{1,3}[-－—][A-Za-z0-9.×xX]+|^[A-Za-z]\d{1,3}[-－—]?\d*|^[A-Za-z]\d+|\d+换|补\d+/
const seqCounter = new Map()
let quotaRows = 0
const codeSamples = []
const chapterLines = []
const unitLines = []
const projectLines = []
for (let i = 0; i < rows.length; i++) {
  const cells = rows[i].cells || []
  const s = cells.map(c => c.s).join('')
  // 章节标题：第X章 / 第X节 / 附录
  if (/第[一二三四五六七八九十百\d]+[章节]/.test(s) && cells.length <= 5) {
    chapterLines.push({ i, page: rows[i].page, line: cells.map(c => c.s + '@' + Math.round(c.x)).join(' | ') })
  }
  // 定额编号 cell
  const qc = cells.find(c => c.x >= 70 && c.x <= 105 && quotaRe.test(c.s.trim()))
  if (qc) {
    quotaRows++
    if (codeSamples.length < 40) codeSamples.push(qc.s + '@' + Math.round(qc.x) + ' P' + rows[i].page)
  }
}
console.log('章节标题行数', chapterLines.length)
for (const c of chapterLines.slice(0, 20)) console.log('  P' + c.page + ' #' + c.i, c.line.slice(0, 160))
console.log('定额编号样式行数', quotaRows)
console.log('编号样本', codeSamples.slice(0, 30).join(' ; '))
