import * as XLSX from 'xlsx'
import { unzipSync, strFromU8 } from 'fflate'
import { buildTableModel, parseRowCells, isUnitCell, isNumCell } from './pdfTable.js'
import { classifyCode, isFeeItem, sectionSortKey, codePrefixName } from './codeSemantics.js'
import { buildQuotaModel, parseQuotaSections } from './quotaTable.js'

// 独立生成 ID，避免依赖 db 模块（便于独立测试与打包）
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9)
}

/**
 * 清单导入解析器（语义识别版）
 *
 * 支持 PDF / Excel / XML。不再依赖固定坐标，而是：
 *  1) 从"表头文字"（项目编码/项目名称/...）动态推导列边界
 *  2) 从"表格标题文字"识别表类型（汇总表/清单表/其他表）
 *  3) 从"分部标题文字"识别单位工程
 *
 * 统一输出：
 * {
 *   fileName, source, projectName,
 *   singleProjects: [
 *     { name, code, units: [ { name, code, items: [BillItem] } ] }
 *   ]
 * }
 * BillItem = { code, name, description, unit, quantity, unitPrice, totalPrice }
 *
 * 语义映射（对应 APP 层级）：
 *   singleProjects -> 单项工程
 *   units          -> 单位工程
 *   items          -> 清单项（分部分项清单行，拍照对象）
 */

const CODE_RE = /^\d{6,}[A-Za-z0-9.\-]*$/
const NUM_RE = /^-?[\d,]+(\.\d+)?$/
const UNIT_RE = /^(台|套|个|米|m|㎡|m2|件|根|条|块|支|批|系统|项|部|处|只|对|把|组|座|张|卷|kg|吨|工日|平方米|立方米|m³|m3|盏|面|樘|扇|公里|km|米|套|组|批|站|端口|路|户|点)$/i

/** 项目编码：纯数字(6-12位) 或 字母数字混合(如 03B001)，不含小数点 */
function isCodeLike(s) {
  s = clean(s)
  if (!/^[0-9A-Za-z]{6,14}$/.test(s)) return false
  return /\d/.test(s) && !/^\d{1,5}$/.test(s)
}

function clean(v) {
  if (v === null || v === undefined) return ''
  return String(v).replace(/\s+/g, ' ').trim()
}
function toNum(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return v
  const s = String(v).replace(/,/g, '').replace(/[^\d.\-]/g, '')
  const n = parseFloat(s)
  return isNaN(n) ? 0 : n
}
function isCode(s) {
  s = clean(s)
  return /^\d{9}$/.test(s) || /^\d{12}$/.test(s) || (CODE_RE.test(s) && s.length >= 9)
}

/** 表头关键词 -> 内部字段。按"意义"匹配，不按位置 */
const HEADER_RULES = [
  ['code', /项目编码|清单编号|定额编号|^编码$/],
  ['name', /项目名称|^名称$/],
  ['desc', /项目特征|特征描述|规格型号/],
  ['unit', /计量单位|^单位$/],
  ['qty', /工程量|^数量$/],
  ['unitPrice', /综合单价|^单价$/],
  ['totalPrice', /综合合价|^合价$/]
]

/** 单行是否像表头（含至少2个表头关键词） */
function headerScore(cells) {
  const texts = cells.map(c => clean(c.s || c))
  let score = 0
  for (const [, re] of HEADER_RULES) {
    if (texts.some(t => t && re.test(t))) score++
  }
  return score
}

/**
 * 将 pdfjs 的 textContent.items 按 y 聚合成行，行内按 x 排序
 * items: [{ transform:[a,b,c,d,x,y], str }]
 */
export function pdfItemsToRows(items) {
  const rowMap = new Map()
  items.forEach(it => {
    if (!it.transform || typeof it.str !== 'string') return
    const x = it.transform[4]
    const y = it.transform[5]
    let key = null
    for (const k of rowMap.keys()) {
      if (Math.abs(k - y) < 3.5) { key = k; break }
    }
    if (key === null) { key = y; rowMap.set(key, []) }
    const s = it.str
    if (clean(s)) rowMap.get(key).push({ x, s, w: it.width || 0 })
  })
  return [...rowMap.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, cells]) => ({ y, cells: mergeFragments(cells.sort((a, b) => a.x - b.x)) }))
}

/**
 * 行内碎片合并：同一词被 pdfjs 拆成多段（如 "3"+"."+"868" -> "3.868"、"m"+"3" -> "m3"）。
 * 判据：相邻 cell 的渲染间隙 <3pt（用 item.width 精确计算），或 x 间距 <8pt 兜底。
 */
function mergeFragments(cells) {
  if (cells.length < 2) return cells
  const out = [cells[0]]
  for (let i = 1; i < cells.length; i++) {
    const prev = out[out.length - 1]
    const cur = cells[i]
    const gap = cur.x - (prev.x + (prev.w || 0)) // 渲染间隙
    if (gap < 3 || cur.x - prev.x < 8) {
      prev.s = prev.s + cur.s
      // 合并后宽度延伸
      prev.w = Math.max(prev.w || 0, cur.x + (cur.w || 0) - prev.x)
    } else {
      out.push(cur)
    }
  }
  return out.filter(c => clean(c.s))
}

/** 页眉续行片段是否可拼进工程名称（同列下一行的中文/字母片段，且不是表头/噪声） */
function isNameContinueCell(c) {
  const t = clean(c && c.s)
  if (!t) return false
  if (!/^[\u4e00-\u9fa5A-Za-z0-9（）()·\-]{1,24}$/.test(t)) return false
  if (/名称|金额|序号|编码|单价|合价|工程量|特征|计量|页|标段|盖章|签字|日期/.test(t)) return false
  return true
}

/** 从 allRows[i] 解析页眉「工程名称」，允许跨页/隔行按同列 x 拼接续行片段。
 *  页眉行之间常夹页码行（如「工程名称：…合同内增」/「第1页、共1页」/「减) 标段：」），
 *  仅看紧邻下一行会截断；本函数向后看若干行，按同列 x 续接，连续两行无续行即停。 */
export function parseNameLineAt(allRows, i) {
  const cells = allRows[i].cells || []
  let v = parseNameLine(cells, null)
  if (!v) return null
  const nameCell = cells.find(c => /工程名称/.test(clean(c.s)))
  let originX = nameCell ? nameCell.x : null
  if (originX === null) {
    // 封面页「工程名称」被 pdfjs 拆成单字（工/程/名/称：）+ 正文 cell 的老格式：
    // 以正文 cell 的 x 为续行锚点，避免误把下方 x≈38 的「投标总价」拼进项目名
    const labelEnd = cells.findIndex(c => /称[：:]?$/.test(clean(c.s)))
    const body = labelEnd >= 0 ? cells[labelEnd + 1] : null
    originX = body ? body.x : (cells.length ? cells[cells.length - 1].x : 46)
  }
  let lastCont = i
  for (let j = i + 1; j <= Math.min(allRows.length - 1, i + 4); j++) {
    const nextCells = allRows[j].cells || []
    const line = nextCells.map(c => clean(c.s)).join('').replace(/\s/g, '')
    if (!line || tableKind(line) || /工程名称/.test(line)) break
    // 封面页的「投标总价 /（小写）/（大写）/投标人/盖章」等不是名称续行
    if (/小写|大写|投标总价|招标控制价|投标人|招标人|盖章|签字|编制|复核|日期|造价咨询/.test(line)) break
    const cont = nextCells.find(c => Math.abs(c.x - originX) <= 12 && isNameContinueCell(c))
    if (cont) { v = clean(v + clean(cont.s)); lastCont = j; continue }
    if (j - lastCont >= 2) break
  }
  return v
}

/** 从所有行中提取工程名称（去掉页码尾巴） */
export function extractProjectName(allRows) {
  for (let i = 0; i < allRows.length; i++) {
    const v = parseNameLineAt(allRows, i)
    if (v) return v
  }
  return ''
}

/**
 * 【关键】从表头文字动态识别列的"顺序"（不硬编码坐标）
 * 表头文字常跨多行、与数据行有水平偏移，因此不用表头坐标切数据列，
 * 只用表头确定"列语义顺序"（如 ...单位、工程量、单价、合价）。
 * 返回 { order: ['code','name',...,'unit','qty','unitPrice','totalPrice'], anchors }
 */
export function detectColumns(allRows) {
  const headerCells = []
  for (let i = 0; i < allRows.length; i++) {
    if (headerScore(allRows[i].cells) >= 2) {
      for (let j = Math.max(0, i - 2); j <= Math.min(allRows.length - 1, i + 2); j++) {
        headerCells.push(...allRows[j].cells)
      }
    }
  }
  if (!headerCells.length) return null

  const anchors = []
  for (const [field, re] of HEADER_RULES) {
    let best = null
    for (const c of headerCells) {
      const t = clean(c.s)
      if (re.test(t) && (!best || c.x < best.x)) best = c
    }
    if (best) anchors.push({ field, x: best.x })
  }
  if (!anchors.length) return null
  anchors.sort((a, b) => a.x - b.x)
  const order = anchors.map(a => a.field)
  return { order, anchors }
}

/** 消除双层渲染 PDF 的重复文本（如 "ABCABC" -> "ABC"） */
function dedupeStr(s) {
  if (!s) return s
  const n = s.replace(/\s+/g, '')
  if (n.length >= 8 && n.length % 2 === 0) {
    const half = n.slice(0, n.length / 2)
    if (half === n.slice(n.length / 2)) return clean(half)
  }
  return s
}

/** 解析一行中的 "工程名称：X 标段：Y 第n页" -> X（无则 null）
 *  优先取含「工程名称」的 cell 自身文本（避免同行右侧的标段/页码列混入；
 *  PDF 页眉名称常跨行，如「工程名称：铅山城南新苑电梯层门漏水」+下一行同列「解决方案与报价」→ 拼接）
 * nextCells：下一行的 cells（可选，用于跨行续接） */
