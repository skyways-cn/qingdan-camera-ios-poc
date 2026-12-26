import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.6.27）.pdf'
import { readdirSync } from 'node:fs'
const dir='E:/APP/工程管理相机/批量测试用PDF'
const realFile=readdirSync(dir).find(f=>f.includes('返乡创业园'))
console.log('文件:',realFile)
const data = new Uint8Array(readFileSync(`${dir}/${realFile}`))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const m=tbl.buildTableModel(rows)
console.log('MODEL',JSON.stringify({codeX:m.codeX,codeCols:m.codeCols,nameX:m.nameX,descX:m.descX,unitX:m.unitX,dataRows:m.dataRows.size}))
// 找 010515001005 行
for(let i=0;i<rows.length;i++){
  const l=(rows[i].cells||[]).map(c=>c.s).join('')
  if(/010515001005/.test(l)){
    console.log(`--- 命中 P${rows[i].page} #${i} ---`)
    for(let j=Math.max(0,i-4);j<=Math.min(rows.length-1,i+6);j++){
      const r=rows[j]
      console.log(`P${r.page} #${j} ${m.dataRows.has(j)?'[D]':'   '} ${(r.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')}`)
    }
    const parsed=tbl.parseRowCells(rows,i,m)
    console.log('解析结果:',JSON.stringify(parsed))
    break
  }
}
