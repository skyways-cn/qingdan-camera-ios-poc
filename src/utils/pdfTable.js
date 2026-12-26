/**
 * L2 表格结构层
 * 从 pdfjs 散点文本还原稳定的「行 × 列」模型，解决三类关键问题：
 *  1) 名称跨行断裂：名称常在编码行的上/下一行（如「报警柱（不含球」/「机）」）
 *  2) 表头 x 与数据 x 系统性偏移：表头居中、数据左对齐，按表头坐标取数必错位
 *  3) 单位词（台次/㎡）未识别被当成名称
 *
 * 设计：不用表头坐标，而是用「数据行的编码 cell / 单位 cell / 数值 cell」聚类出真实列中心。
 * 对外只依赖 allRows（pdfItemsToRows 的输出），保持与 importer 的解耦。
 */

const UNIT_WORDS = '台次|台.次|人次|工日|平方米|立方米|千克|公斤|km|kg|㎡|m3|m³|m2|台|套|个|米|m|件|根|条|块|支|批|系统|项|部|处|只|对|把|组|座|张|卷|吨|盏|面|樘|扇|公里|站|端口|路|户|点'
const UNIT_RE = new RegExp('^(' + UNIT_WORDS + ')$', 'i')
const HEADER_WORDS = ['序号', '项目编码', '清单编号', '定额编号', '项目名称', '项目特征', '特征描述', '规格型号', '计量单位', '工程量', '综合单价', '综合合价', '单价', '合价', '金额', '计算基础', '费率', '备注', '第3期']

export function clean(v) {
  if (v === null || v === undefined) return ''
  return String(v).replace(/\s+/g, ' ').trim()
}
function toNum(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return v
  const n = parseFloat(String(v).replace(/,/g, '').replace(/[^\d.\-]/g, ''))
  return isNaN(n) ? 0 : n
}
function hasCn(s) { return /[\u4e00-\u9fa5]/.test(s) }
function isHeaderText(s) { return HEADER_WORDS.some(w => s.includes(w)) }

/** 编码样式（严格）：国标 9/12 位数字、补充码（03B001）、费用字母码（CS001 / AQSGF001）。
 *  注意：不再接受「任意 6-14 位字母数字含数字」——那会把特征描述里的设备规格片段
 *  （6x33mm / 00Mbps / 900MHz / 1050kg 等）误当成项目编码，生成伪清单项。 */
const GB_CODE_RE = /^\d{9}(\d{3})?$/
const SUPP_CODE_RE = /^\d{2}[A-Za-z]{1,2}\d{2,4}$/
const FEE_CODE_RE = /^[A-Za-z]{2,6}\d{1,5}$/
export function isCodeCell(s) {
  s = clean(s)
  if (!s || s.length > 14) return false
  return GB_CODE_RE.test(s) || SUPP_CODE_RE.test(s) || FEE_CODE_RE.test(s)
}
/** 非国标补充清单码判定（如 B001 / A005 / 补001 / 补B001：国标没有的清单码）。
 *  用户规则：只要位于编码列且同行具备清单项三要素——
 *    「项目名称」(名称列文本)、「计价单位」(单位列单位词)、「项目特征」(表格存在特征列)，
 *    即判为补充清单编码。编码字符不限英文数字，允许中文参与（如「补001」）。
 *  仅在已定位的编码列上使用，避免特征列的图集号/设备规格被误判为编码；
 *  要求含数字以排除纯中文的注释/标题文字。 */