export function parseNameLine(cells, nextCells = null) {
  let v = ''
  const nameCell = cells.find(c => /工程名称/.test(clean(c.s)))
  if (nameCell) {
    const m = clean(nameCell.s).match(/工程名称[：:]?\s*(.+)$/)
    if (m) {
      v = clean(clean(m[1]).split(/标段|第\s*\d|共\s*\d|招标控制价|投标总价|小写|大写/)[0])
      // 跨行续接：同一列下一行的名称片段
      if (v && nextCells && nextCells.length) {
        const cont = nextCells.find(c => Math.abs(c.x - nameCell.x) <= 12 && isNameContinueCell(c))
        if (cont) v = clean(v + clean(cont.s))
      }
    }
  }
  if (!v) {
    // 兜底：整行拼接（工程名称与名称分属不同 cell 的老格式）
    const line = cells.map(c => c.s).join('')
    const m = line.match(/工程名称[：:]?\s*([\u4e00-\u9fa5A-Za-z0-9（）()#№·\-、,，.·\s]{2,60}?)(?=标段|第\s*\d|共\s*\d|招标控制价|投标总价|小写|大写|$)/)
    if (m) v = clean(m[1])
  }
  v = dedupeStr(clean(v)).replace(/^工程名称[：:]\s*/, '')
  // 表头行误匹配（"工程名称 第3期金额（元）"）与空值过滤
  if (!v || /金额|工程量|序号|计量|单价|合价|名称$|^第\s*\d+\s*期$/.test(v)) return null
  return v
}

/**
 * 表体名称行拼接：序号右侧 -> 金额左侧 的文本拼接为名称。
 * seqX: 序号列 x（排除序号列的纯数字 cell）；返回 '' 表示该行没有可识别名称。
 */
function joinNameRegion(cells, nameX, seqX = -1) {
  const sorted = [...cells].sort((a, b) => a.x - b.x)
  let name = ''
  for (const c of sorted) {
    if (c.x < nameX - 80) continue
    // 序号列的纯数字不参与拼接
    if (seqX >= 0 && c.x <= seqX + 15 && /^\d{1,3}$/.test(clean(c.s))) continue
    const t = clean(c.s)
    if (!t) continue
    // 金额/费用列即终止
    if (NUM_RE.test(t) && toNum(t) >= 1000) break
    if (/金额|其中|暂估|安全文明|规费|税金|暂列|小写|大写/.test(t)) break
    name += t
  }
  return clean(name)
}

/** 表头行判定：含至少 2 个表头词（序号/名称/金额/汇总内容/其中…） */
function isHeaderLikeRow(cells) {
  const words = ['序号', '名称', '金额', '汇总内容', '其中', '暂估价', '安全文明施工费', '规费', '工程量', '单价', '合价']
  const hit = cells.filter(c => words.some(w => clean(c.s).includes(w))).length
  return hit >= 2
}

/**
 * 从汇总表提取单项工程列表（语义规则1）
 * - "工程项目XX汇总表"且表头含"单项工程名称" -> 表体 = 单项工程列表
 * - "单项工程XX汇总表"且表头为"名称" -> 表体 = 单项工程（通常 1 个）
 * - 表头为"单位工程名称"/"工程名称"的汇总表 -> 表体是单位工程列表，不当单项
 */
export function extractSingleProjects(allRows) {
  const result = []
  for (let i = 0; i < allRows.length; i++) {
    const title = allRows[i].cells.map(c => c.s).join('').replace(/\s/g, '')
    if (!/汇总表/.test(title) || title.length > 30) continue
    const isProject = /工程项目/.test(title)
    const isSingle = /单项工程/.test(title)
    if (!isProject && !isSingle) continue

    // 标题后 12 行内找表头行（跳过"工程名称：X"信息行），确定名称列 x
    let nameX = null, seqX = -1, headerWord = ''
    for (let j = i + 1; j <= Math.min(allRows.length - 1, i + 12); j++) {
      const cells = allRows[j].cells
      if (!isHeaderLikeRow(cells)) continue
      const nc = cells.find(c => /名称$/.test(clean(c.s)))
      if (!nc) continue
      const t = clean(nc.s)
      if (/^(单位工程名称|工程名称)$/.test(t)) { nameX = null; break } // 单位工程列表，不当单项
      if (isProject && !/单项工程名称/.test(t)) { nameX = null; break }
      const sc = cells.find(c => /序号/.test(clean(c.s)))
      nameX = nc.x
      seqX = sc ? sc.x : -1
      headerWord = t
      break
    }
    if (nameX === null) return [] // 第一张单项汇总表装的是单位工程 -> 默认 1 个单项

    // 提取数据行名称（标题后 25 行内）
    for (let j = i + 1; j <= Math.min(allRows.length - 1, i + 25); j++) {
      const cells = allRows[j].cells
      const l = cells.map(c => c.s).join('').replace(/\s/g, '')
      if (!l) continue
      if (l === title) continue
      if (/汇总表$/.test(l) && l.length <= 30) break // 下一个表
      if (/^合计|^本页小计|^小计/.test(l)) break // 合计行 = 表体结束
      if (/注：|安全文明|规费|暂估|暂列|其中|盖章|签字|造价软件|扉|投标总价|招标控制价|法定代表人|编制时间/.test(l)) continue
      if (isHeaderLikeRow(cells)) continue // 表头行
      if (/工程名称/.test(l)) continue // 信息行

      // 数据行必须有序号（x 在名称列左侧的 1-2 位数字）
      const sorted = [...cells].sort((a, b) => a.x - b.x)
      const seq = sorted.find(c => /^\d{1,2}$/.test(clean(c.s)) && c.x < nameX - 5)
      if (!seq) continue
      let name = joinNameRegion(cells, nameX, seqX >= 0 ? seqX : (seq ? seq.x : -1))
      if (!name || !/[\u4e00-\u9fa5]/.test(name)) continue
      // 名称以"#"开头且行首有数字序号 -> 序号是名称一部分（如 "1#楼"）
      let finalName = name
      if (/^#/.test(finalName) && seq) finalName = clean(seq.s) + finalName
      if (finalName && finalName.length >= 2 && finalName.length <= 60 &&
          !/名称|金额|序号|小写|大写|元|合计|分部分项|措施|其他项目|规费|期金额/.test(finalName)) {
        if (!result.find(r => r.name === finalName)) {
          result.push({ name: finalName, code: clean(seq.s) })
        }
      }
    }
    if (result.length) break // 只处理第一张有效的单项汇总表
  }
  return result
}

/**
 * 提取单位工程名称锚点（用于无三列行命名单位工程）：
 * - "单位工程XX汇总表"表体（"汇总内容"列，如 江永：1.1视频监控…）
 * - "单项工程XX汇总表"且表头含"单位工程名称"（如 铅山：表体即单位工程列表）
 */
export function extractUnitTitles(allRows) {
  const titles = []
  for (let i = 0; i < allRows.length; i++) {
    const line = allRows[i].cells.map(c => c.s).join('').replace(/\s/g, '')
    if (!/汇总表/.test(line) || line.length > 30) continue
    const isUnitSheet = /单位工程/.test(line)
    let headerHasUnitName = false
    if (/单项工程/.test(line)) {
      for (let j = i + 1; j <= Math.min(allRows.length - 1, i + 6); j++) {
        if (allRows[j].cells.some(c => /单位工程名称/.test(clean(c.s)))) { headerHasUnitName = true; break }
        const l = allRows[j].cells.map(c => c.s).join('').replace(/\s/g, '')
        if (/汇总表$/.test(l) && l.length <= 30) break
      }
    }
    if (!isUnitSheet && !headerHasUnitName) continue

    for (let j = i + 1; j <= Math.min(allRows.length - 1, i + 45); j++) {
      const cells = allRows[j].cells
      const l = cells.map(c => c.s).join('').replace(/\s/g, '')
      if (/注：/.test(l)) break
      if (/汇总表$/.test(l) && l.length <= 30) break // 下一个表
      // 找最左的序号/编号 cell（1 / 1.1 / 1.1.2 等）
      const sorted = [...cells].sort((a, b) => a.x - b.x)
      const codeCell = sorted.find(c => /^\d+(\.\d+){0,2}$/.test(clean(c.s)))
      if (!codeCell) continue
      // 序号右侧 -> 金额左侧 的文本拼接为名称
      let name = joinNameRegion(sorted, codeCell.x + 1, codeCell.x)
      // 剥离序号前缀（"1.1视频监控" -> "视频监控"）
      name = name.replace(/^\d+(\.\d+)*[.、]?\s*/, '')
      if (!name || !/[\u4e00-\u9fa5]/.test(name)) continue
      if (/名称|金额|序号|合计|小计|暂估|其中|汇总|造价|软件|盖章|签字|暂列|规费|税金|措施|其他|小写|大写|元|标段|页|工程名称|分部分项|人工费|材料费|机械费|总造价|控制价|清单计价|排污|社会|公积金|临时设施|总造价|投标报价|期金额|单价|合价/.test(name)) continue
      if (!/^[\u4e00-\u9fa5]/.test(name)) continue // 锚点名须以中文开头
      if (name.length >= 3 && name.length <= 50 && !titles.find(t => t.name === name)) {
        titles.push({ code: clean(codeCell.s), name })
      }
    }
  }
  return titles
}

/** 表格标题类型识别（纯语义）。只认"独立成行的表标题"，不含注释 */
function tableKind(line) {
  const s = line.replace(/\s/g, '')
  if (/注：|说明：/.test(s)) return ''
  // "表—08"页脚表号（长度限制放行）
  if (/^表[-—－~－]0*8$/.test(s)) return 'bill'
  if (s.length < 6 || s.length > 40) return ''
  // 分部分项清单计价表（各软件变体：有/无"与"、"工程量/项目"）
  if (/分部分项.*(清单|计价)表/.test(s) || /分部分项工程.*计价表/.test(s)) return 'bill'
  // 单价/总价措施项目清单计价表：同样含六列，其数据行也是清单项（归入当前单位工程）
  if (/^(总价)?措施项目清单(与)?计价表$|^单价措施项目清单(与)?计价表$/.test(s)) return 'bill'
  // 汇总表分类
  if (/汇总表$/.test(s) && s.length <= 20) {
    if (/单项工程/.test(s)) return 'summarySingle'
    if (/单位工程/.test(s)) return 'summaryUnit'
    if (/工程项目/.test(s)) return 'summaryProject'
    return 'summary'
  }
  // 其他表格：必须是"XX表"结尾的独立标题
  if (/^(总价)?措施项目.*表$|^其他项目.*表$|^规费、税金.*表$|^主要材料.*表$|暂列金额.*表$|^综合单价分析表$|^综合单价分析.*表$|^单位工程.*分析表$|^工程量清单综合单价分析表$|^主要林木.*表$|^施工机具.*表$|^规费税金.*表$/.test(s)) return 'other'
  return ''
}

/**
 * 判断一行是否为"无三列行"（缺少 项目特征描述/计量单位/工程量 的行）。
 * 这类行 = 可折叠的分项工程/分部标题。
 * 名称区域用 detectColumns 的列锚点动态推导（不硬编码坐标），兜底用经验值。
 * 返回其名称（取"项目名称"列的中文，或项目编码），都没有则 null。
 */
function detectFoldRow(cells, colMeta) {
  // 有编码 => 是清单项，不是分项标题
  const hasCode = cells.some(c => isCodeLike(c.s))
  if (hasCode) return null
  const anchors = colMeta && colMeta.anchors ? colMeta.anchors : null
  const ax = (f, dflt) => {
    const a = anchors && anchors.find(a => a.field === f)
    return a ? a.x : dflt
  }
  const nameX = ax('name', 165)
  const unitX = ax('unit', 305)
  // 名称列区域：[nameX-120, min(名称+15, 单位列-10)]
  const nameHi = Math.min(nameX + 15, unitX - 10)
  // 名称列区域文本 cell 拼接（排除纯数字 cell 如序号）
  const nameCells = cells.filter(c =>
    c.x >= nameX - 120 && c.x <= Math.max(nameHi, nameX + 10) &&
    clean(c.s) && /[^0-9]/.test(clean(c.s)))
  const nm = nameCells.map(c => clean(c.s)).join('').replace(/\s/g, '')
  // 计量单位 cell
  const hasUnit = cells.some(c => UNIT_RE.test(clean(c.s)))
  // 工程量 cell（工程量列锚点附近）
  const qtyX = ax('qty', 365)
  const hasQty = cells.some(c => c.x >= qtyX - 30 && c.x <= qtyX + 60 && NUM_RE.test(clean(c.s)))
  // 三项俱全 => 清单项/明细行，不算分项
  if (hasUnit && hasQty) return null
  // 要求名称列有中文
  if (!nm || !/[\u4e00-\u9fa5]/.test(nm)) return null
  // 噪声行
  if (/项目名称|本页小计|合计|小计|序号|项目编码|计量单位|工程量|综合单价|综合合价|暂估|注：|本页|定额人工费|造价软件|金额|其中|规费|税金|暂列/.test(nm)) return null
  return { name: nm, code: '' }
}

/**
 * 主解析：基于语义的 PDF 清单解析
 */
/**
 * 从一条数据行按"语义"提取清单项字段。
 * 不依赖绝对坐标，而是利用：
 *  - 编码：行内最左侧的编码样式 cell
 *  - 单位：UNIT_RE 匹配的 cell
 *  - 末尾数值：从右往左 = 合价、单价、工程量（按 colOrder 决定哪些列存在）
 *  - 名称：编码右侧第一个中文短 cell
 *  - 特征：名称与单位之间的文本
 */
function parseBillRow(cells, colOrder) {
  const sorted = [...cells].sort((a, b) => a.x - b.x)
  // 编码 cell：最左侧像编码的
  let codeIdx = -1
  for (let i = 0; i < sorted.length; i++) {
    if (isCodeLike(sorted[i].s)) { codeIdx = i; break }
  }
  if (codeIdx < 0) return null
  const code = clean(sorted[codeIdx].s)

  // 单位 cell
  let unitIdx = -1
  let unit = ''
  for (let i = codeIdx + 1; i < sorted.length; i++) {
    if (UNIT_RE.test(clean(sorted[i].s))) { unitIdx = i; unit = clean(sorted[i].s); break }
  }

  // 数值 cells（在编码右侧、单位之后的纯数字）
  const nums = [] // {i, val, x}
  for (let i = codeIdx + 1; i < sorted.length; i++) {
    if (i === unitIdx) continue
    const t = clean(sorted[i].s)
    if (NUM_RE.test(t) && toNum(t) !== 0) nums.push({ i, val: toNum(t), x: sorted[i].x })
  }

  // 名称：编码右侧第一个中文短 cell
  let name = ''
  const afterCode = sorted.slice(codeIdx + 1, unitIdx > 0 ? unitIdx : sorted.length)
  for (const c of afterCode) {
    const t = clean(c.s)
    if (/[\u4e00-\u9fa5]/.test(t) && t.length <= 30 && !NUM_RE.test(t)) { name = t; break }
  }
  // 特征：名称之后、单位之前的文本拼接
  let desc = ''
  const nameCell = afterCode.find(c => clean(c.s) === name)
  if (nameCell) {
    const ni = sorted.indexOf(nameCell)
    const end = unitIdx > 0 ? unitIdx : sorted.length
    desc = sorted.slice(ni + 1, end).map(c => clean(c.s)).filter(Boolean).join(' ')
  } else {
    desc = afterCode.map(c => clean(c.s)).filter(Boolean).join(' ')
  }

  // 数值分配：colOrder 决定尾部有哪些数值列。默认 [qty, unitPrice, totalPrice]
  let qty = 0, unitPrice = 0, totalPrice = 0
  const tailCols = (colOrder || []).filter(f => ['qty', 'unitPrice', 'totalPrice'].includes(f))
  if (!tailCols.length) tailCols.push('qty', 'unitPrice', 'totalPrice')
  if (nums.length) {
    // 取最右侧的 N 个数值（N = 尾部列数），按 x 升序对应 colOrder
    const use = nums.slice(-tailCols.length)
    use.forEach((n, k) => {
      const field = tailCols[k]
      if (field === 'qty') qty = n.val
      else if (field === 'unitPrice') unitPrice = n.val
      else if (field === 'totalPrice') totalPrice = n.val
    })
    // 若只有2个数值且含合价，常见为 [单价,合价] -> qty 归1
    if (tailCols.length === 3 && nums.length === 2) qty = qty || 1
  }

  return { code, name, description: desc, unit, quantity: qty, unitPrice, totalPrice }
}

/** 名称规范化：去括号/空白，剥真正的序号前缀（"1.1"/"1、"式），保留"2#楼"等数字开头的名称 */
function normName(s) {
  return clean(s)
    .replace(/[（）()\s]/g, '')
    .replace(/^\d+(\.\d+)+[.、]?/, '')          // "1.1视频监控" -> "视频监控"
    .replace(/^\d+[.、](?=[\u4e00-\u9fa5])/, '') // "1、土方" -> "土方"（数字后须紧跟分隔符+中文）
}

export function parsePdfSemantic(allRows, fileName = '') {
  const projectName = extractProjectName(allRows)
  const singleProjectsRaw = extractSingleProjects(allRows)
  const unitTitles = extractUnitTitles(allRows)
  const colMeta = detectColumns(allRows)
  const colOrder = colMeta ? colMeta.order : []
  const normProj = normName(projectName || '')

  // 单项工程：无有效汇总表时默认 1 个
  const singles = singleProjectsRaw.length
    ? singleProjectsRaw
    : [{ name: projectName || fileName.replace(/\.(pdf|PDF)$/, '') || '工程', code: '' }]

  const singleObjs = singles.map(sp => ({ name: sp.name, code: sp.code || '', units: [] }))
  let currentSingle = singleObjs[0]

  let currentUnit = null    // 单位工程（表-08 块）
  let currentSection = null // 分项工程（无三列行，可折叠）
  let prevName = ''
  let lastNamedNode = null  // 最近创建/更新的命名节点（用于名称续行合并）
  let lastNamedRowIdx = -99 // 最近命名节点所在行号（限制续行合并距离）
  let lastNamedHasAmount = false // 最近命名的分部分项行是否带金额（带金额=完整标题行，其后短行是新标题而非续行）
  let inBill = false        // 是否处于清单表区域
  let everInBill = false    // 是否曾进入过清单表
  let pendingNewUnit = false // 新单位工程待命名（隔断后重新出现的清单表）
  let awaitingSingleName = false // 单项汇总表块首，等待"工程名称：X"行
  let singleNameDeadline = -1   // 单项名称行的消费窗口（行号上限）

  // 合价列锚点 x（用于"有金额"判断）
  const totAnchor = colMeta && colMeta.anchors ? colMeta.anchors.find(a => a.field === 'totalPrice') : null
  const totX = totAnchor ? totAnchor.x : 440

  const findSingle = (name) => {
    const nm = normName(name)
    let sp = singleObjs.find(s => normName(s.name) === nm)
    if (!sp) { sp = { name, code: '', units: [] }; singleObjs.push(sp) }
    return sp
  }
  const findOrCreateUnit = (name, code) => {
    const nm = normName(name)
    let u = currentSingle.units.find(x => x.name && normName(x.name) === nm)
    if (!u) { u = { name: name || projectName || '单位工程', code: code || '', sections: [] }; currentSingle.units.push(u) }
    return u
  }
  const ensureUnit = (name, code) => {
    if (!currentUnit || pendingNewUnit) {
      currentUnit = findOrCreateUnit(name || projectName || '', code || '')
      currentSection = null
      pendingNewUnit = false
      lastNamedNode = null
    }
    return currentUnit
  }
  const ensureSection = (name, code) => {
    if (!currentSection) {
      currentSection = { name: name || '', code: code || '', items: [] }
      currentUnit.sections.push(currentSection)
    }
    return currentSection
  }

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i]
    const cells = row.cells
    if (!cells.length) continue
    const fullLine = cells.map(c => c.s).join('').replace(/\s/g, '')

    // 1) 表格标题行
    const kind = tableKind(fullLine)
    if (kind) {
      if (kind === 'bill') {
        if (!inBill) pendingNewUnit = true // 隔断后重新出现 -> 新单位工程
        inBill = true
        everInBill = true
        awaitingSingleName = false
      } else if (kind === 'summarySingle') {
        inBill = false
        awaitingSingleName = true // 块首"工程名称：X"（非项目名时= 单项工程名）
        singleNameDeadline = i + 3
      } else {
        inBill = false
        awaitingSingleName = false
      }
      continue
    }
    // 单项名称行的消费窗口过期 -> 失效（防止误吸收远处的单位工程名称行）
    if (awaitingSingleName && i > singleNameDeadline) awaitingSingleName = false

    // 2) "工程名称：X 标段："信息行 —— 单位工程命名与单项切换的关键
    const nameVal = parseNameLineAt(allRows, i)
    if (nameVal) {
      if (awaitingSingleName) {
        awaitingSingleName = false
        const nm = normName(nameVal)
        if (nm && nm !== normProj) currentSingle = findSingle(nameVal)
      } else if (inBill) {
        // 清单表内的名称行（表-08 左上角"工程名称：X"）=> 该表所属的单位工程名
        // 每页重复出现的同名会被"同当前单位名"吸收；不同名即切换/新建单位工程
        const nm = normName(nameVal)
        if (nm && (!currentUnit || normName(currentUnit.name) !== nm)) {
          currentUnit = findOrCreateUnit(nameVal, '')
          currentSection = null
          pendingNewUnit = false
          lastNamedNode = null
          lastNamedRowIdx = -99
          prevName = ''
        }
      }
      continue
    }

    // 3) 只处理清单表区域内的数据行（★ 关键：隔离汇总表/材料表等非清单区域）
    if (!everInBill || !inBill) continue

    // 表头行 / 注释 / 小计 —— 跳过
    if (headerScore(cells) >= 2) continue
    if (/注：|本页小计|分部分项小计|分部分项合计|合计|小计|第\s*\d+\s*页|共\s*\d+\s*页|造价软件/.test(fullLine)
        && !cells.some(c => isCodeLike(c.s))) continue

    // 4) 数据行：有项目编码 => 清单项（归入当前分项工程）
    const codeCell = cells.find(c => isCodeLike(c.s))
    if (codeCell) {
      const item = parseBillRow(cells, colOrder)
      if (!item) continue
      ensureUnit(prevName || '', '')
      const sec = ensureSection(currentSection?.name || '', '')
      if (!item.name) item.name = prevName || item.description.slice(0, 40) || '未命名清单项'
      sec.items.push(item)
      prevName = ''
      continue
    }

    // 5) 无编码行：判断是否为"分项标题行"（无三列行）
    const fold = detectFoldRow(cells, colMeta)
    if (!fold || !fold.name) continue
    const nm = normName(fold.name)
    // 该行是否有金额（合价列锚点附近）—— 有金额通常是完整标题行，无金额多为跨行续行
    const hasAmount = cells.some(c => c.x >= totX - 30 && c.x <= totX + 45 && NUM_RE.test(clean(c.s)))

    // 名称续行：无金额 + 短名称(≤8字) + 上一个分部标题也非完整带金额行 + 紧邻(≤4行内) => 追加到该分部名称
    if (!hasAmount && fold.name.length <= 8 && lastNamedNode && !lastNamedHasAmount && i - lastNamedRowIdx <= 4 && inBill) {
      lastNamedRowIdx = i
      lastNamedNode.name += fold.name
      continue
    }

    // 电子标中：清单表内无编码/无三列的行 = 分部/分项工程标题行（如"视频监控""管理端设备"）
    // 一律作为分部分项（不再按汇总表锚点误判为单位工程）
    if (currentUnit) {
      // 同一单位工程内同名分部分项复用，否则新建
      const existSec = currentUnit.sections.find(s => s.name && normName(s.name) === nm)
      if (existSec) currentSection = existSec
      else {
        currentSection = { name: fold.name, code: fold.code || '', items: [] }
        currentUnit.sections.push(currentSection)
      }
      lastNamedNode = currentSection
      lastNamedRowIdx = i
      lastNamedHasAmount = hasAmount
    }
  }

  // 清理空节点
  for (const sp of singleObjs) {
    sp.units = sp.units.filter(u => u.sections && u.sections.some(s => s.items.length))
    sp.units.forEach(u => {
      u.sections = u.sections.filter(s => s.items.length)
      if (!u.name) u.name = projectName || '单位工程'
    })
  }

  return {
    fileName,
    source: 'pdf',
    projectName,
    singleProjects: singleObjs
  }
}

/**
 * ============ V2 语义解析器（6.7 起）============
 * 与旧版 parsePdfSemantic 的差异：
 *  - 清单行字段来自 L2 表格结构层（列模型 + 名称跨行合并），不再按 x 猜字段
 *  - 分部按 L3 国标编码前 6 位聚类（不再靠"无三列行"猜分部标题）
 *  - 费用项（措施/安全文明/规费税金，CS/AQSGF 等）单独归入"费用项目"分部
 *  - 每个清单项带 confidence（high/medium/low），供导入预览高亮 + 人工校正
 * 单项/单位工程的识别仍复用旧版的汇总表锚点逻辑（已验证单项/单位数量正确）。
 */
/** 标题噪声词：命中则整行不当作分部标题（表头/汇总/分页/费用行等） */
const HEADING_NOISE_RE = /(汇总表|计价表|本页小计|本页合计|分部分项小计|分部分项合计|合计|小计|注：|金额|序号|项目编码|项目名称|项目特征|计量单位|工程量|综合单价|综合合价|暂估价|造价软件|其中|定额人工|定额机械|安全文明|规费|税金|临时设施|社会保险|住房公积金|工程名称|标段|第\s*\d+\s*页|共\s*\d+\s*页|盖章|签字|编制|复核|日期|表[—\-－~－]\s*\d+)/

/** 标题名清洗：去空白、剥开头的「（一）/一、/1.1、」等层级编号 */
function cleanHeadingName(s) {
  return clean(s).replace(/\s/g, '')
    .replace(/^[（(][一二三四五六七八九十\d]+[）)]/, '')
    .replace(/^[一二三四五六七八九十]+[、.．]/, '')
    .replace(/^\d+(\.\d+)*[、.．](?=[\u4e00-\u9fa5A-Za-z])/, '')
}

/** 措施子分部标题的「编码标注」清洗：
 *  PDF 在措施子分部标题里插入 (编码：011702) / 脚手架工程(编码：011 + 701) /
 *  垂直运输(011703) / 安拆(编码：011705) 等编码标注，且常被拆到下一行。
 *  返回清洗后的文本；若整行只是编码标注残片（如「(编码：011702)」「701)」）返回 ''，
 *  供标题块与名称跨行合并跳过，避免编码错进项目名称。 */
function stripCodeNote(s) {
  let t = clean(s).replace(/\s/g, '')
  // 纯编码标注行 / 拆行残片
  if (/^\(?编码[:：]?\d{0,6}\)?$/.test(t) || /^\d{3,6}\)$/.test(t)) return ''
  // 名称内嵌的编码标注（含被拆行的半个标注，如「脚手架工程(编码：011」）
  t = t.replace(/\(?编码[:：]?\d{0,6}\)?$/, '').replace(/\(\d{3,6}\)$/, '')
  return t
}
/** 措施表号标签行（表S.1 / 表S.2 / 表S.3 等），不是分部名称 */
const TABLE_TAG_RE = /^表[A-Za-z]?\.?\d+$/
/** 措施项目（清单措施费）标题名：单价措施项目费 / 措施项目 / 技术措施项目 / XX单价措施项目费 等，
 *  识别到这类标题一律归入名为「措施项目」的一个分部分项（不再拆成多个分部） */
const MEASURE_HEADING_RE = /措施项目/
/** 国标措施项目分部编码（附录S）：011701 脚手架 / 011702 模板 / 011703 垂直运输 /
 *  011704 超高施工增加 / 011705 大型机械设备进出场及安拆 等 */
const MEASURE_CODE_RE = /^0117\d{2}$/

/** 措施费总标题单独成行且无金额/编码（如页末的「单价措施项目费」）→ 返回标题文字，否则 '' */
function standaloneMeasureLabel(cells, model) {
  if (!cells || !cells.length) return ''
  let text = ''
  for (const c of cells) {
    const s = clean(c.s)
    if (!s) continue
    if (TABLE_TAG_RE.test(s.replace(/\s/g, ''))) continue
    const nm = stripCodeNote(s)
    if (!nm) continue
    if (Math.abs(c.x - model.nameX) > 30) return ''
    text += nm
  }
  text = text.replace(/\s/g, '')
  if (!text || !MEASURE_HEADING_RE.test(text)) return ''
  if (!/^[\u4e00-\u9fa5A-Za-z（）()]+$/.test(text)) return ''
  return text
}

/**
 * 读取从 start 行开始的分部/单位工程标题「块」。PDF 中这类行没有编码(或只有2-4位分部码)、
 * 没有单位/工程量/特征，只有名称列文字和合价列金额；名称可能跨多行，金额甚至夹在名称片段之间
 * （如「（二）LED演播」/ 87419.68 /「室灯光与虚拟蓝」/「箱」= （二）LED演播室灯光与虚拟蓝箱）。
 * 返回 { end, headings: [{ name, code, amount }] }；不是标题块返回 null。
 */
function readHeadingBlock(allRows, start, model, opts = {}) {
  const tokens = []
  let end = start - 1
  for (let j = start; j <= Math.min(allRows.length - 1, start + 14); j++) {
    const cells = allRows[j].cells || []
    if (!cells.length) break
    if (model.dataRows.has(j)) break
    const full = cells.map(c => clean(c.s)).join('').replace(/\s/g, '')
    if (!full) break
    if (tableKind(full)) break
    if (headerScore(cells) >= 2) break
    if (/注：|本页小计|本页合计|分部分项小计|分部分项合计|合计|小计|第\s*\d+\s*页|共\s*\d+\s*页|造价软件/.test(full)) break
    if (parseNameLine(cells)) break
    const rowTokens = []
    let bad = false
    for (const c of cells) {
      const s = clean(c.s)
      if (!s) continue
      const x = c.x
      // 表号标签行（表S.1/表S.2）与编码标注残片（(编码：011702)/701)）：忽略，不结束块
      if (TABLE_TAG_RE.test(s.replace(/\s/g, '')) || stripCodeNote(s) === '') continue
      // 版面最左侧的纯数字序号列（如 49.6/51.6 列，远在编码列左侧）不是分部码，忽略该 cell
      if (/^\d{1,4}$/.test(s) && x < model.codeX - 16) continue
      // 编码列的分部码（2-6 位，含 03B 补充前缀、011702 措施子分部码）
      if (Math.abs(x - model.codeX) <= 22 && /^\d{2,6}[A-Za-z]{0,2}$/.test(s)) {
        rowTokens.push({ t: 'code', code: s, x }); continue
      }
      // 合价列金额
      if (isNumCell(s) && x >= model.totalX - 55 && x <= model.totalX + 40) {
        rowTokens.push({ t: 'amt', val: toNum(s), x }); continue
      }
      // 名称列文字（剥掉内嵌编码标注，如「脚手架工程(编码：011」→「脚手架工程」）
      const nm = stripCodeNote(s)
      if (Math.abs(x - model.nameX) <= 30 && nm && /[\u4e00-\u9fa5A-Za-z]/.test(nm) &&
          !isUnitCell(nm) && !HEADING_NOISE_RE.test(nm)) {
        rowTokens.push({ t: 'name', text: nm, x }); continue
      }
      // 其它任何 cell（单位/特征列/中间数值列/严格编码）→ 该块到此结束
      bad = true; break
    }
    if (bad) break
    if (!rowTokens.length) {
      // 整行都被忽略（纯编码标注/表号标签）→ 继续下一行，不结束块
      end = j
      continue
    }
    rowTokens.sort((a, b) => a.x - b.x)
    tokens.push(...rowTokens)
    end = j
  }
  if (end < start || !tokens.length) return null

  const amtCount = tokens.filter(t => t.t === 'amt').length
  const codeTokens = tokens.filter(t => t.t === 'code')
  const headings = []
  if (!amtCount) {
    if (!codeTokens.length) return null
    for (const tk of codeTokens) headings.push({ name: '', code: tk.code, amount: 0 })
    return { end, headings }
  }
  if (codeTokens.length) {
    // 编码+金额（铅山式 / 返乡措施子分部）：每个编码与其后最近的金额配对。
    // 名称按 PDF 顺序归属：遇到新 code 时重置名称累积（避免前一个总标题「单价措施项目费」
    // 串进子分部名），金额之后紧跟的名称片段（如「垂直运输(011703)」「安拆(编码：011705)」）
    // 回填到刚产出的标题；无 PDF 名称时仍由国标附录还原。
    let pendingCode = '', nameFrag = '', lastHeading = null
    for (const tk of tokens) {
      if (tk.t === 'code') { pendingCode = tk.code; nameFrag = ''; lastHeading = null }
      else if (tk.t === 'name') {
        if (pendingCode || !lastHeading) nameFrag += tk.text
        else lastHeading._afterAmt += tk.text
      } else if (tk.t === 'amt' && pendingCode) {
        lastHeading = { name: nameFrag, code: pendingCode, amount: tk.val, _afterAmt: '' }
        headings.push(lastHeading)
        pendingCode = ''; nameFrag = ''
      }
    }
    for (const h of headings) { h.name += h._afterAmt; delete h._afterAmt }
    return headings.length ? { end, headings } : null
  }
  // 名称+金额（江永式）：金额前的名称片段归该标题；最后一个金额之后的续行片段补到最后标题名
  // 例外：若金额前连续 >=4 个无金额名称行（如弋阳清标「拆除工程/9米宽沥青道路/…/步道二[¥]」），
  // 这些是逐行并列的独立分部名，而非一个被截断拆成多行的标题，故逐行建标题、金额归最后一个。
  let fragments = []
  for (const tk of tokens) {
    if (tk.t === 'name') { fragments.push(tk.text); continue }
    if (tk.t === 'amt') {
      if (fragments.length >= 4) {
        for (let k = 0; k < fragments.length; k++) {
          headings.push({ name: fragments[k], code: '', amount: k === fragments.length - 1 ? tk.val : 0, _sectionOnly: true })
        }
      } else {
        headings.push({ name: fragments.join(''), code: '', amount: tk.val })
      }
      fragments = []
    }
  }
  if (fragments.length && headings.length) headings[headings.length - 1].name += fragments.join('')

  // 续行回填：金额夹在名称中间时（如「铅山城南新苑电」「梯层门漏水解决」+金额「方案与报价」「整个项目」+金额），
  // 金额后的片段按上面的切分被归到下一个标题。若当前标题名是已知名称（项目名/单项工程名）的前缀，
  // 且下一标题以该已知名的剩余后缀开头 → 把这段续行挪回上一个标题
  const knownNames = (opts.knownNames || [])
    .map(s => clean(s).replace(/\s/g, '')).filter(s => s.length >= 4)
  for (let k = 0; k < headings.length - 1; k++) {
    const cur = cleanHeadingName(headings[k].name || '')
    if (!cur) continue
    for (const kn of knownNames) {
      if (kn.length > cur.length && kn.startsWith(cur)) {
        const rest = kn.slice(cur.length)
        const nxt = cleanHeadingName(headings[k + 1].name || '')
        if (rest && nxt.startsWith(rest)) {
          headings[k].name = kn
          headings[k + 1].name = nxt.slice(rest.length)
        }
      }
    }
  }

  // 层级标签行：「单项工程 / 单位工程 / 分部分项工程」单独成行（带金额）不是分部名，丢弃标签本身
  const LEVEL_LABEL_RE = /^(单项工程|单位工程|分部分项工程|分部分项)[：:]?$/
  const merged = []
  for (const h of headings) {
    const nm = cleanHeadingName(h.name || '')
    if (LEVEL_LABEL_RE.test(nm)) continue
    h.name = nm
    merged.push(h)
  }
  const valid = merged.filter(h => h.name.length >= 1)
  return valid.length ? { end, headings: valid } : null
}

export function parsePdfSemanticV2(allRows, fileName = '') {
  const projectName = extractProjectName(allRows)
  const model = buildTableModel(allRows)
  const normProj = normName(projectName || '')
  // 定额计价表（表-01 工程预结算表）：与清单计价并存，定额行单独走工程>单位工程>章节>定额项
  const quotaModel = buildQuotaModel(allRows)
  const quotaResult = quotaModel ? parseQuotaSections(allRows, projectName) : null

  // 单项工程：复用旧版汇总表提取，失败则默认 1 个
  const singlesRaw = extractSingleProjects(allRows)
  const singles = singlesRaw.length
    ? singlesRaw
    : [{ name: projectName || fileName.replace(/\.(pdf|PDF)$/, '') || '工程', code: '' }]
  const singleObjs = singles.map(sp => ({ name: sp.name, code: sp.code || '', units: [] }))
  let currentSingle = singleObjs[0]

  // 单位工程名称锚点（来自"单位工程汇总表"）：
  // 江永式 PDF 的「单位工程名 + 总价」标题行无编码，需用它判定"这行是单位工程而不是分部"
  const unitTitleNorms = new Set(
    extractUnitTitles(allRows).map(t => normName(t.name)).filter(Boolean)
  )
  // 单项工程名锚点：PDF 层级行「单项工程：<名>」的名称与项目名/单项名相同，应按单位工程锚点处理
  const singleNameNorms = new Set(singleObjs.map(s => normName(s.name)).filter(Boolean))

  // 单位工程状态机（表标题切换 + 工程名称行锚点 + 标题行）
  let currentUnit = null
  let currentSection = null
  let inBill = false
  let everInBill = false
  let pendingNewUnit = false
  let awaitingSingleName = false
  let singleNameDeadline = -1
  let hseq = 0

  const findSingle = (name) => {
    const nm = normName(name)
    let sp = singleObjs.find(s => normName(s.name) === nm)
    if (!sp) { sp = { name, code: '', units: [] }; singleObjs.push(sp) }
    return sp
  }
  const newUnit = (name, code) => ({
    name: name || projectName || '单位工程',
    code: code || '',
    _list: [], _map: new Map(), _fromHeading: false,
    _lastSec: null, _pendingSup: [], _measureSec: null
  })
  const findOrCreateUnit = (name, code) => {
    const nm = normName(name || '')
    let u = nm ? currentSingle.units.find(x => x.name && normName(x.name) === nm) : null
    if (!u) {
      u = newUnit(name, code)
      currentSingle.units.push(u)
    }
    return u
  }
  const ensureUnit = (name) => {
    if (!currentUnit || pendingNewUnit) {
      currentUnit = findOrCreateUnit(name || '', '')
      currentSection = null
      pendingNewUnit = false
    }
    return currentUnit
  }
  /** 显式分部（PDF 标题行）：严格按 PDF 出现顺序新建，不按编码重排、不合并同名 */
  const openExplicitSection = (unit, name, code) => {
    const sec = { name: name || '', code: code || '', items: [], _explicit: true, _horder: ++hseq }
    unit._list.push(sec)
    currentSection = sec
    return sec
  }
  /** 单位工程标题下直接跟清单项（PDF 无子分部）→ 以单位工程名作为分部名 */
  const openImplicitUnitSection = (unit) => {
    let sec = unit._map.get('UNIT')
    if (!sec) {
      sec = { name: unit.name || '', code: '', items: [], _explicit: true, _horder: ++hseq }
      unit._map.set('UNIT', sec)
      unit._list.push(sec)
    }
    currentSection = sec
    return sec
  }
  /** 措施项目分部分项：同一单位工程只建一个，名称统一「措施项目」（多条措施标题合并到它） */
  const getOrCreateMeasureSec = (unit) => {
    let sec = unit._measureSec
    if (!sec) {
      sec = { name: '措施项目', code: '', items: [], _explicit: true, _horder: ++hseq, _isMeasure: true }
      unit._list.push(sec)
      unit._measureSec = sec
    }
    currentSection = sec
    return sec
  }
  /** 措施项目下的子分部：措施表里没有「计价单位」的标题行（如 011702 混凝土模板及支架(撑)） */
  const openMeasureSubSection = (unit, name, code) => {
    const parent = getOrCreateMeasureSec(unit)
    const sec = {
      name: name || '', code: code || '', items: [], _explicit: true, _horder: ++hseq,
      _isMeasureChild: true, _measureParent: parent
    }
    unit._list.push(sec)
    currentSection = sec
    return sec
  }

  /** 处理标题行：单位工程切换 or 新建分部 */
  const handleHeading = (h) => {
    const rawCodeName = h.code ? (h.name || codePrefixName(h.code) || h.code) : cleanHeadingName(h.name || '')
    // 措施项目：识别到「单价措施项目费 / 措施项目 / 技术措施项目 / XX单价措施项目费」等标题，
    // 统统归入名为「措施项目」的一个分部分项（同一单位工程多条措施标题合并到同一分部）
    if (MEASURE_HEADING_RE.test(rawCodeName)) {
      if (!currentUnit) { currentUnit = findOrCreateUnit(projectName || '', ''); pendingNewUnit = false }
      getOrCreateMeasureSec(currentUnit)
      return
    }
    if (h.code) {
      // 编码+金额标题：优先用 PDF 原文名称（如返乡措施子分部「消防抗震支架」、
      // 「混凝土模板及支架(撑)」），仅当 PDF 无名称时（铅山式 4 位码）按国标附录还原
      const nm = rawCodeName
      if (!currentUnit) { currentUnit = findOrCreateUnit(projectName || '', ''); pendingNewUnit = false }
      // 措施表里的无「计价单位」标题行（国标措施码 0117xx + 名称 + 金额，如 011702 混凝土模板及支架(撑)、
      // 011701 脚手架工程、011703 垂直运输）→ 作为「措施项目」分部的子分部
      if (MEASURE_CODE_RE.test(h.code)) {
        openMeasureSubSection(currentUnit, nm, h.code)
        return
      }
      openExplicitSection(currentUnit, nm, h.code)
      return
    }
    const rawName = cleanHeadingName(h.name || '')
    if (!rawName) return
    const nm = normName(rawName)
    // 连续并列名称块拆出的标题只作分部，不触发单位工程切换（避免汇总表分部明细混入单位名时误切）
    if (h._sectionOnly) {
      if (!currentUnit) { currentUnit = findOrCreateUnit(projectName || '', ''); pendingNewUnit = false }
      openExplicitSection(currentUnit, rawName, '')
      return
    }
    const sameAsUnit = currentUnit && normName(currentUnit.name) === nm
    // 命中单位工程汇总表名单、且不是"单位内同名分部"（如篮球馆单位内还有「篮球馆」分部）→ 切换单位工程
    if (unitTitleNorms.has(nm) && !sameAsUnit) {
      currentUnit = findOrCreateUnit(rawName, '')
      currentUnit._fromHeading = true
      currentSection = null
      pendingNewUnit = false
      return
    }
    // 名称 == 项目名 / 单项工程名（PDF 层级行「单项工程：<名>」）→ 单位工程锚点，不当成新分部
    if ((nm === normProj || singleNameNorms.has(nm)) && !sameAsUnit) {
      currentUnit = findOrCreateUnit(rawName, '')
      currentUnit._fromHeading = true
      currentSection = null
      pendingNewUnit = false
      return
    }
    if (!currentUnit) { currentUnit = findOrCreateUnit(projectName || '', ''); pendingNewUnit = false }
    openExplicitSection(currentUnit, rawName, '')
  }

  /** 清单项落库结构（补 confidence） */
  const shapeItem = (item) => {
    const codeInfo = classifyCode(item.code, item.supplementByContext)
    // 置信度：名称缺失/纯数字/明显是特征串 → low；
    // 补充清单编码按用户规则（编码列 + 名称/单位/项目特征三要素）确定性识别 → high；
    // 仅其他非标码/9位旧码 → medium 待核对。
    let confidence = 'high'
    if (!item.name || item.name.length < 2 || /^\d+$/.test(item.name)) confidence = 'low'
    else if (codeInfo.type === 'other' || codeInfo.type === 'standard9') confidence = 'medium'
    return {
      code: item.code,
      name: item.name,
      description: item.description || '',
      unit: item.unit || '',
      quantity: Number(item.quantity) || 0,
      unitPrice: Number(item.unitPrice) || 0,
      totalPrice: Number(item.totalPrice) || 0,
      confidence
    }
  }

  /** 归并清单项：有显式分部时进当前分部；否则按编码前缀聚类兜底（无分部标题行的 PDF） */
  const addItem = (item) => {
    const codeInfo = classifyCode(item.code, item.supplementByContext)
    const unit = ensureUnit('')
    let sec = currentSection
    if (!sec) {
      if (unit._fromHeading) {
        sec = openImplicitUnitSection(unit)
      } else {
        const fee = isFeeItem(item.code, item.name)
        // 补充清单项不单独成分部：按 PDF 位置归入最近一个普通清单项所在的分部
        // （无分部标题行的 PDF，补充项散落在各分部中间，如信州 01B001 混凝土高层加价 位于 现浇混凝土板 之后）
        if (codeInfo.type === 'supplement' && !fee) {
          if (unit._lastSec) {
            unit._lastSec.items.push(shapeItem(item))
            return
          }
          // 之前还没有普通项确立分部（补充项在单位工程最前）→ 暂存，等下一个普通项建好分部后补入
          unit._pendingSup.push(item)
          return
        }
        const secKey = fee ? 'FEE' : codeInfo.sectionKey
        let secName = fee ? '费用项目' : (codeInfo.sectionName || '')
        // 分部名兜底：国标映射缺失时用清单项名/附录名
        if (!secName) secName = codeInfo.appendixName || codeInfo.professionName || item.name || '分部分项工程'
        const key = 'F:' + secKey
        sec = unit._map.get(key)
        if (!sec) {
          sec = { name: secName, code: codeInfo.section || '', items: [], _explicit: false, _fallbackKey: secKey, _horder: 0 }
          unit._map.set(key, sec)
          unit._list.push(sec)
        }
        if (!fee) {
          unit._lastSec = sec
          if (unit._pendingSup.length) {
            for (const p of unit._pendingSup) sec.items.push(shapeItem(p))
            unit._pendingSup = []
          }
        }
      }
    }
    sec.items.push(shapeItem(item))
  }

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i]
    const cells = row.cells || []
    if (!cells.length) continue
    // 定额表数据行已由定额分支消费，清单识别跳过，避免 A11-41 等被误判为补充码重复计数
    if (quotaResult && quotaResult.dataRows.has(i)) continue
    const fullLine = cells.map(c => c.s).join('').replace(/\s/g, '')

    // 1) 表标题
    const kind = tableKind(fullLine)
    if (kind) {
      if (kind === 'bill') {
        if (!inBill) pendingNewUnit = true
        inBill = true
        everInBill = true
        awaitingSingleName = false
      } else if (kind === 'summarySingle') {
        inBill = false
        awaitingSingleName = true
        singleNameDeadline = i + 3
      } else {
        inBill = false
        awaitingSingleName = false
      }
      continue
    }
    if (awaitingSingleName && i > singleNameDeadline) awaitingSingleName = false

    // 2) 工程名称信息行 → 单位工程命名 / 单项切换
    const nameVal = parseNameLineAt(allRows, i)
    if (nameVal) {
      if (awaitingSingleName) {
        awaitingSingleName = false
        const nm = normName(nameVal)
        if (nm && nm !== normProj) currentSingle = findSingle(nameVal)
      } else if (inBill) {
        const nm = normName(nameVal)
        // 与项目名相同的重复页眉（如江永每页都是「工程名称：项目名」）不切换单位工程，
        // 单位工程由「单位工程名 + 总价」标题行识别
        if (nm && nm !== normProj && (!currentUnit || normName(currentUnit.name) !== nm)) {
          currentUnit = findOrCreateUnit(nameVal, '')
          currentUnit._fromHeading = false
          currentSection = null
          pendingNewUnit = false
        }
      }
      continue
    }

    // 3) 仅清单表区域的数据行
    if (!everInBill || !inBill) continue
    // 表头/合计/注释行跳过
    if (headerScore(cells) >= 2) continue
    if (/注：|本页小计|分部分项小计|分部分项合计|合计|小计|第\s*\d+\s*页|共\s*\d+\s*页|造价软件/.test(fullLine)
        && !cells.some(c => isCodeLike(c.s))) continue

    // 4) L2 数据行 → 清单项
    if (!model) continue
    if (model.dataRows.has(i)) {
      const item = parseRowCells(allRows, i, model)
      if (item && item.code) addItem(item)
      continue
    }

    // 5) 分部/单位工程标题块（PDF 真实层级：名称+金额 或 分部码+金额）
    //    先处理措施费总标题单独成行（如页末的「单价措施项目费」无金额行）
    const measureLabel = standaloneMeasureLabel(cells, model)
    if (measureLabel) {
      handleHeading({ name: measureLabel, code: '', amount: 0 })
      continue
    }
    const block = readHeadingBlock(allRows, i, model, {
      knownNames: [projectName, ...singleObjs.map(sp => sp.name)]
    })
    if (block && block.headings.length) {
      for (const h of block.headings) handleHeading(h)
      i = block.end // 块内其余行已消费
      continue
    }
  }

  // 装配输出：单位工程内分部顺序
  //  - 有 PDF 标题行的单位工程：严格按 PDF 出现顺序，不重排、不合并同名
  //  - 无标题行的 PDF（新点等）：按编码前缀聚类的兜底分部，按编码序排列
  for (const sp of singleObjs) {
    for (const u of sp.units) {
      const list = u._list || []
      // 兜底：整个单位工程只有补充项（前面没有普通项确立分部）→ 仍按补充码归类建分部，避免丢项
      if (u._pendingSup && u._pendingSup.length) {
        const c0 = classifyCode(u._pendingSup[0].code, u._pendingSup[0].supplementByContext)
        const pKey = 'F:PENDING-SUP'
        let pSec = u._map.get(pKey)
        if (!pSec) {
          pSec = { name: c0.sectionName || '补充项目', code: '', items: [], _explicit: false, _fallbackKey: c0.sectionKey, _horder: 0 }
          u._map.set(pKey, pSec)
          u._list.push(pSec)
        }
        for (const p of u._pendingSup) pSec.items.push(shapeItem(p))
        u._pendingSup = []
      }
      // 兜底分部：同一显示名合并（如多个 01xxxx 都回退到「混凝土及钢筋混凝土工程」）
      const fbMap = new Map()
      for (const s of list) {
        if (s._explicit) continue
        const key = s.name || s._fallbackKey || ''
        if (!fbMap.has(key)) fbMap.set(key, { name: s.name, code: s.code, items: [], _fallbackKey: s._fallbackKey })
        fbMap.get(key).items.push(...s.items)
      }
      const fallback = [...fbMap.values()]
        .sort((a, b) => sectionSortKey(a._fallbackKey || '').localeCompare(sectionSortKey(b._fallbackKey || '')))
      const explicit = list.filter(s => s._explicit).sort((a, b) => a._horder - b._horder)
      const ordered = [...fallback, ...explicit]
      delete u._list; delete u._map; delete u._fromHeading; delete u._lastSec; delete u._pendingSup; delete u._measureSec
      // 措施项目：父分部（isMeasure）即使自身没有清单项，只要下面有子分部（subOfMeasure）就保留；
      // 子分部为「措施表里没有计价单位的标题行」，在最终数据结构中以 parentId 关联父分部
      const hasMeasureChild = (sec) => ordered.some(x => x._measureParent === sec && x.items.length)
      const sections = []
      for (const s of ordered) {
        if (s._isMeasure) {
          if (!s.items.length && !hasMeasureChild(s)) continue
          sections.push({ name: '措施项目', code: '', items: s.items, isMeasure: true })
        } else if (s._isMeasureChild) {
          if (!s.items.length) continue
          sections.push({ name: s.name, code: s.code || '', items: s.items, subOfMeasure: true })
        } else {
          if (!s.items.length) continue
          sections.push({ name: s.name, code: s.code || '', items: s.items })
        }
      }
      u.sections = sections
      // 单位工程没有分部分项或只有一个分部分项时：分部分项无名称则跟随项目名称
      if (u.sections.length && !clean(u.name)) u.name = projectName || '单位工程'
      if (u.sections.length <= 1 && u.sections[0] && !clean(u.sections[0].name)) {
        u.sections[0].name = clean(projectName) || u.name || '分部分项工程'
      }
    }
    sp.units = sp.units.filter(u => u.sections && u.sections.length)
  }

  const singleProjects = singleObjs.filter(sp => sp.units.length)
  // 合并定额计价树：定额部分单独作为一个单项工程，层级为 工程>单位工程>章节>定额项
  if (quotaResult && quotaResult.singleProjects.length) {
    for (const qsp of quotaResult.singleProjects) {
      qsp.name = (projectName || qsp.name) + '（定额计价）'
      singleProjects.push(qsp)
    }
  }
  return {
    fileName,
    source: 'pdf',
    engine: 'v2',
    projectName,
    singleProjects
  }
}

