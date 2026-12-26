import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const dir = process.argv[2]
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
function clusterXWithCount(xs, tol) {
  if(!xs.length) return []
  const sorted = [...xs].sort((a,b)=>a-b); const groups=[]; let cur=[sorted[0]]
  for(let i=1;i<sorted.length;i++){ if(sorted[i]-cur[cur.length-1]<=tol)cur.push(sorted[i]); else {groups.push(cur);cur=[sorted[i]]} }
  groups.push(cur); return groups.map(g=>({x:g[Math.floor(g.length/2)],count:g.length}))
}
const HEADER_WORDS = ['序号','项目编码','清单编号','定额编号','项目名称','项目特征','特征描述','规格型号','计量单位','工程量','综合单价','综合合价','单价','合价','金额','计算基础','费率','备注','第3期']
const isHeaderText = s => HEADER_WORDS.some(w => s.includes(w))
const hasCn = s => /[\u4e00-\u9fa5]/.test(s)
for (const f of files) {
  try {
    const data = new Uint8Array(readFileSync(`${dir}/${f}`))
    const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
    const rows = []
    for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
    const m = tbl.buildTableModel(rows)
    if(!m){console.log(f.slice(0,40),'NO MODEL');continue}
    const nameCands=[]
    for(const i of m.dataRows) for(const c of (rows[i].cells||[])){
      const s=tbl.clean(c.s)
      if(hasCn(s)&&!tbl.isUnitCell(s)&&!isHeaderText(s)&&c.x>m.codeX+8&&c.x<m.unitX-8) nameCands.push(c.x)
    }
    const cl = clusterXWithCount(nameCands,26).sort((a,b)=>b.count-a.count)
    console.log(`${f.slice(0,40).padEnd(42)} 当前nameX=${m.nameX.toFixed(1)} 密度Top3=${cl.slice(0,3).map(c=>c.x.toFixed(1)+'('+c.count+')').join(',')}`)
  } catch(e){ console.log(f.slice(0,40),'ERR',e.message) }
}
