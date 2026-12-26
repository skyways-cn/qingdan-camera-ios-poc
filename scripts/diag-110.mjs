import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const PDF = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(PDF))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const model = pt.buildTableModel(rows)
const seqOf = model.seqIndex.rowSeq
const dataIdx = model.seqIndex.dataIdx

console.log('=== 搜索 seq=109/110 附近所有数据行 ===')
for (let k = 0; k < dataIdx.length; k++) {
  const d = dataIdx[k]
  const seq = seqOf.get(d)
  if (seq !== 109 && seq !== 110) continue
  const it = pt.parseRowCells(rows, d, model)
  console.log(`\n>>> seq=${seq} i=${d} p=${rows[d].page} code=${it?.code} name=${it?.name}`)
  console.log(`    desc=${it?.description}`)
  for (let j = d - 8; j <= d + 8; j++) {
    if (j < 0 || j >= rows.length) continue
    const mark = model.dataRows.has(j) ? `[D seq=${seqOf.get(j)}]` : '    '
    console.log(`  ${j}${mark} p=${rows[j].page}: ${rows[j].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  }
}

console.log('\n=== 搜索名称含「砌筑高度」或「砖块内墙脚手架」的解析项 ===')
for (const sp of imp.parsePdfSemanticV2(rows, 'x.pdf').singleProjects) {
  for (const u of sp.units) for (const s of u.sections) for (const it of s.items) {
    if (/砌筑高度|砖块内墙脚手架|脚手架/.test(it.name||'') || /砌筑高度在3\.6m以外/.test(it.description||'')) {
      console.log(`  [${u.name} / ${s.name}] ${it.code} | name=${it.name} | desc=${(it.description||'').slice(0,90)}`)
    }
  }
}
