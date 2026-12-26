/**
 * 用「编码前的序号」核验清单项真实数量。
 * 思路：在编码列左侧找连续整数序号列，按序号连续段（每表从1重排）统计真实项数与跳号；
 * 与识别项数比对，判断差额是否真漏项。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const tbl = await import(pathToFileURL(`${ROOT}/src/utils/pdfTable.js`).href)

const CACHE_DIR = `${ROOT}/scripts/_seq_cache`
import { existsSync, mkdirSync } from 'node:fs'
if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true })

async function getRows(p, f) {
  const cf = `${CACHE_DIR}/${f.replace(/[^\w\u4e00-\u9fa5]/g, '_')}.json`
  if (existsSync(cf)) return JSON.parse(readFileSync(cf, 'utf8'))
  const d = new Uint8Array(readFileSync(`${p}/${f}`))
  const pdf = await pdfjsLib.getDocument({ data: d, useSystemFonts: true }).promise
  const rows = []
  for (let i = 1; i <= pdf.numPages; i++) {
    try { const c = await (await pdf.getPage(i)).getTextContent(); rows.push(...imp.pdfItemsToRows(c.items).map(r => ({ ...r, page: i }))) } catch {}
  }
  const parsed = imp.parsePdfSemanticV2(rows, f)
  let itemCount = 0
  for (const sp of parsed.singleProjects) for (const u of sp.units) for (const s of u.sections) itemCount += s.items.length
  const out = { rows, itemCount, pages: pdf.numPages }
  // 大文件才缓存
  if (rows.length > 8000) writeFileSync(cf, JSON.stringify(out))
  return out
}
import { writeFileSync } from 'node:fs'

/** 在给定编码列左侧定位序号列（x < codeX，且该列上 1..N 连续整数占比高） */
function locateSeqCol(rows, model) {
  const codeX = model.codeX
  // 收集所有 x<codeX-8 的整数 cell 候选 x（按 x 聚类）
  const buckets = new Map()
  for (let i = 0; i < rows.length; i++) {
    for (const c of (rows[i].cells || [])) {
      if (c.x >= codeX - 8) continue
      if (/^\d{1,3}$/.test(c.s.trim())) {
        const k = Math.round(c.x / 8) * 8
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push({ i, v: +c.s.trim(), x: c.x })
      }
    }
  }
  let best = null
  for (const [k, arr] of buckets) {
    if (arr.length < 10) continue
    // 在编码行上，序号是否紧邻编码列左侧
    let hit = 0
    for (const e of arr) if (model.dataRows.has(e.i)) hit++
    const score = hit / arr.length
    const avgX = arr.reduce((a, b) => a + b.x, 0) / arr.length
    const dist = codeX - avgX
    if (dist < 15 || dist > 90) continue
    if (!best || score > best.score) best = { x: avgX, score: hit, total: arr.length, bucket: k }
  }
  return best
}

/** 统计序号连续段（每遇 1 重开一段；段内应递增1） */
function seqSegments(rows, model, seqCol) {
  const seqs = []
  for (const i of model.dataRows) {
    const cs = rows[i].cells || []
    const c = cs.find(x => Math.abs(x.x - seqCol.x) <= 8 && /^\d{1,3}$/.test(x.s.trim()))
    if (c) seqs.push({ i, page: rows[i].page, v: +c.s.trim() })
  }
  const segs = []
  let cur = []
  for (const s of seqs) {
    if (s.v === 1 && cur.length) { segs.push(cur); cur = [] }
    cur.push(s)
  }
  if (cur.length) segs.push(cur)
  return segs
}

const dir = process.argv[2] || 'E:/APP/工程管理相机/批量测试用PDF'
const only = process.argv[3]
const files = readdirSync(dir).filter(f => /\.(pdf|PDF)$/.test(f)).sort()
const results = []
for (const f of files) {
  if (only && !f.includes(only)) continue
  const { rows, itemCount, pages } = await getRows(dir, f)
  const model = tbl.buildTableModel(rows)
  const seqCol = model ? locateSeqCol(rows, model) : null
  let segInfo = null
  if (seqCol) {
    const segs = seqSegments(rows, model, seqCol)
    const withSeq = segs.reduce((a, s) => a + s.length, 0)
    const maxSum = segs.reduce((a, s) => a + Math.max(...s.map(x => x.v)), 0)
    const gaps = []
    for (const s of segs) for (let k = 1; k < s.length; k++) if (s[k].v !== s[k - 1].v + 1) gaps.push({ page: s[k].page, from: s[k - 1].v, to: s[k].v })
    segInfo = { seqX: Math.round(seqCol.x), codeX: Math.round(model.codeX), segs: segs.length, withSeq, maxSum, gaps: gaps.length, gapSample: gaps.slice(0, 8) }
  }
  const r = { file: f, pages, itemCount, dataRows: model?.dataRows?.size || 0, seq: segInfo }
  results.push(r)
  console.log(`${f.slice(0, 34).padEnd(36)} | 识别${String(itemCount).padStart(5)} 模型行${String(r.dataRows).padStart(5)} | 序号列${r.seq ? '@' + r.seq.seqX + ' 段' + r.seq.segs + ' 带序号' + r.seq.withSeq + ' 序号和' + r.seq.maxSum + ' 跳号' + r.seq.gaps : '未定位'}`)
}
writeFileSync(`${ROOT}/scripts/_seq_audit.json`, JSON.stringify(results, null, 2))
