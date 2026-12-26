import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const dir='E:/APP/工程管理相机/批量测试用PDF'
for(const f of readdirSync(dir).filter(x=>/滨江/.test(x)).sort()){
  const data=new Uint8Array(readFileSync(`${dir}/${f}`))
  const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
  const rows=[]
  for(let i=1;i<=Math.min(pdf.numPages,6);i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
  console.log(f.slice(0,6),'| 项目名:',imp.extractProjectName(rows))
}
