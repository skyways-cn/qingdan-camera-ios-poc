import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const dir='E:/APP/工程管理相机/批量测试用PDF'
for(const f of ['上饶某单位健身房改造.PDF','中华人民共和国九江出入境边防检查站综合训练馆篮球场木地板铺设改造项目.PDF']){
  const data=new Uint8Array(readFileSync(`${dir}/${f}`))
  const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
  const rows=[]
  for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
  for(let i=0;i<rows.length;i++){
    const v=imp.parseNameLineAt(rows,i)
    if(v){console.log(f.slice(0,14),'首次命中 P'+rows[i].page+' #'+i,'=>',v);console.log('  本行:',(rows[i].cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | '));for(let j=i+1;j<=Math.min(rows.length-1,i+4);j++)console.log('  +'+(j-i)+':',(rows[j].cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | '));break}
  }
}
