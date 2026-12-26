/**
 * 定额计价表识别层（工程预（结）算表 / 表-01 类）
 * 与清单计价（GB50500 国标码）不同，定额计价按「工程 > 单位工程 > 章节 > 定额项」组织：
 *   - 定额项没有「项目特征」，按「定额编号 / 项目名称 / 单位 / 单价 / 工资」识别
 *   - 典型列：序号 | 定额编号 | 项目名称 | (规格) | 单位 | 数量 | 单价 | 工资 | 总价 | 工资
 *   - 金额口径：unitPrice = 单价列，totalPrice = 总价列（合价），工资列作判定依据
 *
 * 对外只依赖 allRows（pdfItemsToRows 的输出），与 importer 解耦。
 * 检测条件严格：必须同时出现「定额编号」表头与「工资」列，且存在足量「序号+定额编号」数据行，
 * 避免把清单计价 PDF 误判为定额计价。
 */

const UNIT_WORDS = '台次|人次|工日|台班|100元|10个|平方米|立方米|千克|公斤|km|kg|㎡|m3|m³|m2|1000m3|1000m2|1000m|100m3|100m2|100m|10m3|10m2|10m|t|台|套|个|米|m|件|根|条|块|支|批|系统|项|部|处|只|对|把|组|座|张|卷|吨|盏|面|樘|扇|公里|站|端口|路|户|点|kw·h|kWh'
const UNIT_RE = new RegExp('^(' + UNIT_WORDS + ')$', 'i')
const isUnitCell = (s) => UNIT_RE.test(String(s || '').replace(/\s+/g, '').trim())
const clean = (v) => v == null ? '' : String(v).replace(/\s+/g, ' ').trim()
const toNum = (v) => {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return v
  const n = parseFloat(String(v).replace(/,/g, '').replace(/[^\d.\-]/g, ''))
  return isNaN(n) ? 0 : n
}
const isNumCell = (s) => /^-?[\d,]+(\.\d+)?$/.test(clean(s))

/** 定额编号样式：含数字且含字母/换/×/连字符/点，不含中文（排除「其中：人工费」等） */
const QUOTA_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.\-－—×xX换]{0,13}$/
export function isQuotaCode(s) {
  s = clean(s)
  if (!s || s.length > 14) return false
  if (!/\d/.test(s)) return false
  if (!/[A-Za-z换×xX\-－—.]/.test(s)) return false
  return QUOTA_CODE_RE.test(s)
}

function median(arr) {
  if (!arr.length) return 0
  const a = [...arr].sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)]
}
function clusterX(xs, tol) {
  const sorted = [...xs].sort((a, b) => a - b)
  if (!sorted.length) return []
  const groups = []
  let cur = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - cur[cur.length - 1] <= tol) cur.push(sorted[i])
    else { groups.push(cur); cur = [sorted[i]] }
  }
  groups.push(cur)
  return groups.map(g => ({ x: median(g), count: g.length }))
}

/** 定额表表头：含「编号」且含「工资」 */
function isQuotaHeaderRow(cells) {
  const s = cells.map(c => clean(c.s)).join('|')
  return /编号/.test(s) && /工资/.test(s)
}
/** 清单表头（用于结束定额表区间） */
function isBillHeaderRow(cells) {
  const s = cells.map(c => clean(c.s)).join('')
  return /分部分项.*(清单|计价)表/.test(s) || /表[-—－]0*8/.test(s)
}
/** 定额数据行：序号列(1~3位整数) + 定额编号列(含字母/换/×) 同行 */
function isQuotaDataRow(cells, codeX, seqX) {
  const seq = cells.find(c => Math.abs(c.x - seqX) <= 10 && /^\d{1,3}$/.test(clean(c.s)))
  if (!seq) return false
  const code = cells.find(c => Math.abs(c.x - codeX) <= 16 && isQuotaCode(c.s))
  return !!code
}

