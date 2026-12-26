import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT=process.cwd()
const imp=await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt=await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const PDF='E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data=new Uint8Array(readFileSync(PDF))
const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){const c=await(await pdf.getPage(i)).getTextContent();for(const r of imp.pdfItemsToRows(c.items))rows.push({...r,page:i})}
const model=pt.buildTableModel(rows)
const seqOf=model.seqIndex.rowSeq
const d=model.seqIndex.dataIdx.find(x=>pt.parseRowCells(rows,x,model)?.code==='010102001003')
console.log('010102001003 at',d)
for(let j=d-10;j<=d+10;j++){
  const mark=model.dataRows.has(j)?`[D seq=${seqOf.get(j)}]`:'    '
  const it=model.dataRows.has(j)?pt.parseRowCells(rows,j,model):null
  console.log(`${j}${mark}: ${rows[j].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
  if(it) console.log(`      => name=${it.name} | desc=${it.description.slice(0,120)}`)
}
