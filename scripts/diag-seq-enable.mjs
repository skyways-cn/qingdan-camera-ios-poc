import { readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const DIR = 'E:/APP/工程管理相机/批量测试用PDF'
const F = (sub) => readdirSync(DIR).find(f => f.includes(sub))
async function load(sub) {
  const f = F(sub); const data = new Uint8Array(readFileSync(`${DIR}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise
  const rows = []
  for (let i=1;i<=pdf.numPages;i++){ try{const c=await(await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{} }
  return { f, rows, model: pt.buildTableModel(rows) }
}
for (const sub of ['返乡创业园','9、10号楼','清标少量','清标错漏项','滨江']) {
  const { f, rows, model } = await load(sub)
  if(!model){ console.log(sub, 'NO MODEL'); continue }
  const dataIdx=[...model.dataRows].sort((a,b)=>a-b)
  const seqXs=[]
  for(const i of dataIdx) for(const c of rows[i].cells||[]) if(/^\d{1,4}$/.test(String(c.s).trim()) && c.x<model.codeX-8) seqXs.push(c.x)
  const bucket={}
  for(const x of seqXs){const k=(Math.round(x*10)/10).toFixed(1);bucket[k]=(bucket[k]||0)+1}
  const seqX=parseFloat(Object.entries(bucket).sort((a,b)=>b[1]-a[1])[0]?.[0]??'0')
  const seqTol=12
  const seqs=[]
  for(const i of dataIdx){const c=(rows[i].cells||[]).find(c=>/^\d{1,4}$/.test(String(c.s).trim())&&Math.abs(c.x-seqX)<seqTol); if(c)seqs.push(+c.s.trim())}
  // 连续递增比例（相邻差==1）
  let inc=0,reset=0,other=0
  for(let k=1;k<seqs.length;k++){const d=seqs[k]-seqs[k-1]; if(d===1)inc++; else if(d<0)reset++; else other++}
  console.log(`${sub.slice(0,14)} | dataRows=${dataIdx.length} seqX=${seqX} 有序号=${seqs.length}(${(seqs.length/dataIdx.length*100).toFixed(0)}%) 连续+1=${inc} 重置=${reset} 跳号=${other} 首seq=${seqs.slice(0,6)}`)
}
