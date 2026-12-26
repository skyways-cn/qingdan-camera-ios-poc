import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const p = 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF'
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows = []
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
// 找 "1.1 | 视频监控" 行上下文
for(let i=0;i<rows.length;i++){
  const l=(rows[i].cells||[]).map(c=>c.s).join('')
  if(/视频监控/.test(l) && (rows[i].cells||[]).some(c=>/^1\.1$/.test(String(c.s).trim()))){
    for(let j=Math.max(0,i-8);j<=Math.min(rows.length-1,i+4);j++){
      const r=rows[j]
      console.log(`P${r.page} #${j} ${(r.cells||[]).map(c=>`${c.s}@${Math.round(c.x)}`).join(' | ')}`)
    }
    break
  }
}
