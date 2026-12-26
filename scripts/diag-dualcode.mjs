import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const m=tbl.buildTableModel(rows)
const CODE=/^\d{9}$|^\d{12}$|^\d{2}[A-Za-z]{1,2}\d{2,4}$|^[A-Za-z]{2,6}\d{1,5}$/
// 统计严格编码cell x聚类
const xs=[]
for(let i=0;i<rows.length;i++)for(const c of (rows[i].cells||[]))if(CODE.test(tbl.clean(c.s)))xs.push({x:c.x,s:tbl.clean(c.s),i})
const byX={}
for(const o of xs){const k=Math.round(o.x/10)*10;(byX[k]=byX[k]||[]).push(o.s)}
console.log('编码cell x分布:',Object.entries(byX).sort((a,b)=>b[1].length-a[1].length).map(([k,v])=>`${k}:${v.length}(${v.slice(0,4).join(',')})`).join(' | '))
// 看第二编码列上的样本行
let shown=0
for(const o of xs){if(Math.abs(o.x-211)<30&&shown<6){console.log(`P${rows[o.i].page} #${o.i} 第二列编码:${o.s}:`,(rows[o.i].cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | '));shown++}}
