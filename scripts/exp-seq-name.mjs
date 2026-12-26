import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const pt = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)

function lcsSub(a, b) {
  a = (a||'').replace(/\s/g,''); b = (b||'').replace(/\s/g,'')
  if (!a || !b) return 0
  let best = 0
  const dp = new Array(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    let prev = 0
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]
      if (a[i-1] === b[j-1]) { dp[j] = prev + 1; if (dp[j] > best) best = dp[j] }
      else dp[j] = 0
      prev = tmp
    }
  }
  return best
}

export function computeBySeq(allRows, model) {
  // 1) 序号列：编码列左侧密度最高的纯正整数簇
  const seqXs = []
  for (const i of model.dataRows) for (const c of allRows[i].cells) {
    if (/^\d{1,4}$/.test(c.s.trim()) && c.x < model.codeX - 8) seqXs.push(c.x)
  }
  if (seqXs.length < Math.max(6, model.dataRows.size * 0.3)) return null
  const cnt = {}
  for (const x of seqXs) { const k = (Math.round(x*10)/10).toFixed(1); cnt[k]=(cnt[k]||0)+1 }
  const seqX = parseFloat(Object.entries(cnt).sort((a,b)=>b[1]-a[1])[0][0])
  const seqTol = 12
  const dataIdx = [...model.dataRows].sort((a,b)=>a-b)
  const rowSeq = new Map()
  for (const i of dataIdx) {
    const c = allRows[i].cells.find(c=>/^\d{1,4}$/.test(c.s.trim()) && Math.abs(c.x-seqX)<seqTol)
    if (c) rowSeq.set(i, +c.s.trim())
  }
  if (rowSeq.size < Math.max(6, dataIdx.length * 0.3)) return null

  const nameCol = c => Math.abs(c.x - model.nameX) < model.nameTol
  const descCol = c => model.descX != null && Math.abs(c.x - model.descX) < model.descTol
  const noise = /汇总表|计价表|清单|注：|小计|合计|第\s*\d+\s*页|造价软件|本页合计|本页小计/
  const headingAmt = row => {
    const cells=(row&&row.cells)||[]
    if(!cells.length || cells.some(c=>pt.isCodeCell(c.s))) return false
    return cells.some(c=>pt.isNumCell(c.s) && Math.abs(c.x-model.totalX)<=45 && parseFloat(c.s)!=0)
  }
  const stripCodeNote = s => {
    let t = String(s).replace(/\s+/g,'').trim()
    if (/^\(?编码[:：]?\d{0,6}\)?$/.test(t) || /^\d{3,6}\)$/.test(t)) return ''
    return t.replace(/\(?编码[:：]?\d{0,6}\)?$/,'').replace(/\(\d{3,6}\)$/,'')
  }
  const nameText = c => {
    const s = stripCodeNote(c.s)
    if (!s || pt.isUnitCell(s) || pt.isNumCell(s) || /序号|项目编码|清单编号|定额编号|项目名称|项目特征|特征描述|规格型号|计量单位|工程量|综合单价|综合合价|单价|合价|金额|计算基础|费率|备注/.test(s)) return ''
    if (/[\u4e00-\u9fa5]/.test(s)) return s
    if (/^[A-Za-z]{2,}[A-Za-z0-9()\-\/]*$/.test(s)) return s
    return ''
  }
  const descText = c => {
    const s = String(c.s||'').trim()
    if (!s || pt.isNumCell(s) || /序号|项目编码|项目名称|项目特征|计量单位|工程量|综合单价|综合合价|单价|合价|金额/.test(s)) return ''
    if (/^(本页小计|本页合计|小计|合计|第\s*\d+\s*页|共\s*\d+\s*页)$/.test(s)) return ''
    return s
  }

  // 2) 特征列文字行 -> 就近归属序号数据行
  const descRows = [] // {idx, seq, text}
  for (let j = 0; j < allRows.length; j++) {
    if (model.dataRows.has(j)) continue
    const cells = allRows[j].cells || []
    if (!cells.length || headingAmt(allRows[j])) continue
    const line = cells.map(c=>String(c.s||'')).join('').replace(/\s/g,'')
    if (pt.__isHeaderRow ? pt.__isHeaderRow(cells) : (cells.filter(c=>/序号|项目编码|项目名称|项目特征|计量单位|工程量|综合单价|合价/.test(String(c.s))).length>=2) || noise.test(line)) continue
    const t = cells.filter(descCol).map(descText).filter(Boolean).join(' ')
    if (!t) continue
    // 最近的数据行
    let bestD=-1, bestDist=Infinity
    for (const d of dataIdx) { const dist=Math.abs(d-j); if(dist<bestDist){bestDist=dist;bestD=d} }
    if (bestD<0 || !rowSeq.has(bestD)) continue
    descRows.push({ idx:j, seq:rowSeq.get(bestD), dataIdx:bestD, text:t })
  }
  // 特征块文字 by seq (同序号可能多个不连续数据行，用 dataIdx 聚合)
  const descByData = new Map()
  for (const dr of descRows) {
    if(!descByData.has(dr.dataIdx)) descByData.set(dr.dataIdx, [])
    descByData.get(dr.dataIdx).push(dr)
  }
  const descBlockText = d => (descByData.get(d)||[]).map(x=>x.text).join(' ')

  // 3) 名称列文字行（含数据行自身）归属序号
  const nameLines = [] // {idx, isData, seq?, text}
  for (let j = 0; j < allRows.length; j++) {
    const cells = allRows[j].cells || []
    if (!cells.length) continue
    const isData = model.dataRows.has(j)
    if (!isData && headingAmt(allRows[j])) continue
    const line = cells.map(c=>String(c.s||'')).join('').replace(/\s/g,'')
    if (!isData && ((cells.filter(c=>/序号|项目编码|项目名称|项目特征|计量单位|工程量|综合单价|合价/.test(String(c.s))).length>=2) || noise.test(line))) continue
    const t = cells.filter(nameCol).map(nameText).filter(Boolean).join('')
    if (!t) continue
    if (isData) {
      // 数据行自身名称：找它的序号
      let seq = rowSeq.get(j)
      if (seq==null) { // 无序号数据行，就近取
        let bestD=-1,bestDist=Infinity
        for(const d of dataIdx){const dist=Math.abs(d-j);if(dist<bestDist){bestDist=dist;bestD=d}}
        seq = bestD>=0 ? rowSeq.get(bestD) : null
      }
      nameLines.push({idx:j, isData:true, seq, dataIdx:j, text:t})
    } else {
      // 同行有特征列文字 -> 直接跟特征行归属
      const descSame = descRows.find(dr=>dr.idx===j)
      let seq, dataIdx
      if (descSame) { seq=descSame.seq; dataIdx=descSame.dataIdx }
      else {
        const prev = [...descRows].reverse().find(dr=>dr.idx<j)
        const next = descRows.find(dr=>dr.idx>j)
        if (prev && next) {
          if (prev.seq===next.seq) { seq=prev.seq; dataIdx=prev.dataIdx }
          else {
            const sP=lcsSub(t, descBlockText(prev.dataIdx)), sN=lcsSub(t, descBlockText(next.dataIdx))
            if (sN>sP) { seq=next.seq; dataIdx=next.dataIdx } else { seq=prev.seq; dataIdx=prev.dataIdx }
          }
        } else if (prev) { seq=prev.seq; dataIdx=prev.dataIdx }
        else if (next) { seq=next.seq; dataIdx=next.dataIdx }
        else {
          let bestD=-1,bestDist=Infinity
          for(const d of dataIdx){const dist=Math.abs(d-j);if(dist<bestDist){bestDist=dist;bestD=d}}
          seq=bestD>=0?rowSeq.get(bestD):null; dataIdx=bestD
        }
      }
      nameLines.push({idx:j, isData:false, seq, dataIdx, text:t})
    }
  }
  // 按 dataIdx 聚合名称行，按 idx 排序拼接
  const nameByData = new Map()
  for (const nl of nameLines) {
    if (nl.dataIdx==null) continue
    if(!nameByData.has(nl.dataIdx)) nameByData.set(nl.dataIdx, [])
    nameByData.get(nl.dataIdx).push(nl)
  }
  const result = new Map()
  for (const [d, list] of nameByData) {
    list.sort((a,b)=>a.idx-b.idx)
    result.set(d, { name:list.map(x=>x.text).join('').replace(/\s/g,''),
                    description:(descByData.get(d)||[]).map(x=>x.text).join(' ').trim() })
  }
  return { result, seqX, rowSeq }
}