/** 兼容旧接口（内部改用语义解析的占位；新流程请用 parsePdfSemantic） */
export function parsePdfRows(rows, unitTitles = [], fileName = '') {
  return parsePdfSemantic(rows, fileName)
}
export function parsePdfText(text, fileName = '') {
  return { fileName, source: 'pdf', projectName: '', singleProjects: [] }
}

/** 表头识别（Excel 用，返回列索引映射） */
function detectHeader(cells) {
  const h = { code: -1, name: -1, desc: -1, unit: -1, qty: -1, unitPrice: -1, totalPrice: -1 }
  cells.forEach((cell, i) => {
    const c = clean(cell)
    if (!c) return
    for (const [field, re] of HEADER_RULES) {
      if (h[field] < 0 && re.test(c)) { h[field] = i; return }
    }
  })
  const found = Object.values(h).filter(v => v >= 0).length
  return found >= 3 ? h : null
}

/** 判断单位工程分隔行 "一、安防监控" / "1.1 视频监控" */
function detectDivision(row) {
  const text = row.map(clean).filter(Boolean).join(' ')
  if (!text || text.length > 80) return null
  const m = text.match(/^([一二三四五六七八九十\d]+(?:\.[\d]+)*)[.、\s]*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9（）()·\-\s]{2,40})$/)
  if (m && !/小计|合计|总计|暂估|人工费|材料费|机械费/.test(m[2])) {
    return { code: m[1], name: m[2].trim() }
  }
  return null
}

