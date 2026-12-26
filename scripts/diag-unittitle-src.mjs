import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows = []
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
// 找所有汇总表标题行
for(let i=0;i<rows.length;i++){
  const l=(rows[i].cells||[]).map(c=>c.s).join('').replace(/\s/g,'')
  if(/汇总表/.test(l)&&l.length<=30){
    console.log(`汇总表 P${rows[i].page} #${i}: ${l}`)
    // 打印后45行里含"拆除工程/步道一"的
    for(let j=i+1;j<=Math.min(rows.length-1,i+45);j++){
      const ll=(rows[j].cells||[]).map(c=>c.s).join('').replace(/\s/g,'')
      if(/拆除工程|步道一|步道二/.test(ll)) console.log(`   -> 命中 P${rows[j].page} #${j} (偏移${j-i}): ${ll.slice(0,60)}`)
    }
  }
}