/** 建立定额列模型。返回 null 表示没有可识别的定额表。 */
export function buildQuotaModel(allRows) {
  // 1) 用「编号+工资」表头锚定定额表区间：表头出现 -> 进入定额区；清单表头出现 -> 退出
  const quotaZone = new Uint8Array(allRows.length)
  let inZone = false, headerCount = 0
  for (let i = 0; i < allRows.length; i++) {
    const cells = allRows[i].cells || []
    if (isQuotaHeaderRow(cells)) { inZone = true; headerCount++; continue }
    if (isBillHeaderRow(cells)) { inZone = false; continue }
    if (inZone) quotaZone[i] = 1
  }
  if (!headerCount) return null

  // 2) 定额区间内收集候选「序号 + 定额编号」数据行，用定额编号 x 聚类定位主编码列
  const codeXs = [], seqXs = []
  for (let i = 0; i < allRows.length; i++) {
    if (!quotaZone[i]) continue
    const cells = allRows[i].cells || []
    if (!cells.length || isQuotaHeaderRow(cells)) continue
    const code = cells.find(c => c.x >= 68 && c.x <= 105 && isQuotaCode(c.s))
    const seq = cells.find(c => c.x >= 48 && c.x <= 72 && /^\d{1,3}$/.test(clean(c.s)))
    if (code && seq) { codeXs.push(code.x); seqXs.push(seq.x) }
  }
  if (codeXs.length < 20) return null
  const codeClusters = clusterX(codeXs, 20).sort((a, b) => b.count - a.count)
  const codeX = codeClusters[0].x
  const seqX = median(seqXs)

  // 3) 精确数据行集合（定额区间 + 确立的编码列）
  const dataRows = new Set()
  const unitXs = [], nameXs = [], numXs = []
  for (let i = 0; i < allRows.length; i++) {
    if (!quotaZone[i]) continue
    const cells = allRows[i].cells || []
    if (!cells.length || isQuotaHeaderRow(cells)) continue
    if (!isQuotaDataRow(cells, codeX, seqX)) continue
    dataRows.add(i)
    for (const c of cells) {
      if (c.x > codeX + 20 && c.x <= 320) {
        if (isUnitCell(c.s)) unitXs.push(c.x)
        else if (/[\u4e00-\u9fa5A-Za-z]/.test(c.s)) nameXs.push(c.x)
      }
      if (c.x > 280 && c.x <= 490 && isNumCell(c.s) && toNum(c.s) !== 0) numXs.push(c.x)
    }
  }
  if (dataRows.size < 20) return null
  const unitX = unitXs.length ? median(unitXs) : codeX + 205
  // 名称列：单位左侧、编码右侧的中文簇，取最靠左的真实簇（滤掉极少数噪声簇）
  const nameClusters = clusterX(nameXs.filter(x => x > codeX + 20 && x < unitX - 8), 24)
    .filter(c => c.count >= 8).sort((a, b) => a.x - b.x)
  const nameX = nameClusters.length ? nameClusters[0].x : codeX + 37

  // 数值列：数量/单价/工资/总价/工资 由左至右的稳定簇（列间距 ~35-40，tol 需小于间距）
  const numClusters = clusterX(numXs, 12).filter(c => c.count >= 12).sort((a, b) => a.x - b.x)
  const rightNums = numClusters.map(c => c.x).filter(x => x > unitX - 30)
  // 典型 5 列 [数量, 单价, 工资, 总价, 工资]；少于 5 列时兜底按序推导
  const qtyX = rightNums[0] ?? (unitX + 31)
  const priceX = rightNums[1] ?? (qtyX + 34)
  const totalX = rightNums.length >= 5 ? rightNums[3] : (rightNums.length >= 4 ? rightNums[2] : (rightNums[2] ?? (priceX + 76)))
  const wageX = rightNums.length >= 5 ? rightNums[4] : (rightNums.length >= 4 ? rightNums[3] : (totalX + 40))

  return {
    codeX, seqX, nameX, unitX, qtyX, priceX, totalX, wageX,
    nameTol: 26, unitTol: 30,
    dataRows
  }
}