const SUPP_CODE_CHARS = /^[\u4e00-\u9fa5A-Za-z0-9][\u4e00-\u9fa5A-Za-z0-9.\-]*$/
export function isSupplementCodeCell(cell, rowCells, model) {
  const s = clean(cell.s)
  if (!s || s.length > 14 || isCodeCell(s)) return false
  if (!nearCodeCol(cell.x, model.codeCols || [model.codeX], model.codeTol || 40)) return false
  // 编码须含数字，且至少含一个中文或字母（纯数字是序号，不是编码）
  if (!/\d/.test(s) || !/[\u4e00-\u9fa5A-Za-z]/.test(s)) return false
  if (!SUPP_CODE_CHARS.test(s)) return false
  // 排除中文序号/注释/小计类词（第3期、本页2、合计1 等），它们含数字但非编码
  if (/^(第|共|本页|注|合计|小计|表)/.test(s)) return false
  const hasName = rowCells.some(x => Math.abs(x.x - model.nameX) < model.nameTol && nameText(x))
  const hasUnit = rowCells.some(x => Math.abs(x.x - model.unitX) < model.unitTol && isUnitCell(x.s))
  return hasName && hasUnit && model.descX != null
}
export function isUnitCell(s) { return UNIT_RE.test(clean(s)) }
export function isNumCell(s) { return /^-?[\d,]+(\.\d+)?$/.test(clean(s)) }

function median(arr) {
  if (!arr.length) return 0
  const a = [...arr].sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)]
}
/** 把一组 x 聚类成若干中心（相邻差 <= tol 视为同簇），返回升序中心数组 */
function clusterX(xs, tol) {
  const sorted = [...xs].sort((a, b) => a - b)
  const groups = []
  let cur = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - cur[cur.length - 1] <= tol) cur.push(sorted[i])
    else { groups.push(cur); cur = [sorted[i]] }
  }
  groups.push(cur)
  return groups.map(median)
}
/** 同 clusterX，但返回 { x, count }（用于按密度挑选真正的编码列） */
function clusterXWithCount(xs, tol) {
  const sorted = [...xs].sort((a, b) => a - b)
  const groups = []
  let cur = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - cur[cur.length - 1] <= tol) cur.push(sorted[i])
    else { groups.push(cur); cur = [sorted[i]] }
  }
  groups.push(cur)
  return groups.map(g => ({ x: median(g), count: g.length }))
}
function isHeaderRow(cells) {
  return cells.filter(c => isHeaderText(clean(c.s))).length >= 2
}
/** 某 x 是否落在编码列 */
function nearCodeCol(x, cols, tol) {
  for (const cx of cols) if (Math.abs(x - cx) <= tol) return true
  return false
}

/**
 * 建立列模型。返回 null 表示没有可识别的清单数据行。
 * codeX/nameX/unitX 等是「数据行」里的真实 x 中心。
 */