/** 解析 Excel 工作簿 */
export function parseExcel(arrayBuffer, fileName = '') {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true })
  const singleObjs = []
  let projectName = ''

  const firstSheet = wb.Sheets[wb.SheetNames[0]]
  const firstRows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '' })
  for (const row of firstRows.slice(0, 10)) {
    const m = row.map(clean).join(' ').match(/工程名称[：:]\s*([\u4e00-\u9fa5A-Za-z0-9（）()·\-\s]{3,50})/)
    if (m) { projectName = clean(m[1]); break }
  }

  const makeSingle = (name) => {
    let sp = singleObjs.find(s => s.name === name)
    if (!sp) { sp = { name, code: '', units: [] }; singleObjs.push(sp) }
    return sp
  }
  let currentSingle = makeSingle(projectName || fileName.replace(/\.(xlsx|xls|csv)$/i, '') || '工程')
  let currentUnit = null

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName]
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
    if (!rows.length) continue
    let header = null, dataStart = 0
    for (let h = 0; h < Math.min(8, rows.length); h++) {
      const d = detectHeader(rows[h])
      if (d) { header = d; dataStart = h + 1; break }
    }
    // sheet 名作为单位工程
    currentUnit = { name: /sheet\d?/i.test(sheetName) ? '' : sheetName.slice(0, 60), code: '', items: [] }
    if (currentUnit.name) currentSingle.units.push(currentUnit)

    for (let i = dataStart; i < rows.length; i++) {
      const cells = rows[i].map(clean)
      const joined = cells.join(' ')
      if (!joined) continue
      const code = header && header.code >= 0 ? cells[header.code] : cells.find(c => CODE_RE.test(c))
      if (code && CODE_RE.test(code)) {
        if (!currentUnit) { currentUnit = { name: '分部分项工程', code: '', items: [] }; currentSingle.units.push(currentUnit) }
        currentUnit.items.push({
          code,
          name: header && header.name >= 0 ? cells[header.name] : (cells[header ? header.code + 1 : 1] || ''),
          description: header && header.desc >= 0 ? cells[header.desc] : '',
          unit: header && header.unit >= 0 ? cells[header.unit] : '',
          quantity: header && header.qty >= 0 ? toNum(cells[header.qty]) : 0,
          unitPrice: header && header.unitPrice >= 0 ? toNum(cells[header.unitPrice]) : 0,
          totalPrice: header && header.totalPrice >= 0 ? toNum(cells[header.totalPrice]) : 0
        })
        continue
      }
      // 单位工程分隔行
      const nonEmpty = cells.filter(Boolean)
      const div = detectDivision(nonEmpty)
      if (div && nonEmpty.length <= 4) {
        currentUnit = { name: div.name, code: div.code, items: [] }
        currentSingle.units.push(currentUnit)
      }
    }
  }

  return {
    fileName,
    source: 'excel',
    projectName: projectName || fileName.replace(/\.(xlsx|xls|csv)$/i, ''),
    singleProjects: singleObjs.map(sp => ({ ...sp, units: sp.units.filter(u => u.items.length) }))
  }
}