const inNameCol = (c, model) => Math.abs(c.x - model.nameX) <= model.nameTol
function nameText(c) {
  const s = clean(c.s)
  if (!s || isUnitCell(s) || isNumCell(s) || isQuotaCode(s)) return ''
  if (/[\u4e00-\u9fa5A-Za-z]/.test(s)) return s
  return ''
}
/** 章节标题行：「第X章、XXX」（名称列 @nameX 附近） */
function chapterName(cells, model) {
  for (const c of cells) {
    if (Math.abs(c.x - model.nameX) <= 30 && /^第[一二三四五六七八九十百\d]+[章节]/.test(clean(c.s))) {
      return clean(c.s)
    }
  }
  return ''
}
/** 定额表页眉「工程名称：XXX」（同行含「建筑面积」以区别于清单页眉的「标段」） */
function quotaUnitName(cells) {
  const c0 = cells[0]
  if (!c0 || !/^工程名称：/.test(clean(c0.s))) return ''
  const line = cells.map(x => clean(x.s)).join('|')
  if (!/建筑面积/.test(line)) return ''
  return clean(c0.s).replace(/^工程名称：/, '').trim()
}

/** 解析单条定额项 */
export function parseQuotaRow(allRows, rowIdx, model) {
  const cells = allRows[rowIdx].cells || []
  const seq = cells.find(c => Math.abs(c.x - model.seqX) <= 10 && /^\d{1,3}$/.test(clean(c.s)))
  const codeCell = cells.find(c => Math.abs(c.x - model.codeX) <= 16 && isQuotaCode(c.s))
  if (!seq || !codeCell) return null

  // 单位：同行或紧邻上下行的单位词（取最靠近 unitX）
  let unit = '', best = Infinity
  for (let j = rowIdx - 2; j <= rowIdx + 2; j++) {
    if (j < 0 || j >= allRows.length) continue
    if (model.dataRows.has(j)) continue
    for (const c of (allRows[j].cells || [])) {
      if (!isUnitCell(c.s)) continue
      const d = Math.abs(c.x - model.unitX) + Math.abs(j - rowIdx) * 8
      if (d < best && d < model.unitTol + 16) { best = d; unit = clean(c.s) }
    }
  }
  if (!unit) for (const c of cells) {
    if (isUnitCell(c.s) && Math.abs(c.x - model.unitX) <= model.unitTol + 16) { unit = clean(c.s); break }
  }

  // 名称：同行名称列 + 向上/向下紧邻的名称列续行（遇到名称列之外文本或数据行即停）
  const nameOf = (jc) => (allRows[jc].cells || []).filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
  const hasUnit = (jc) => (allRows[jc].cells || []).some(c => isUnitCell(c.s) && Math.abs(c.x - model.unitX) <= 26)
  const isBoundary = (jc) => {
    const rc = allRows[jc].cells || []
    if (!rc.length || model.dataRows.has(jc) || chapterName(rc, model)) return true
    if (quotaUnitName(rc) || isQuotaHeaderRow(rc) || isBillHeaderRow(rc)) return true
    return false
  }
  const same = cells.filter(c => inNameCol(c, model)).map(nameText).filter(Boolean).join('')
  // 定额表名称跨行规则：只取最近的 1 个「名称引导行」（名称列有文本的非数据行），
  // 避免连续回溯把相邻定额项的名称片段拼在一起；同行名称为空时才向下补 1 个尾巴行。
  let above = '', below = ''
  for (let j = rowIdx - 1; j >= Math.max(0, rowIdx - 2); j--) {
    if (isBoundary(j)) break
    const t = nameOf(j)
    if (t) { above = t; break }
  }
  if (!same) {
    for (let j = rowIdx + 1; j <= Math.min(allRows.length - 1, rowIdx + 2); j++) {
      if (isBoundary(j)) break
      const t = nameOf(j)
      if (t) { below = t; break }
    }
  }
  let name = (above + same + below).replace(/\s/g, '')
  // 去除重复片段：PDF 常把同一名称在名称列与规格列各印一遍（如「XXX^泵送商品混凝土(碎石)XXX^泵送商品混凝土(碎石)」）
  if (name.length >= 8) {
    const half = Math.ceil(name.length / 2)
    if (name.slice(0, half) === name.slice(half)) name = name.slice(0, half)
  }

  const near = (x, target, tol = 18) => Math.abs(x - target) <= tol
  const numAt = (target, tol = 18) => {
    const c = cells.find(x => near(x.x, target, tol) && isNumCell(x.s))
    return c ? toNum(c.s) : 0
  }
  const quantity = numAt(model.qtyX)
  const unitPrice = numAt(model.priceX)
  const totalPrice = numAt(model.totalX, 22)
  const wage = numAt(model.wageX, 22)

  // 判定五要素：定额编号 + 项目名称 + 单位 + 单价 + 工资（工资列可作判据，金额取总价）
  return {
    code: clean(codeCell.s),
    name,
    description: '', // 定额项没有项目特征
    unit,
    quantity,
    unitPrice,
    totalPrice,
    wage,
    seq: Number(clean(seq.s)),
    // 定额项按定额编号+名称确定性识别；仅名称缺失或编号异常时标 medium 供核对
    confidence: (name && name.length >= 2) ? 'high' : 'medium'
  }
}