export function buildTableModel(allRows) {
  // 1) 编码列定位：只收集「严格编码样式」的 cell，按 x 聚类，
  //    数量占优的簇才是真正的编码列（特征列里的图集号/规格数字聚集在右侧列，会被密度阈值滤掉）。
  const candXs = []
  for (let i = 0; i < allRows.length; i++) {
    const cells = allRows[i].cells || []
    if (!cells.length || isHeaderRow(cells)) continue
    for (const c of cells) if (isCodeCell(c.s)) candXs.push(c.x)
  }
  if (!candXs.length) return null
  const clusters = clusterXWithCount(candXs, 36).sort((a, b) => b.count - a.count)
  const maxCount = clusters[0].count
  // 清单表只有一列「项目编码」，其余落在特征列的 DN32/SC32/DN100 等规格只是偶发严格编码样式，
  // 密度远低于主编码列。只保留占绝对多数的主编码列，避免把特征列并进 codeCols 生成伪清单项。
  const codeCols = clusters.filter(c => c.count >= Math.max(4, maxCount * 0.5)).map(c => c.x)
  if (!codeCols.length) codeCols.push(clusters[0].x)
  const codeTol = 40
  const codeX = clusters[0].x

  // 数据行 = 在编码列 x 位置出现严格编码的行（其它右侧列的数字/图集号不算）
  const dataIdx = []
  for (let i = 0; i < allRows.length; i++) {
    const cells = allRows[i].cells || []
    if (!cells.length || isHeaderRow(cells)) continue
    if (cells.some(c => isCodeCell(c.s) && nearCodeCol(c.x, codeCols, codeTol))) dataIdx.push(i)
  }
  if (!dataIdx.length) return null

  // 单位列：编码右侧、匹配单位词的 cell x
  const unitXs = []
  for (const i of dataIdx) for (const c of allRows[i].cells) {
    if (isUnitCell(c.s) && c.x > codeX + 10) unitXs.push(c.x)
  }
  const unitX = unitXs.length ? median(unitXs) : codeX + 220

  // 名称列：编码右侧、单位左侧的中文 cell 簇，取「最靠左的真实簇」。
  // 名称列恒在特征列左侧，但紧邻编码列偶尔有极少数噪声中文（如「第八册@94」仅 2 行），
  // 故先滤掉样本数 < MIN_NAME_COUNT 的孤立簇，再取剩余簇中最靠左者；
  // 全部簇都很小时（极短清单表）取密度最高簇兜底。
  const nameCands = []
  for (const i of dataIdx) for (const c of allRows[i].cells) {
    const s = clean(c.s)
    if (hasCn(s) && !isUnitCell(s) && !isHeaderText(s) && c.x > codeX + 8 && c.x < unitX - 8) nameCands.push(c.x)
  }
  const nameClusters = nameCands.length ? clusterXWithCount(nameCands, 26) : []
  const MIN_NAME_COUNT = 8
  const realNameClusters = nameClusters.filter(c => c.count >= MIN_NAME_COUNT).sort((a, b) => a.x - b.x)
  const nameX = realNameClusters.length
    ? realNameClusters[0].x
    : (nameClusters.length ? nameClusters.sort((a, b) => b.count - a.count)[0].x : codeX + 70)

  // 特征列：名称右侧、单位左侧的中文 cell 簇
  const descCands = []
  for (const i of dataIdx) for (const c of allRows[i].cells) {
    const s = clean(c.s)
    if (hasCn(s) && !isUnitCell(s) && !isHeaderText(s) && c.x > nameX + 28 && c.x < unitX - 8) descCands.push(c.x)
  }
  const descClusters = descCands.length ? clusterX(descCands, 26) : []
  const descX = descClusters.length ? descClusters[0] : null

  // 数值列：每个数据行取单位右侧最右 3 个数值，分别作为 量/单价/合价 列候选（各自聚类，避免相邻列粘连）
  const qtyXs = [], priceXs = [], totalXs = []
  for (const i of dataIdx) {
    const nums = allRows[i].cells.filter(c => c.x > unitX - 25 && isNumCell(c.s) && toNum(c.s) !== 0).sort((a, b) => a.x - b.x)
    if (nums.length >= 3) {
      const tail = nums.slice(-3)
      qtyXs.push(tail[0].x); priceXs.push(tail[1].x); totalXs.push(tail[2].x)
    } else if (nums.length === 2) {
      priceXs.push(nums[0].x); totalXs.push(nums[1].x)
    }
  }
  const qtyX = qtyXs.length ? median(qtyXs) : unitX + 50
  const priceX = priceXs.length ? median(priceXs) : qtyX + 50
  const totalX = totalXs.length ? median(totalXs) : priceX + 50

  const model = {
    codeX, codeCols, codeTol, nameX, descX, unitX, qtyX, priceX, totalX,
    dataRows: new Set(dataIdx),
    nameTol: 46, descTol: 46, unitTol: 46
  }

  // 补充清单编码：国标码之外的自定义码（如 B001），在编码列位置且同行具备
  // 「项目名称 + 计价单位」、表格具备「项目特征」列时，补入数据行。
  // 列模型已由严格国标码行确立，此处只做行级扩展，不再重算列中心，避免震荡。
  for (let i = 0; i < allRows.length; i++) {
    if (model.dataRows.has(i)) continue
    const cells = allRows[i].cells || []
    if (!cells.length || isHeaderRow(cells)) continue
    if (cells.some(c => isSupplementCodeCell(c, cells, model))) dataIdx.push(i)
  }
  model.dataRows = new Set(dataIdx)
  // 序号反查索引：每条清单项恰好对应 1 个序号，供名称跨行合并做唯一性校验
  model.seqIndex = buildSeqIndex(allRows, model)
  return model
}