/** 解析 XML 招标文件/工程量清单（通用 + 广联达风格） */
export function parseXml(text, fileName = '') {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('XML 格式错误')

  // 江西电子标书（清单计价文件交换标准 V3.x，广联达等导出）：专用解析
  const rootEl = doc.documentElement || (doc.getElementsByTagName ? doc.getElementsByTagName('*')[0] : null)
  const rootName = rootEl ? (rootEl.localName || rootEl.nodeName || '') : ''
  if (rootName === '清单计价文件' ||
      (doc.getElementsByTagName && doc.getElementsByTagName('总工程').length && doc.getElementsByTagName('单项工程').length)) {
    return parseJxListXml(doc, fileName)
  }

  let projectName = ''
  const singleObjs = []
  let currentSingle = null
  let currentUnit = null

  // 字段名统一识别（支持中文标签、英文标签、属性）
  const readField = (el, names) => {
    for (const n of names) {
      const child = [...el.children].find(c => c.localName === n || c.nodeName === n)
      if (child && clean(child.textContent)) return clean(child.textContent)
      if (el.hasAttribute(n)) return clean(el.getAttribute(n))
    }
    return ''
  }
  const F = {
    code: ['项目编码', '清单编码', '编码', 'Code', 'code', 'ItemCode'],
    name: ['项目名称', '名称', 'Name', 'name', 'ItemName'],
    desc: ['项目特征描述', '项目特征', '特征描述', 'Description', 'description'],
    unit: ['计量单位', '单位', 'Unit', 'unit'],
    qty: ['工程量', '数量', 'Quantity', 'qty'],
    unitPrice: ['综合单价', '单价', 'UnitPrice', 'unitPrice'],
    totalPrice: ['综合合价', '合价', '金额', 'TotalPrice', 'totalPrice']
  }

  // 工程名
  const nameEl = [...doc.querySelectorAll('*')].find(e => /^(工程名称|项目名称|ProjectName)$/.test(e.localName) && clean(e.textContent))
  if (nameEl) projectName = clean(nameEl.textContent)

  // 遍历所有元素，识别层级容器
  const isSingle = el => /单项工程|singleproject|SingleProject/i.test(el.localName)
  const isUnit = el => /单位工程|unitroject|unitproject|单位工程清单/i.test(el.localName) || /UnitProject/i.test(el.localName)
  const isItem = el => /清单项目|清单项|分部分项|项目清单|item/i.test(el.localName)

  const all = [...doc.querySelectorAll('*')]
  // 单项工程
  const singles = all.filter(isSingle)
  if (singles.length) {
    singles.forEach(sp => {
      const spName = readField(sp, F.name) || clean(sp.getAttribute('名称') || sp.getAttribute('name')) || '单项工程'
      currentSingle = { name: spName, code: readField(sp, F.code), units: [] }
      singleObjs.push(currentSingle)
      // 该单项工程下的单位工程
      const units = [...sp.querySelectorAll('*')].filter(isUnit)
      units.forEach(u => {
        const uName = readField(u, F.name) || clean(u.getAttribute('名称') || u.getAttribute('name')) || '单位工程'
        currentUnit = { name: uName, code: readField(u, F.code), items: [] }
        currentSingle.units.push(currentUnit)
        ;[...u.querySelectorAll('*')].filter(isItem).forEach(it => pushItem(it))
      })
    })
  }

  // 如果没有单项工程标签，找单位工程
  if (!singleObjs.length) {
    const units = all.filter(isUnit)
    if (units.length) {
      currentSingle = { name: projectName || fileName.replace(/\.xml$/i, '') || '工程', code: '', units: [] }
      singleObjs.push(currentSingle)
      units.forEach(u => {
        const uName = readField(u, F.name) || clean(u.getAttribute('名称') || u.getAttribute('name')) || '单位工程'
        currentUnit = { name: uName, code: readField(u, F.code), items: [] }
        currentSingle.units.push(currentUnit)
        ;[...u.querySelectorAll('*')].filter(isItem).forEach(it => pushItem(it))
      })
    }
  }

  // 兜底：找所有含项目编码的元素
  function pushItem(el) {
    const code = readField(el, F.code)
    if (!isCode(code)) {
      // 子元素里找编码
      const sub = [...el.querySelectorAll('*')].find(c => isCode(clean(c.textContent)))
      if (!sub) return
    }
    currentUnit.items.push({
      code: readField(el, F.code) || (([...el.querySelectorAll('*')].find(c => isCode(clean(c.textContent))) || {}).textContent || ''),
      name: readField(el, F.name),
      description: readField(el, F.desc),
      unit: readField(el, F.unit),
      quantity: toNum(readField(el, F.qty)),
      unitPrice: toNum(readField(el, F.unitPrice)),
      totalPrice: toNum(readField(el, F.totalPrice))
    })
  }
  function pushItemStandalone(el) {
    const code = readField(el, F.code) || (([...el.querySelectorAll('*')].find(c => isCode(clean(c.textContent))) || {}).textContent || '')
    if (!isCode(code)) return
    if (!currentUnit) {
      currentSingle = currentSingle || { name: projectName || '工程', code: '', units: [] }
      if (!singleObjs.includes(currentSingle)) singleObjs.push(currentSingle)
      currentUnit = { name: '分部分项工程', code: '', items: [] }
      currentSingle.units.push(currentUnit)
    }
    currentUnit.items.push({
      code, name: readField(el, F.name), description: readField(el, F.desc),
      unit: readField(el, F.unit), quantity: toNum(readField(el, F.qty)),
      unitPrice: toNum(readField(el, F.unitPrice)), totalPrice: toNum(readField(el, F.totalPrice))
    })
  }

  if (!singleObjs.length || !singleObjs.some(s => s.units.some(u => u.items.length))) {
    // 完全兜底：扫描所有元素，凡含项目编码子节点的作为清单项
    singleObjs.length = 0
    currentSingle = { name: projectName || fileName.replace(/\.xml$/i, '') || '工程', code: '', units: [] }
    singleObjs.push(currentSingle)
    currentUnit = null
    all.forEach(el => {
      const code = readField(el, F.code)
      const codeChild = [...el.children].find(c => isCode(clean(c.textContent)))
      if (isCode(code) || codeChild) pushItemStandalone(el)
    })
  }

  return {
    fileName,
    source: 'xml',
    projectName: projectName || fileName.replace(/\.xml$/i, ''),
    singleProjects: singleObjs.map(sp => ({ ...sp, units: sp.units.filter(u => u.items.length) }))
  }
}

