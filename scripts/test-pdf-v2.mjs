/** L4 验收：V2 vs 旧版，4 份真实样本层级质量对比 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)

const CASES = [
  { name: '江永学校', path: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF', base: '1单位/64分部/511项' },
  { name: '铅山工业园', path: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF', base: '6单位' },
  { name: '信州安置', path: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf', base: '12单项' },
  { name: '电梯报价', path: 'E:/APP/工程管理相机/参考文件/铅山城南新苑电梯层门漏水解决方案与报价.PDF', base: '-' }
]

async function extractRows(path) {
  const data = new Uint8Array(readFileSync(path))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
  const allRows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const c = await (await pdf.getPage(i)).getTextContent()
    allRows.push(...imp.pdfItemsToRows(c.items))
  }
  return allRows
}

function stats(parsed) {
  let units = 0, secs = 0, items = 0, blankName = 0, lowConf = 0, feeItems = 0
  const secNames = new Set()
  for (const sp of (parsed.singleProjects || [])) for (const u of (sp.units || [])) {
    units++
    for (const s of (u.sections || [])) {
      secs++
      if (s.name) secNames.add(s.name)
      for (const it of (s.items || [])) {
        items++
        if (!it.name || it.name === '未命名清单项') blankName++
        if (it.confidence === 'low') lowConf++
        if (s.name === '费用项目') feeItems++
      }
    }
  }
  return { singles: (parsed.singleProjects || []).length, units, secs, items, blankName, lowConf, feeItems, distinctSec: secNames.size }
}

for (const c of CASES) {
  console.log('\n' + '='.repeat(74))
  console.log(`样本：${c.name}  基准：${c.base}`)
  const allRows = await extractRows(c.path)
  for (const [label, fn] of [['旧版', imp.parsePdfSemantic], ['V2  ', imp.parsePdfSemanticV2]]) {
    try {
      const parsed = fn(allRows, c.path)
      const s = stats(parsed)
      console.log(`  ${label}: 单项${s.singles} 单位${s.units} 分部${s.secs} 项${s.items} | 无名项${s.blankName} 低置信${s.lowConf} 费用项${s.feeItems} 不同分部名${s.distinctSec}`)
      if (label.trim() === 'V2' && c.name === '信州安置') {
        const sp = parsed.singleProjects[0]
        for (const u of (sp?.units || []).slice(0, 1)) {
          console.log(`    [${u.name}] 分部: ` + (u.sections || []).map(x => `${x.name}(${x.items.length})`).join('、'))
        }
      }
    } catch (e) {
      console.log(`  ${label}: 失败 ${e && e.stack || e}`)
    }
  }
}
