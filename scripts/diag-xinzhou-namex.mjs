import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf'
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
const rows=[]
for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
const m=tbl.buildTableModel(rows)
function clusterXWithCount(xs,tol){const s=[...xs].sort((a,b)=>a-b);const g=[];let c=[s[0]];for(let i=1;i<s.length;i++){if(s[i]-c[c.length-1]<=tol)c.push(s[i]);else{g.push(c);c=[s[i]]}}g.push(c);return g.map(a=>({x:a[Math.floor(a.length/2)],count:a.length}))}
const HEADER_WORDS=['序号','项目编码','清单编号','定额编号','项目名称','项目特征','特征描述','规格型号','计量单位','工程量','综合单价','综合合价','单价','合价','金额','计算基础','费率','备注','第3期']
const isHeaderText=s=>HEADER_WORDS.some(w=>s.includes(w))
const hasCn=s=>/[\u4e00-\u9fa5]/.test(s)
const nameCands=[]
for(const i of m.dataRows)for(const c of (rows[i].cells||[])){const s=tbl.clean(c.s);if(hasCn(s)&&!tbl.isUnitCell(s)&&!isHeaderText(s)&&c.x>m.codeX+8&&c.x<m.unitX-8)nameCands.push(c.x)}
console.log('codeX',m.codeX,'unitX',m.unitX,'nameX(旧)',m.nameX)
console.log('密度簇Top8',clusterXWithCount(nameCands,26).sort((a,b)=>b.count-a.count).slice(0,8))