/**
 * 解析《江西省清单计价文件交换标准》（V3.x，广联达计价软件等导出）。
 * 结构：清单计价文件 → 工程描述/基本信息@项目名称；总工程 → 单项工程(名称) → 单位工程(名称)
 *       → 分部分项工程量清单 → 清单子目（项目编码/项目名称/项目特征/计量单位/工程数量/综合单价/综合合价）
 *       → 措施项目清单 → 措施子目（字段同上）
 */
/**
 * 江西清单计价标准（GB50500-2013 专业代码）分部名称映射：
 * XML 里的 <节 编码="0101"/> 只有编码没有名称，按标准分部编码还原中文名称。
 */
const JX_SECTION_NAMES = {
  // 房屋建筑与装饰（01）
  '0101': '土石方工程', '0102': '地基处理与边坡支护工程', '0103': '桩基工程',
  '0104': '砌筑工程', '0105': '混凝土及钢筋混凝土工程', '0106': '金属结构工程',
  '0107': '木结构工程', '0108': '门窗工程', '0109': '屋面及防水工程',
  '0110': '保温、隔热、防腐工程', '0111': '楼地面装饰工程', '0112': '墙、柱面装饰与隔断、幕墙工程',
  '0113': '天棚工程', '0114': '油漆、涂料、裱糊工程', '0115': '其他装饰工程',
  '0116': '拆除工程', '0117': '措施项目',
  // 仿古建筑（02）
  '0201': '砌筑工程', '0202': '石作工程', '0203': '琉璃瓦屋面工程', '0204': '木作工程',
  '0205': '抹灰工程', '0206': '油漆工程', '0207': '措施项目',
  // 通用安装（03）
  '0301': '机械设备安装工程', '0302': '热力设备安装工程', '0303': '静置设备与工艺金属结构制作安装工程',
  '0304': '电气设备安装工程', '0305': '建筑智能化工程', '0306': '自动化控制仪表安装工程',
  '0307': '通风空调工程', '0308': '工业管道工程', '0309': '消防工程',
  '0310': '给排水、采暖、燃气工程', '0311': '通信设备及线路工程', '0312': '刷油、防腐蚀、绝热工程',
  '0313': '措施项目',
  // 市政（04）
  '0401': '土石方工程', '0402': '道路工程', '0403': '桥涵工程', '0404': '隧道工程',
  '0405': '市政管网工程', '0406': '水处理工程', '0407': '生活垃圾处理工程', '0408': '路灯工程',
  '0409': '钢筋工程', '0410': '拆除工程', '0411': '措施项目',
  // 园林绿化（05）
  '0501': '绿化工程', '0502': '园路、园桥工程', '0503': '园林景观工程', '0504': '措施项目',
  // 矿山（06）
  '0601': '专业工程', '0602': '措施项目'
}
function jxSectionName(code) {
  const c = clean(code || '')
  if (!c) return ''
  return JX_SECTION_NAMES[c] || JX_SECTION_NAMES[c.slice(0, 4)] || ''
}