/**
 * 序号反查索引：定位编码列左侧密度最高的纯正整数簇作为「序号列」，
 * 为每条数据行标注唯一序号，并要求序号连续递增（相邻 +1 占比 >= 50%）。
 * 依据：每条清单项恰好对应 1 个序号；序号不受名称折行影响，是稳定的行锚点。
 * 无规整序号列时返回 null（回退原名称合并逻辑）。
 */
function buildSeqIndex(allRows, model) {
  const dataIdx = [...model.dataRows].sort((a, b) => a - b)
  if (dataIdx.length < 4) return null
  const seqXs = []
  for (const i of dataIdx) for (const c of allRows[i].cells || []) {
    if (/^\d{1,4}$/.test(clean(c.s)) && c.x < model.codeX - 8) seqXs.push(c.x)
  }
  if (seqXs.length < Math.max(6, dataIdx.length * 0.3)) return null
  const bucket = new Map()
  for (const x of seqXs) {
    const k = (Math.round(x * 10) / 10).toFixed(1)
    bucket.set(k, (bucket.get(k) || 0) + 1)
  }
  const seqX = parseFloat([...bucket.entries()].sort((a, b) => b[1] - a[1])[0][0])
  const seqTol = 12
  const rowSeq = new Map()
  for (const i of dataIdx) {
    const c = (allRows[i].cells || []).find(c => /^\d{1,4}$/.test(clean(c.s)) && Math.abs(c.x - seqX) < seqTol)
    if (c) rowSeq.set(i, +clean(c.s))
  }
  if (rowSeq.size < Math.max(6, dataIdx.length * 0.3)) return null
  let inc = 0, total = 0
  const seqs = [...rowSeq.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1])
  for (let k = 1; k < seqs.length; k++) { total++; if (seqs[k] - seqs[k - 1] === 1) inc++ }
  if (total && inc / total < 0.5) return null
  return { rowSeq, dataIdx }
}

/** 名称「未完待续」结尾：如「高度超过3.6m，每增加」「每超过」——增量描述被折行截断 */
const SEQ_INCOMPLETE_RE = /(每增加|每超过|每增|每超|超过[\d.]+\s*m[，,]?)$/

/** 主名称合并逻辑（不含序号纠偏），抽出供相邻序号反查复用 */
function parseNameBasic(allRows, rowIdx, model) {
  const cells = allRows[rowIdx].cells || []
  const same = cells.filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
  const noise = /汇总表|计价表|清单|注：|小计|合计|第\s*\d+\s*页|造价软件|^表[A-Za-z]?\.?\d+$|^附录[A-Za-z0-9]*$/
  // 本数据行同行是否已有名称列文字。为空时名称由编码行上下的名称列片段拼成，
  // 名称折行常与特征折行并行（序号110「砌筑高度在3.6m以外的 / 砖块内墙脚手架」）。
  const rowHasOwnName = (cells || []).some(c => inNameCol(c, model) && nameText(c))
  // 「名称列+特征列」同行折行按最近数据行归属：若折行更靠近相邻的另一条数据行，
  // 则归那一条，避免被本项上下吞入（序号110 vs 111、序号78 vs 79 均依此划分）。
  const prevDataRow = (j) => { for (let k = j - 1; k >= 0; k--) if (model.dataRows.has(k)) return k; return -1 }
  const nextDataRow = (j) => { for (let k = j + 1; k < allRows.length; k++) if (model.dataRows.has(k)) return k; return -1 }
  let above = '', below = ''
  let blanks = 0
  for (let j = rowIdx - 1; j >= Math.max(0, rowIdx - 9); j--) {
    if (model.dataRows.has(j)) break
    if (isHeadingAmountRow(allRows[j], model)) break
    const cs = allRows[j].cells || []
    const line = cs.map(c => clean(c.s)).join('').replace(/\s/g, '')
    if (isHeaderRow(cs) || noise.test(line)) break
    const hasName = cs.some(c => nameText(c) && inNameCol(c, model))
    const hasOther = cs.some(c => nameText(c) && !inNameCol(c, model))
    if (hasName && hasOther) {
      // 本行已有同行名称时，上方「名称+特征」同行文字属上一项名称续行；
      // 或该行更靠近上一条数据行时，同样不归本项。
      const pd = prevDataRow(j)
      if (rowHasOwnName || (pd >= 0 && (j - pd) < (rowIdx - j))) break
    }
    const t = cs.filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
    if (t) { above = t + above; blanks = 0 } else if (++blanks >= 2) break
  }
  blanks = 0
  for (let j = rowIdx + 1; j <= Math.min(allRows.length - 1, rowIdx + 7); j++) {
    if (model.dataRows.has(j)) break
    if (isHeadingAmountRow(allRows[j], model)) break
    const line = (allRows[j].cells || []).map(c => clean(c.s)).join('').replace(/\s/g, '')
    if (isHeaderRow(allRows[j].cells || []) || noise.test(line)) break
    const cs = allRows[j].cells || []
    const hasName = cs.some(c => nameText(c) && inNameCol(c, model))
    const hasOther = cs.some(c => nameText(c) && !inNameCol(c, model))
    if (hasOther && !(!rowHasOwnName && hasName)) break
    // 折行更靠近下一条数据行时归下一项（如 779「砌块墙不同材料交界处」归序号79 而非序号78）
    if (hasName && hasOther) {
      const nd = nextDataRow(j)
      if (nd >= 0 && (nd - j) < (j - rowIdx)) break
    }
    const t = cs.filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
    if (t) { below += t; blanks = 0 } else if (++blanks >= 2) break
  }
  return (above + same + below).replace(/\s/g, '')
}

