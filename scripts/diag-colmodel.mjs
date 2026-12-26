import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)
const p = process.argv[2]
const data = new Uint8Array(readFileSync(p))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i}))) } catch {}
}
const model = tbl.buildTableModel(rows)
console.log('MODEL', JSON.stringify({codeX:model?.codeX,codeCols:model?.codeCols,nameX:model?.nameX,descX:model?.descX,unitX:model?.unitX,totalX:model?.totalX,dataRows:model?.dataRows?.size}))
// 统计所有严格编码 cell 的 x 分布
const CODE = /^\d{9}$|^\d{12}$|^\d{2}[A-Za-z]{1,2}\d{2,4}$|^[A-Za-z]{2,6}\d{1,5}$/
const xCount = new Map()
for (let i=0;i<rows.length;i++) for (const c of (rows[i].cells||[])) if (CODE.test(c.s.trim())) {
  const x = Math.round(c.x/10)*10
  xCount.set(x, (xCount.get(x)||0)+1)
}
console.log('严格编码cell x分布:', [...xCount.entries()].sort((a,b)=>b[1]-a[1]).slice(0,12))
// 找到含"分部分项工程量清单计价表"标题的行（inBill 起点）
const billStarts = []
for (let i=0;i<rows.length;i++){
  const line=(rows[i].cells||[]).map(c=>c.s).join('').replace(/\s/g,'')
  if (/分部分项.*(清单|计价)表|分部分项工程.*计价表/.test(line)) billStarts.push({i,page:rows[i].page,line:line.slice(0,60)})
}
console.log('清单表标题数:', billStarts.length, '前5:', billStarts.slice(0,5))
// 仅在 list 页区间（第一个清单表标题之后）的严格编码 x 分布
if (billStarts.length){
  const start = billStarts[0].i
  const xCount2 = new Map()
  for (let i=start;i<rows.length;i++) for (const c of (rows[i].cells||[])) if (CODE.test(c.s.trim())) {
    const x = Math.round(c.x/10)*10
    xCount2.set(x, (xCount2.get(x)||0)+1)
  }
  console.log('清单表区域后 编码cell x分布:', [...xCount2.entries()].sort((a,b)=>b[1]-a[1]).slice(0,12))
}
