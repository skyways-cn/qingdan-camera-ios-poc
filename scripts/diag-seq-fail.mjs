import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const F = (sub) => readdirSync(DIR).find(f => f.includes(sub))
async function load(sub) {
  const f=F(sub); const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows=[]
  for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
  return {rows,model:pt.buildTableModel(rows)}
}
// 失败1："挖基坑土方" 所在数据行附近
const {rows,model} = await load('9、10号楼')
for(let i=0;i<rows.length;i++){
  const full=rows[i].cells.map(c=>c.s).join('')
  if(/挖基坑土方/.test(full) && model.dataRows.has(i)){
    console.log(`挖基坑土方数据行 i=${i} p=${rows[i].page}`)
    for(let k=i-12;k<=i+2;k++) console.log(`  ${k}${model.dataRows.has(k)?'[D]':'   '}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
    break
  }
}
