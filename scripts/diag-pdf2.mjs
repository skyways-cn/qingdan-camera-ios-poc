/** 深挖诊断：编码前6位分布（验证编码聚类的可行性）+ 典型错误行原始文本 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const CASES = [
  { name: '江永学校', path: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF', kws: ['报警柱', '音量调节'] },
  { name: '铅山工业园', path: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF', kws: ['护筒旋挖', '余方弃置', '进出场费'] },
  { name: '信州安置小区', path: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf', kws: ['砖基础', '安全文明环保费'] }
]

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
  // 编码前6位分布（只统计 12 位标准码）
  const seg6 = new Map()
  for (const row of allRows) {
    for (const cell of row.cells) {
      const s = String(cell.s || '').replace(/\s/g, '')
      if (/^\d{12}$/.test(s)) {
        const k = s.slice(0, 6)
        seg6.set(k, (seg6.get(k) || 0) + 1)
      }
    }
  }
  const top = [...seg6.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
  console.log(`12位标准编码的不同前6位(=分部)数量：${seg6.size}`)
  console.log('  前12个：' + top.map(([k, n]) => `${k}(${n})`).join(' '))

  // 关键词附近原始行
  for (const kw of c.kws) {
    console.log(`\n  --- 关键词「${kw}」附近原始行 ---`)
    let hits = 0
    for (let i = 0; i < allRows.length && hits < 3; i++) {
      const line = allRows[i].cells.map(x => x.s).join('').replace(/\s/g, '')
      if (!line.includes(kw)) continue
      hits++
      console.log(`    [行${i}] y=${allRows[i].y.toFixed(1)}`)
      // 打印该行及前后各1行的 cell(x:文本)
      for (let j = Math.max(0, i - 1); j <= Math.min(allRows.length - 1, i + 1); j++) {
        const cells = allRows[j].cells.map(x => `${x.x.toFixed(0)}:${x.s}`).join(' | ')
        console.log(`       ${j === i ? '>' : ' '} [${j}] ${cells.slice(0, 220)}`)
      }
    }
    if (!hits) console.log('    (未命中)')
  }
}