/**
 * 解析定额计价部分，输出与 parsePdfSemanticV2 兼容的 singleProjects 结构。
 * 层级：1 个单项工程（项目名） > 单位工程（工程名称行） > 章节（第X章行） > 定额项
 * 同时返回 dataRows（已被定额识别消费的行号），供清单识别排除，避免重复。
 */
export function parseQuotaSections(allRows, projectName = '') {
  const model = buildQuotaModel(allRows)
  if (!model) return null
  // 预索引：工程名称行、章节行
  const engIdx = []
  for (let i = 0; i < allRows.length; i++) {
    const u = quotaUnitName(allRows[i].cells || [])
    if (u) engIdx.push({ i, name: u })
  }
  const root = { name: projectName || '定额计价工程', code: '', units: [] }
  const unitMap = new Map()
  let curUnit = null, curSection = null, curSectionKey = ''
  let seqOrder = 0

  for (let i = 0; i < allRows.length; i++) {
    const cells = allRows[i].cells || []
    if (!cells.length) continue
    if (model.dataRows.has(i)) {
      const item = parseQuotaRow(allRows, i, model)
      if (!item || !item.code) continue
      // 归属最近单位工程与章节
      let eu = null
      for (const x of engIdx) { if (x.i > i) break; eu = x }
      const unitName = eu ? eu.name : (projectName || '定额计价工程')
      let unit = unitMap.get(unitName)
      if (!unit) {
        unit = { name: unitName, code: '', _list: [], _map: new Map() }
        unitMap.set(unitName, unit)
        root.units.push(unit)
        curUnit = unit; curSection = null; curSectionKey = ''
      } else if (curUnit !== unit) {
        curUnit = unit; curSection = null; curSectionKey = ''
      }
      // 找该单位工程内、最近章节
      let ch = '', chIdx = -1
      const euIdx = eu ? eu.i : 0
      for (let j = i - 1; j >= euIdx; j--) {
        const cn = chapterName(allRows[j].cells || [], model)
        if (cn) { ch = cn; chIdx = j; break }
      }
      // 章节名作为归属键；用「单位工程+章节+章节行号」避免同名章节被跨段合并
      const secKey = ch ? (ch + '@' + chIdx) : (unitName + '@DEFAULT')
      if (secKey !== curSectionKey) {
        let sec = unit._map.get(secKey)
        if (!sec) {
          sec = { name: ch || unitName, code: '', items: [], _horder: ++seqOrder }
          unit._map.set(secKey, sec)
          unit._list.push(sec)
        }
        curSection = sec; curSectionKey = secKey
      }
      curSection.items.push(item)
    }
  }
  // 装配：章节按 PDF 出现顺序（_horder），过滤空单位/空章节
  for (const u of root.units) {
    u.sections = u._list.sort((a, b) => a._horder - b._horder)
      .filter(s => s.items.length).map(s => ({ name: s.name, code: s.code, items: s.items }))
    delete u._list; delete u._map
  }
  root.units = root.units.filter(u => u.sections.length)
  return root.units.length ? { singleProjects: [root], dataRows: model.dataRows } : null
}
