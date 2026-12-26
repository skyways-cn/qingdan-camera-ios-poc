import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
// 扫描所有样本中「名称列连续无金额行 >=4 且末尾带金额」的块
const dir = process.argv[2]
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
for (const f of files) {
  try {
    const data = new Uint8Array(readFileSync(`${dir}/${f}`))
    const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
    const rows = []
    for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
    const m = tbl.buildTableModel(rows)
    if(!m) continue
    // 找连续 name 列文本行（无编码、无 totalX 金额、位于 nameX±30）
    let seq = []
    let hits = 0
    for (let i=0;i<rows.length;i++){
      const cells = rows[i].cells||[]
      if(!cells.length || m.dataRows.has(i)){ seq=[]; continue }
      const full = cells.map(c=>tbl.clean(c.s)).join('').replace(/\s/g,'')
      const nameCells = cells.filter(c=>Math.abs(c.x-m.nameX)<=30 && /[\u4e00-\u9fa5A-Za-z]/.test(tbl.clean(c.s)) && !tbl.isUnitCell(c.s))
      const amt = cells.some(c=>/^-?[\d,]+(\.\d+)?$/.test(tbl.clean(c.s)) && Math.abs(c.x-m.totalX)<=45 && tbl.toNum?.(c.s)!==0)
      if(nameCells.length && cells.every(c=>{
        const s=tbl.clean(c.s)
        if(!s) return true
        if(Math.abs(c.x-m.nameX)<=30 && /[\u4e00-\u9fa5A-Za-z]/.test(s) && !tbl.isUnitCell(s)) return true
        if(/^-?[\d,]+(\.\d+)?$/.test(s) && Math.abs(c.x-m.totalX)<=45) return true
        return false
      })){
        seq.push({i,page:rows[i].page,text:nameCells.map(c=>tbl.clean(c.s)).join(''),amt})
      } else {
        if(seq.length>=4 && seq.some(x=>x.amt)){
          hits++
          if(hits<=2) console.log(`${f.slice(0,36)} | 连续${seq.length}行带金额: ${seq.slice(0,12).map(x=>x.text+(x.amt?'[¥]':'')).join(' / ')}`)
        }
        seq=[]
      }
    }
    if(seq.length>=4 && seq.some(x=>x.amt)){
      hits++
      if(hits<=2) console.log(`${f.slice(0,36)} | 连续${seq.length}行带金额: ${seq.slice(0,12).map(x=>x.text+(x.amt?'[¥]':'')).join(' / ')}`)
    }
    if(hits) console.log(`   >>> ${f.slice(0,36)} 共${hits}处`)
  }catch(e){console.log(f.slice(0,36),'ERR',e.message)}
}
