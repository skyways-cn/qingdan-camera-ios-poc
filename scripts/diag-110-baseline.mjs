import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT=process.cwd()
const imp=await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const PDF='E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data=new Uint8Array(readFileSync(PDF))
const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){const c=await(await pdf.getPage(i)).getTextContent();for(const r of imp.pdfItemsToRows(c.items))rows.push({...r,page:i})}
const parsed=imp.parsePdfSemanticV2(rows,'x.pdf')
const out=[]
for(const sp of parsed.singleProjects) for(const u of sp.units) for(const s of u.sections) for(const it of s.items)
  out.push({u:u.name,s:s.name,code:it.code,name:it.name,desc:it.description,total:it.totalPrice})
const tag=process.argv[2]||'before'
writeFileSync(`${ROOT}/scripts/_baseline_110_${tag}.json`, JSON.stringify(out))
console.log(tag,'items=',out.length)
