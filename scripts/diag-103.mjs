import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT=process.cwd()
const imp=await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt=await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR='E:/APP/工程管理相机/批量测试用PDF'
const f=readdirSync(DIR).find(x=>x.includes('返乡创业园'))
const data=new Uint8Array(readFileSync(`${DIR}/${f}`))
const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const model=pt.buildTableModel(rows)
console.log('SEQ_INCOMPLETE_RE test 板支撑高度超过3.6m，:', /(每增加|每超过|每增|每超|超过[\d.]+\s*m[，,]?)$/.test('板支撑高度超过3.6m，'))
console.log('seqIndex 877->', model.seqIndex?.rowSeq.get(877), '880->', model.seqIndex?.rowSeq.get(880))
console.log('dataIdx 相邻:', model.seqIndex?.dataIdx.filter(d=>d>=873&&d<=880))
for(let j=877;j<=880;j++) console.log(`  ${j}: ${rows[j].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
