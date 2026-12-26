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
console.log('MODEL',JSON.stringify({codeX:m.codeX,codeCols:m.codeCols,nameX:m.nameX,descX:m.descX,dataRows:m.dataRows.size}))
const parsed=imp.parsePdfSemanticV2(rows,p.split('/').pop())
let low=[],total=0
for(const sp of parsed.singleProjects)for(const u of sp.units)for(const s of u.sections)for(const it of s.items){total++;if(it.confidence==='low')low.push(`${it.code}|${it.name}|${s.name}`)}
console.log('项=',total,'low=',low.length)
console.log('低置信:',low.join('\n  '))
