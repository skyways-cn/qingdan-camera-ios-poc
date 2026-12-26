/** 列结构诊断：表头行 cell 结构 + 全局 x 分布，用于设计 L2 列模型 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const CASES = [
  { name: '江永', path: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF' },
  { name: '铅山', path: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF' },
  { name: '信州', path: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf' }
]
const HEADWORDS = ['项目编码', '项目名称', '项目特征', '计量单位', '工程量', '综合单价', '综合合价', '序号', '合价', '单价']

async function extractRows(path) {
  const data = new Uint8Array(readFileSync(path))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const allRows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent()
    allRows.push(...imp.pdfItemsToRows(content.items))
  }
  return allRows
}

for (const c of CASES) {
  console.log('\n' + '='.repeat(72))
  console.log('样本：' + c.name)
  const allRows = await extractRows(c.path)
  // 表头候选行
  let shown = 0
  console.log('--- 表头候选行（含≥3个表头词） ---')
  for (let i = 0; i < allRows.length && shown < 6; i++) {
    const hits = allRows[i].cells.filter(x => HEADWORDS.some(w => String(x.s).includes(w)))
    if (hits.length < 3) continue
    shown++
    console.log(`  [行${i}] ${allRows[i].cells.map(x => `${x.x.toFixed(0)}:${x.s}`).join(' | ').slice(0, 260)}`)
  }
  // x 分布（取整到 10pt 桶），只统计出现≥20次的
  const buckets = new Map()
  for (const row of allRows) for (const cell of row.cells) {
    const k = Math.round(cell.x / 10) * 10
    buckets.set(k, (buckets.get(k) || 0) + 1)
  }
  const top = [...buckets.entries()].filter(([, n]) => n >= 20).sort((a, b) => a[0] - b[0])
  console.log('--- 高频 x 桶（≥20次） ---')
  console.log('  ' + top.map(([x, n]) => `${x}:${n}`).join('  '))
}