function parseJxListXml(doc, fileName = '') {
  const kids = el => Array.prototype.filter.call(el.childNodes || [], n => n.nodeType === 1)
  const tagOf = el => el.localName || el.nodeName || ''
  const cleanTxt = el => clean(el && el.textContent ? el.textContent : '')

  const readSub = (el) => {
    const f = {}
    for (const c of kids(el)) {
      const k = tagOf(c)
      if (f[k] === undefined) f[k] = cleanTxt(c)
    }
    const code = f['项目编码'] || ''
    const name = f['项目名称'] || ''
    if (!name && !code) return null
    return {
      code,
      name,
      description: f['项目特征'] || f['项目特征描述'] || '',
      unit: f['计量单位'] || '',
      quantity: toNum(f['工程数量'] || f['工程量'] || ''),
      unitPrice: toNum(f['综合单价'] || ''),
      totalPrice: toNum(f['综合合价'] || '')
    }
  }

  // 工程名称：工程描述/基本信息@项目名称
  let projectName = ''
  const infoNodes = doc.getElementsByTagName('基本信息')
  if (infoNodes && infoNodes.length) projectName = clean(infoNodes[0].getAttribute('项目名称') || '')

  const singleProjects = []
  const spNodes = doc.getElementsByTagName('单项工程')
  for (let i = 0; i < spNodes.length; i++) {
    const sp = spNodes[i]
    // 只取 总工程 直接下挂的单项工程（避免其它表里同名标签干扰）
    const spName = clean(sp.getAttribute('名称') || '')
    const spCode = clean(sp.getAttribute('编码') || '')
    const spObj = { name: spName || projectName || '单项工程', code: spCode, units: [] }
    for (const u of kids(sp)) {
      if (tagOf(u) !== '单位工程') continue
      const uName = clean(u.getAttribute('名称') || '')
      const uCode = clean(u.getAttribute('编码') || '')
      // 分部/分项工程：XML 中 <分部分项工程量清单> 里的 <节 编码="0101"/> 即分部标题，
      // 其后的 <清单子目> 归属该分部；<措施项目清单> 单独作为一个分部分项
      const sections = []
      let curSec = null
      const ensureSec = (name, code) => {
        curSec = { name, code, items: [] }
        sections.push(curSec)
        return curSec
      }
      for (const sub of kids(u)) {
        const tn = tagOf(sub)
        if (tn === '分部分项工程量清单') {
          for (const node of kids(sub)) {
            const nt = tagOf(node)
            if (nt === '节') {
              const scode = clean(node.getAttribute('编码') || '')
              const sname = clean(node.getAttribute('名称') || '')
              ensureSec(sname || jxSectionName(scode), scode)
            } else if (nt === '清单子目') {
              const r = readSub(node)
              if (!r) continue
              if (!curSec) ensureSec('', '')
              curSec.items.push(r)
            }
          }
        } else if (tn === '措施项目清单') {
          const sec = { name: '措施项目', code: '', items: [] }
          for (const it of kids(sub)) {
            if (tagOf(it) !== '措施子目') continue
            const r = readSub(it)
            if (r) sec.items.push(r)
          }
          if (sec.items.length) sections.push(sec)
        }
      }
      // 无名称的节（如自定义节 0001）：按首条清单编码前 4 位推断标准分部名；仍无则用编码命名
      for (const s of sections) {
        if (s.name) continue
        const firstCode = (s.items[0] && s.items[0].code) || ''
        s.name = jxSectionName(firstCode.slice(0, 4)) || (s.code ? `分部 ${s.code}` : '分部分项工程')
      }
      // 同名分部合并
      const merged = []
      for (const s of sections) {
        if (!s.items.length) continue
        if (!s.name) s.name = '分部分项工程'
        const ex = merged.find(x => x.name === s.name)
        if (ex) ex.items.push(...s.items)
        else merged.push(s)
      }
      spObj.units.push({ name: uName || '单位工程', code: uCode, sections: merged, items: merged.flatMap(s => s.items) })
    }
    if (spObj.units.length) singleProjects.push(spObj)
  }

  const total = singleProjects.reduce((s, sp) => s + sp.units.reduce((n, u) => n + (u.items || []).length, 0), 0)
  if (!total) throw new Error('未从江西清单文件中识别到清单项')

  return {
    fileName,
    source: 'jxztbs',
    projectName: projectName || singleProjects[0].name || fileName.replace(/\.(jxztbs|xml)$/i, ''),
    singleProjects
  }
}