/**
 * 基于「每条清单项唯一对应 1 个序号」的名称校验纠偏。
 * 症状：清单项名称过长折行时，续行残片（如「1m 钢支撑」）落在自身序号行下侧、
 *       下一序号行上侧，主合并把它吞进下一序号项，使一项被拆成 2 个项目名称
 *       （前项以「每增加」等未完词结尾、后项以残片开头）。
 * 纠偏：相邻序号数据行 d / d'，若 d 名称以未完词结尾，取 (d, d') 之间名称列文字
 *       作为残片 t（遇同行特征列文字即停，那是后项名称起点），把 t 从 d' 名称开头剥离
 *       并归还 d。保证每个名称片段只归属 1 个序号，不重复、不串项。
 */
function seqFixName(allRows, model, rowIdx, name) {
  const sidx = model.seqIndex
  if (!sidx || !name) return name
  const { rowSeq, dataIdx } = sidx
  const pos = dataIdx.indexOf(rowIdx)
  if (pos < 0) return name
  const seq = rowSeq.get(rowIdx)
  if (seq == null) return name

  const between = (lo, hi) => {
    // 后项数据行名称列本身已有文字（如「圈梁」「有梁板」）时，夹在中间的同行双列文字
    // 一般是本项名称续行；后项名称列为空（如 877 行）时，紧邻后项的同行双列文字才是后项名称起点。
    const hiHasName = (allRows[hi].cells || []).some(c => inNameCol(c, model) && nameText(c))
    let out = ''
    for (let j = lo + 1; j < hi; j++) {
      const cs = allRows[j].cells || []
      if (!cs.length || model.dataRows.has(j) || isHeaderRow(cs) || isHeadingAmountRow(allRows[j], model)) break
      if (cs.some(c => inNameCol(c, model) && nameText(c)) && cs.some(c => inDescCol(c, model) && nameText(c)) &&
          !hiHasName && (hi - j) <= (j - lo)) break
      const t = cs.filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
      if (t) out += t
    }
    return out.replace(/\s/g, '')
  }
  // 情况B：上一序号项以未完词结尾 → 剥离本项开头属于上一项的残片
  if (pos > 0) {
    const prev = dataIdx[pos - 1]
    if (rowSeq.get(prev) === seq - 1) {
      const prevName = parseNameBasic(allRows, prev, model).replace(/\s/g, '')
      if (SEQ_INCOMPLETE_RE.test(prevName)) {
        const t = between(prev, rowIdx)
        const cur = name.replace(/\s/g, '')
        if (t && cur.startsWith(t)) name = cur.slice(t.length)
      }
    }
  }
  // 情况A：本项以未完词结尾 → 把与下一序号之间的续行残片归还本项
  const plain = name.replace(/\s/g, '')
  if (SEQ_INCOMPLETE_RE.test(plain) && pos + 1 < dataIdx.length) {
    const next = dataIdx[pos + 1]
    if (rowSeq.get(next) === seq + 1) {
      const t = between(rowIdx, next)
      if (t) name = plain + t
    }
  }
  return name
}
/** 判断某 cell 是否属于名称列 x 区间 */
function inNameCol(c, model) { return Math.abs(c.x - model.nameX) < model.nameTol }
function inDescCol(c, model) { return model.descX != null && Math.abs(c.x - model.descX) < model.descTol }
/** 编码标注清洗：措施子分部标题的 (编码：011702) / 701) / 垂直运输(011703) 等
 *  标注残片不属于项目名称，返回 '' 供名称跨行合并跳过。 */