const pdfPath = 'E:/APP/工程管理相机/批量测试用PDF/返乡创业园-新能源核心零部件产业园A区建设项目-结算（按财审价调整汇总2024.7.20）-打印版.pdf'
const data = new Uint8Array(readFileSync(pdfPath))
const pdf = await pdfjsLib.getDocument({ data, useSystemFonts: true }).promise
const rows = []
for (let i = 1; i <= pdf.numPages; i++) {
  const c = await (await pdf.getPage(i)).getTextContent()
  for (const r of imp.pdfItemsToRows(c.items)) rows.push({ ...r, page: i })
}
const model = pt.buildTableModel(rows)
const bySeq = computeBySeq(rows, model)
console.log('seqX', bySeq.seqX, '有序号数据行', bySeq.rowSeq.size, '名称聚合数据行数', bySeq.result.size)
// 对比序号 98/99/102/103 
for (const d of [854,858,873,877,880]) {
  const cur = pt.parseRowCells(rows, d, model)
  const r = bySeq.result.get(d)
  console.log(`\ni=${d} seq=${bySeq.rowSeq.get(d)}`)
  console.log('  旧 name=', cur?.name, '| desc=', (cur?.description||'').slice(0,60))
  console.log('  新 name=', r?.name, '| desc=', (r?.description||'').slice(0,60))
}
