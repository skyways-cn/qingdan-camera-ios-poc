import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF'
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows = []
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const m = tbl.buildTableModel(rows)
console.log('MODEL',JSON.stringify({codeX:m.codeX,nameX:m.nameX,descX:m.descX,totalX:m.totalX,unitX:m.unitX}))
// 找含 LED演播 的行上下文
for(let i=0;i<rows.length;i++){
  const line=(rows[i].cells||[]).map(c=>c.s).join('')
  if(/LED演播|虚拟蓝|室灯光/.test(line)){
    console.log(`--- 命中 P${rows[i].page} #${i} ---`)
    for(let j=Math.max(0,i-3);j<=Math.min(rows.length-1,i+5);j++){
      const r=rows[j]
      console.log(`P${r.page} #${j} ${m.dataRows.has(j)?'[D]':'   '} ${(r.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')}`)
    }
    break
  }
}