function stripCodeNote(s) {
  let t = clean(s).replace(/\s/g, '')
  if (/^\(?编码[:：]?\d{0,6}\)?$/.test(t) || /^\d{3,6}\)$/.test(t)) return ''
  t = t.replace(/\(?编码[:：]?\d{0,6}\)?$/, '').replace(/\(\d{3,6}\)$/, '')
  return t
}
/** 措施表号标签（表S.1 / 表S.2 / 表S.3 等）：位于名称列的表格标签，不是清单项名称 */
const TABLE_TAG_RE = /^表[A-Za-z]?\.?\d+$/
/** 文本单元：中文、非单位、非表头、非表号；纯英文名称（OLT / LED 等，至少 2 个字母开头）也接受 */
function nameText(c) {
  const s = stripCodeNote(clean(c.s))
  if (!s || isUnitCell(s) || isHeaderText(s) || isNumCell(s)) return ''
  // 措施表号（表S.1 等）落在名称列段落之间（措施子分部末尾/分页处），不能并进项目名称
  if (TABLE_TAG_RE.test(s.replace(/\s/g, ''))) return ''
  if (hasCn(s)) return s
  if (/^[A-Za-z]{2,}[A-Za-z0-9()\-\/]*$/.test(s)) return s
  return ''
}

/** 层级/分部标题行：无编码，但合价列带金额（如「整个项目 172453.12」「（二）LED演播 87419.68」）。
 *  这类行不是清单项的名称续行，名称跨行合并遇到它必须停止 */
function isHeadingAmountRow(row, model) {
  const cells = (row && row.cells) || []
  if (!cells.length) return false
  if (cells.some(c => isCodeCell(c.s))) return false
  return cells.some(c => isNumCell(c.s) && Math.abs(c.x - model.totalX) <= 45 && toNum(c.s) !== 0)
}

/**
 * 解析编码行：字段取自真实列模型，名称向上/下跨行合并到同一单元格。
 * 返回 { code, name, description, unit, quantity, unitPrice, totalPrice } 或 null。
 */
