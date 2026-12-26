import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const dir = process.argv[2]
const outFile = process.argv[3] || `${ROOT}/scripts/batch-result.json`
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
const results = []
const NOISE = /工程名称|标段|清单与计价|分部分项工程量清单|单位工程|单项工程|项目编码|项目名称|项目特征|计量单位|综合单价|综合合价|本页小计|合计|小计|第\s*\d+\s*页|共\s*\d+\s*页|造价软件|注：|表-|投标人|招标人|编制人|审核人|日期/
for (const f of files) {
  const t0 = Date.now()
  const data = new Uint8Array(readFileSync(`${dir}/${f}`))
  let pdf
  try { pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise }
  catch (e) { results.push({ file: f, error: 'PDF打开失败: ' + e.message }); console.log('ERR', f, e.message); continue }
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try {
      const c = await (await pdf.getPage(i)).getTextContent()
      const rs = imp.pdfItemsToRows(c.items)
      for (const r of rs) rows.push({ ...r, page: i })
    } catch (e) { /* 单页失败跳过 */ }
  }
  let parsed
  try { parsed = imp.parsePdfSemanticV2(rows, f) }
  catch (e) { results.push({ file: f, error: '识别异常: ' + e.message }); console.log('ERR', f, e.message); continue }
  let singleCount = 0, unitCount = 0, secCount = 0, itemCount = 0
  let lowCount = 0, mediumCount = 0, highCount = 0, totalPrice = 0
  const lowItems = [], suspicious = [], secNames = [], unitNames = []
  for (const sp of parsed.singleProjects) {
    singleCount++
    for (const u of sp.units) {
      unitCount++; unitNames.push(u.name)
      for (const s of u.sections) {
        secCount++; secNames.push(s.name)
        if (!s.name || NOISE.test(s.name) || s.name.length > 30) suspicious.push({ type: '分部名异常', unit: u.name, value: s.name, items: s.items.length })
        if (/补充项目|费用项目/.test(s.name)) suspicious.push({ type: '兜底分部', unit: u.name, value: s.name, items: s.items.length })
        for (const it of s.items) {
          itemCount++
          totalPrice += it.totalPrice || 0
          if (it.confidence === 'low') { lowCount++; lowItems.push({ code: it.code, name: it.name, desc: (it.description||'').slice(0,40), unit: u.name, sec: s.name, page: it.page }) }
          else if (it.confidence === 'medium') mediumCount++
          else highCount++
          if (it.name && NOISE.test(it.name)) suspicious.push({ type: '名称含噪声', code: it.code, value: it.name.slice(0,60), unit: u.name, sec: s.name })
          if (it.name && it.name.length > 45) suspicious.push({ type: '名称过长', code: it.code, value: it.name.slice(0,80), unit: u.name, sec: s.name })
          if (!it.name || it.name.length < 2) suspicious.push({ type: '名称缺失', code: it.code, value: it.name, unit: u.name, sec: s.name })
          const isQuotaSingle = /定额计价/.test(sp.name)
          const codeOk = it.code && it.code.length <= 14 && (
            /^\d{9}$|^\d{12}$|^\d{2}[A-Za-z]{1,2}\d{2,4}$|^[A-Za-z]{2,6}\d{1,5}$/.test(it.code) ||
            (/[\u4e00-\u9fa5A-Za-z]/.test(it.code) && /\d/.test(it.code) && /^[\u4e00-\u9fa5A-Za-z0-9][\u4e00-\u9fa5A-Za-z0-9.\-]*$/.test(it.code)) ||
            (isQuotaSingle && /^[A-Za-z0-9][A-Za-z0-9.\-－—×xX换]{0,13}$/.test(it.code))
          )
          if (!codeOk) suspicious.push({ type: '编码异常', code: it.code, value: it.name, unit: u.name, sec: s.name })
        }
      }
    }
  }
  const rec = { file: f, pages: pdf.numPages, rows: rows.length, projectName: parsed.projectName,
    singleCount, unitCount, secCount, itemCount, lowCount, mediumCount, highCount,
    totalPrice: Math.round(totalPrice*100)/100, lowItems: lowItems.slice(0,60), suspicious: suspicious.slice(0,80),
    unitNames: [...new Set(unitNames)], secNames: [...new Set(secNames)], costMs: Date.now()-t0 }
  results.push(rec)
  console.log(`${f} | 页${pdf.numPages} 行${rows.length} | 项目=${parsed.projectName} | 单项${singleCount} 单位${unitCount} 分部${secCount} 项${itemCount} | 低${lowCount} 中${mediumCount} 高${highCount} | 疑${suspicious.length} | 合计${rec.totalPrice} | ${rec.costMs}ms`)
  writeFileSync(outFile, JSON.stringify(results, null, 2))
}
console.log('DONE ->', outFile)
