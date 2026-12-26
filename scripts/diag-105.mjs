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
for(let i=0;i<rows.length;i++){
  const full=rows[i].cells.map(c=>c.s).join('')
  if(/011702008001/.test(full) && model.dataRows.has(i)){
    console.log(`\n命中 i=${i} p=${rows[i].page} seq=${model.seqIndex?.rowSeq.get(i)}`)
    for(let k=i-6;k<=i+4;k++) console.log(`  ${k}${model.dataRows.has(k)?'[D]':'   '}: ${rows[k].cells.map(z=>`${z.x.toFixed(1)}:${z.s}`).join(' | ')}`)
    const it=pt.parseRowCells(rows,i,model)
    console.log('  识别 name=', it?.name)
    break
  }
}
