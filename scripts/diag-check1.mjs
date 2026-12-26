import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows = []
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const m = tbl.buildTableModel(rows)
console.log('MODEL', JSON.stringify({codeX:m.codeX,codeCols:m.codeCols,nameX:m.nameX,descX:m.descX,unitX:m.unitX,totalX:m.totalX,dataRows:m.dataRows.size}))
const parsed = imp.parsePdfSemanticV2(rows, p.split('/').pop())
let total=0, empty=0, low=0, maxLen=0
const samples=[]
for(const sp of parsed.singleProjects)for(const u of sp.units)for(const s of u.sections)for(const it of s.items){
  total++; if(!it.name)empty++; if(it.confidence==='low')low++; maxLen=Math.max(maxLen,it.name.length)
  if(samples.length<8 && it.name) samples.push(`${it.code}|${it.name}|${it.description.slice(0,30)}`)
}
console.log(`项=${total} 空名=${empty} low=${low} 最长名=${maxLen}`)
console.log('样例:', samples.join('\n  '))
