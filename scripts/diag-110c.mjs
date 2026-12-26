import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT=process.cwd()
const src=readFileSync(`${ROOT}/src/utils/pdfTable.js`,'utf8')
  .replace('function parseNameBasic(', 'export function parseNameBasic(')
  .replace('function seqFixName(', 'export function seqFixName(')
  .replace('function inNameCol(', 'export function inNameCol(')
  .replace('function inDescCol(', 'export function inDescCol(')
  .replace('function nameText(', 'export function nameText(')
writeFileSync(`${ROOT}/scripts/_pt_tmp.mjs`, src)
const imp=await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt=await import(pathToFileURL(`${ROOT}/scripts/_pt_tmp.mjs`).href)
const PDF='E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data=new Uint8Array(readFileSync(PDF))
const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){const c=await(await pdf.getPage(i)).getTextContent();for(const r of imp.pdfItemsToRows(c.items))rows.push({...r,page:i})}
const model=pt.buildTableModel(rows)
for(const d of [873,877,890,893]){
  const basic=pt.parseNameBasic(rows,d,model)
  const fixed=pt.seqFixName(rows,d,model,basic)
  console.log(`d=${d} seq=${model.seqIndex.rowSeq.get(d)} basic=「${basic}」 => fixed=「${fixed}」`)
}
console.log('--- parseRowCells from _pt_tmp ---')
for(const d of [873,877,890,893]) console.log(d, JSON.stringify(pt.parseRowCells(rows,d,model)?.name))
const orig=await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
console.log('--- parseRowCells from orig ---')
for(const d of [873,877,890,893]) console.log(d, JSON.stringify(orig.parseRowCells(rows,d,model)?.name))
