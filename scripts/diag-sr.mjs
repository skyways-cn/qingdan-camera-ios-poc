import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const dir='E:/APP/工程管理相机/批量测试用PDF'
const f=readdirSync(dir).find(x=>x==='上饶某单位健身房改造.PDF')
const data=new Uint8Array(readFileSync(`${dir}/${f}`))
const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
// 找所有含"工程名称"的行及其 parseNameLine vs parseNameLineAt 差异
for(let i=0;i<rows.length;i++){
  const cells=rows[i].cells||[]
  if(cells.some(c=>/工程名称/.test(c.s))){
    const old=imp.parseNameLine(cells, rows[i+1]?.cells||[])
    const nw=imp.parseNameLineAt(rows,i)
    if(old!==nw) console.log(`P${rows[i].page} #${i} 旧「${old}」→新「${nw}」| 原行: ${cells.map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')} | 次行: ${(rows[i+1]?.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')}`)
  }
}