/**
 * 解析江西电子标书（.jxztbs）。
 * jxztbs 通常是 zip 容器（内含 XML 清单/招标数据）；也可能是明文 XML。
 * 解压后取所有 .xml 候选，逐个解析，取识别出清单项最多的结果。
 */
export function parseJxztbs(arrayBuffer, fileName = '') {
  const u8 = new Uint8Array(arrayBuffer)
  let candidates = []

  const isZip = u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B
  if (isZip) {
    const files = unzipSync(u8)
    for (const [path, data] of Object.entries(files)) {
      if (/\.xml$/i.test(path)) {
        candidates.push(strFromU8(data))
        continue
      }
      // 嵌套 zip 容器
      if (data.length > 4 && data[0] === 0x50 && data[1] === 0x4B) {
        try {
          const inner = unzipSync(data)
          for (const [p2, d2] of Object.entries(inner)) {
            if (/\.xml$/i.test(p2)) candidates.push(strFromU8(d2))
          }
        } catch (e) { /* 跳过损坏的内层 */ }
      }
    }
    if (!candidates.length) {
      // zip 内无 xml：尝试把所有文本文件当 xml
      for (const [path, data] of Object.entries(files)) {
        if (/\.(txt|dat)$/i.test(path) || /xml|清单|招标|投标/i.test(path)) {
          try { candidates.push(strFromU8(data)) } catch (e) { /* ignore */ }
        }
      }
    }
  } else {
    // 非 zip：按明文 XML 尝试
    try { candidates.push(strFromU8(u8)) } catch (e) { /* ignore */ }
  }

  candidates = candidates.filter(t => t && t.trim().startsWith('<'))
  if (!candidates.length) {
    throw new Error('未能从 jxztbs 文件中找到 XML 清单数据（可能为加密或专用格式）')
  }

  // 优先解析体积大、含清单关键词的候选；取识别出清单项最多的结果
  candidates.sort((a, b) => b.length - a.length)
  let best = null, bestCount = -1, lastErr = null
  for (const text of candidates.slice(0, 10)) {
    try {
      const parsed = parseXml(text, fileName)
      const cnt = (parsed.singleProjects || []).reduce((s, sp) =>
        s + (sp.units || []).reduce((n, u) => n + (u.items || []).length, 0), 0)
      if (cnt > bestCount) { best = parsed; bestCount = cnt }
    } catch (e) { lastErr = e }
  }
  if (!best) throw lastErr || new Error('jxztbs 内的 XML 解析失败')
  return best
}

/**
 * 将解析结果转换为工程对象
 * 层级（从大到小）：总项目 → 单项工程(singles) → 单位工程(units) → 分部/分项工程(sections) → 清单项(items)
 *  - PDF: singleProjects -> units -> sections -> items
 *  - 江西电子标书 jxztbs: singleProjects -> units -> sections(按<节>分部) -> items
 *  - Excel/XML 通用: singleProjects -> units -> items（自动包一层分部分项）
 */
export function buildProject(parsed, options = {}) {
  const project = {
    id: uid(),
    name: options.projectName || parsed.projectName || '未命名工程',
    source: parsed.source,
    sourceFile: parsed.fileName || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totalAmount: 0,
    singles: []
  }

  const addItems = (section, items) => {
    for (const it of items || []) {
      section.items.push({ ...it, id: uid() })
      project.totalAmount += (Number(it.totalPrice) || 0)
    }
  }

  for (const sp of parsed.singleProjects || []) {
    const single = {
      id: uid(),
      code: sp.code || '',
      name: sp.name || options.projectName || parsed.projectName || '单项工程',
      units: []
    }
    for (const u of sp.units || []) {
      const unit = { id: uid(), code: u.code || '', name: u.name || '单位工程', sections: [] }
      if (u.sections && u.sections.length) {
        let measureParentId = ''
        const measureChildCount = new Map()
        for (const sec of u.sections) {
          const section = { id: uid(), code: sec.code || '', name: sec.name || '', items: [] }
          if (sec.isMeasure) {
            section.isMeasure = true
            measureParentId = section.id
          } else if (sec.subOfMeasure && measureParentId) {
            section.parentId = measureParentId
            section.subOfMeasure = true
          }
          addItems(section, sec.items)
          if (sec.isMeasure) {
            unit.sections.push(section)
          } else if (section.items.length) {
            unit.sections.push(section)
            if (section.parentId) measureChildCount.set(section.parentId, (measureChildCount.get(section.parentId) || 0) + 1)
          }
        }
        // 措施项目父分部无自身清单项但有子分部时保留；无任何项/子分部的措施项目丢弃
        unit.sections = unit.sections.filter(s => !s.isMeasure || s.items.length || measureChildCount.get(s.id))
      } else {
        const section = { id: uid(), code: '', name: '', items: [] }
        addItems(section, u.items)
        if (section.items.length) unit.sections.push(section)
      }
      // 单位工程没有分部分项或只有一个分部分项时：分部分项无名称则跟随项目名称
      if (unit.sections.length === 1 && !clean(unit.sections[0].name)) {
        unit.sections[0].name = clean(project.name) || unit.name || '分部分项工程'
      }
      if (unit.sections.length) single.units.push(unit)
    }
    if (single.units.length) project.singles.push(single)
  }
  return project
}

/** 创建空白工程 */
export function createEmptyProject(name = '新建工程') {
  return {
    id: uid(),
    name,
    source: 'manual',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totalAmount: 0,
    singles: []
  }
}