export function parseRowCells(allRows, rowIdx, model) {
  const cells = allRows[rowIdx].cells || []
  const codeCols = model.codeCols || [model.codeX]
  const codeTol = model.codeTol || 40
  let codeCell = null
  let supplementByContext = false
  for (const c of cells) {
    if (nearCodeCol(c.x, codeCols, codeTol) && isCodeCell(c.s)) { codeCell = c; break }
  }
  if (!codeCell) {
    for (const c of cells) {
      if (isSupplementCodeCell(c, cells, model)) { codeCell = c; supplementByContext = true; break }
    }
  }
  if (!codeCell) return null
  const code = clean(codeCell.s)

  // 单位：取最靠近 unitX 的单位词
  let unit = '', best = Infinity
  for (const c of cells) {
    if (!isUnitCell(c.s)) continue
    const d = Math.abs(c.x - model.unitX)
    if (d < best && d < model.unitTol) { best = d; unit = clean(c.s) }
  }

  // 数值：单位右侧最右 3 个非零数值；不足时按 单价+合价 / 仅量 兜底
  const nums = cells.filter(c => c.x > model.unitX - 30 && isNumCell(c.s) && toNum(c.s) !== 0).sort((a, b) => a.x - b.x)
  let qty = 0, unitPrice = 0, totalPrice = 0
  if (nums.length >= 3) {
    const tail = nums.slice(-3)
    qty = toNum(tail[0].s); unitPrice = toNum(tail[1].s); totalPrice = toNum(tail[2].s)
  } else if (nums.length === 2) {
    unitPrice = toNum(nums[0].s); totalPrice = toNum(nums[1].s); qty = 1
  } else if (nums.length === 1) {
    qty = toNum(nums[0].s)
  }

  // 名称：同行 + 向上/下跨行合并，再按「每条清单项唯一对应 1 个序号」反查纠偏
  const name = seqFixName(allRows, model, rowIdx, parseNameBasic(allRows, rowIdx, model))
  const rowHasOwnName = cells.some(c => inNameCol(c, model) && nameText(c))

  // 特征：特征列区间，同行起向下若干行（遇到下一个编码行停止）
  // 过滤：表头词、纯数字、分页/小计噪声（「本页小计」「合计」等，不属于项目特征）
  const descNoise = /^(本页小计|本页合计|小计|合计|第\s*\d+\s*页|共\s*\d+\s*页)$/
  const descBoundary = /注：|本页小计|本页合计|^合计|^小计|清单计价表|清单与计价表|汇总表|^表[—\-－~－]|^表[A-Za-z]?\.?\d+$/
  const descOf = (j) => (allRows[j].cells || []).filter(c => inDescCol(c, model)).map(c => clean(c.s))
    .filter(s => s && !isHeaderText(s) && !isNumCell(s) && !descNoise.test(s)).join(' ')
  let desc = ''
  if (model.descX != null) {
    const parts = []
    // 编码行同行名称列为空时，名称/特征折行常横跨编码行上下（如序号110：
    //  892「砌筑高度在3.6m以外的 | 砌筑高度在3.6m以外的砖块内墙脚手」→ 893 编码行 → 894「砖块内墙脚手架 | 架」）。
    // 向上仅收集到最近一条「名称列文字行」为止（该行起属于本项，再往上属前项特征）。
    if (!rowHasOwnName) {
      const up = []
      for (let j = rowIdx - 1; j >= Math.max(0, rowIdx - 8); j--) {
        const rc = allRows[j].cells || []
        if (!rc.length || model.dataRows.has(j) || isHeaderRow(rc) || isHeadingAmountRow(allRows[j], model)) break
        const all = rc.map(c => clean(c.s)).join('').replace(/\s/g, '')
        if (descBoundary.test(all)) break
        const t = descOf(j)
        if (t) up.unshift(t)
        if (rc.some(c => nameText(c) && inNameCol(c, model))) break
      }
      for (const t of up) parts.push(t)
    }
    for (let j = rowIdx; j <= Math.min(allRows.length - 1, rowIdx + 14); j++) {
      if (j > rowIdx) {
        const rc = allRows[j].cells || []
        if (model.dataRows.has(j) || isHeadingAmountRow(allRows[j], model)) break
        if (isHeaderRow(rc)) break
        const all = rc.map(c => clean(c.s)).join('').replace(/\s/g, '')
        // 表格边界：分页小计/合计/注释/表标题（防止特征扫描串进下一页的页眉与表头）
        if (descBoundary.test(all)) break
        // 编码行同行已有名称时，下方出现「名称列+特征列」同行文字意味着下一项名称起点，
        // 该行特征归下一项，本项特征到此为止（避免前项吞入后项特征，如序号109吞入110特征）。
        if (rowHasOwnName && rc.some(c => nameText(c) && inNameCol(c, model))) break
      }
      const t = descOf(j)
      if (t) parts.push(t)
    }
    desc = parts.join(' ').trim()
  }

  return { code, name, description: desc, unit, quantity: qty, unitPrice, totalPrice, supplementByContext }
}
