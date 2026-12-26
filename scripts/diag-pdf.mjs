/**
 * PDF 识别诊断：用真实样本跑现有 parsePdfSemantic，输出层级统计与抽样，
 * 对比经验文档基准，定位分部分项/清单项识别问题。
 * 运行：node scripts/diag-pdf.mjs
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'

const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const SAMPLES = [
  { name: '江永学校', path: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF', base: '1单位/64分部/511项' },
  { name: '铅山工业园', path: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF', base: '6单位' },
  { name: '信州安置小区', path: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf', base: '12单项' },
  { name: '铅山电梯漏水报价', path: 'E:/APP/工程管理相机/参考文件/铅山城南新苑电梯层门漏水解决方案与报价.PDF', base: '-' }
]

function brief(s, n = 26) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s }

async function extractRows(path) {
  const data = new Uint8Array(readFileSync(path))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const allRows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent()
    allRows.push(...imp.pdfItemsToRows(content.items))
  }
  return { allRows, numPages: pdf.numPages }
}

for (const s of SAMPLES) {
  console.log('\n' + '='.repeat(70))
  console.log(`样本：${s.name}  基准：${s.base}`)
  try {
    const { allRows, numPages } = await extractRows(s.path)
    const parsed = imp.parsePdfSemantic(allRows, s.path)
    const singles = parsed.singleProjects || []
    let units = 0, secs = 0, items = 0
    for (const sp of singles) for (const u of (sp.units || [])) {
      units++
      const usecs = u.sections || []
      secs += usecs.length
      items += usecs.reduce((n, sec) => n + (sec.items || []).length, 0)
    }
    console.log(`页数 ${numPages} | 文本行 ${allRows.length}`)
    console.log(`识别：单项 ${singles.length} / 单位 ${units} / 分部分项 ${secs} / 清单项 ${items}`)
    console.log(`工程名：${brief(parsed.projectName, 40)}`)
    // 抽样层级
    singles.slice(0, 3).forEach((sp, si) => {
      console.log(`  [单项${si}] ${brief(sp.name, 30)}  单位数=${(sp.units || []).length}`)
      ;(sp.units || []).slice(0, 2).forEach((u, ui) => {
        const usecs = u.sections || []
        const cnt = usecs.reduce((n, sec) => n + (sec.items || []).length, 0)
        console.log(`    [单位${ui}] ${brief(u.name, 30)}  分部=${usecs.length} 项=${cnt}`)
        usecs.slice(0, 3).forEach((sec, ci) => {
          const first = (sec.items || [])[0] || {}
          console.log(`      [分部${ci}] ${brief(sec.name, 24)}  项=${(sec.items || []).length}  首项: ${first.code || '-'} ${brief(first.name, 20)} 单位=${first.unit || '-'} 量=${first.quantity ?? '-'}`)
        })
      })
    })
    // 检查异常：无名称分部、无名称清单项、编码可疑
    let blankSec = 0, blankItem = 0, badCode = 0, totalItem = 0
    for (const sp of singles) for (const u of (sp.units || [])) for (const sec of (u.sections || [])) {
      if (!sec.name) blankSec++
      for (const it of (sec.items || [])) {
        totalItem++
        if (!it.name || it.name === '未命名清单项') blankItem++
        if (!/^\d{9,12}$/.test(String(it.code || ''))) badCode++
      }
    }
    console.log(`  质量：无名分部 ${blankSec} | 无名清单项 ${blankItem}/${totalItem} | 非标准编码 ${badCode}/${totalItem}`)
  } catch (e) {
    console.log('  诊断失败：' + (e && e.stack || e))
  }
}
