/**
 * LibreDWG DwgDatabase → acad-ts-like doc 适配层
 *
 * 让为 acad-ts 编写的 pack.js（buildPack / walkEntity）能消费 LibreDWG wasm 解析结果。
 * 仅做字段别名、颜色（ACI/TrueColor→acad-ts Color 对象）、图层、块定义映射；
 * 几何摊平（裁切/分箱/三角化/样条/填充）全部复用 pack.js，不重写。
 *
 * walkEntity 通过 e.objectName（'AcDbLine' 等）识别类型，适配层据此伪装。
 */
const TWO_PI = Math.PI * 2

/** AutoCAD 颜色索引（ACI）→ RGB；0=ByBlock，256=ByLayer */
const ACI = (() => {
  const t = new Array(256)
  t[0] = [0, 0, 0]
  t[1] = [255, 0, 0]; t[2] = [255, 255, 0]; t[3] = [0, 255, 0]; t[4] = [0, 255, 255]
  t[5] = [0, 0, 255]; t[6] = [255, 0, 255]; t[7] = [255, 255, 255]; t[8] = [128, 128, 128]; t[9] = [192, 192, 192]
  // 10-249：色相环（简化）
  for (let i = 10; i <= 249; i++) t[i] = hslToRgb(((i - 10) * 360) / 240, 0.6, 0.5)
  t[250] = [51, 51, 51]; t[251] = [80, 80, 80]; t[252] = [105, 105, 105]; t[253] = [140, 140, 140]; t[254] = [178, 178, 178]; t[255] = [255, 255, 255]
  return t
})()

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const c = (t) => { t = t < 0 ? t + 1 : t > 1 ? t - 1 : t; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p }
  return [Math.round(c(h + 1 / 3) * 255), Math.round(c(h) * 255), Math.round(c(h - 1 / 3) * 255)]
}

const TYPE_NAME = {
  LINE: 'Line', CIRCLE: 'Circle', ARC: 'Arc', LWPOLYLINE: 'LwPolyline', POLYLINE: 'Polyline',
  INSERT: 'Insert', TEXT: 'TextEntity', MTEXT: 'MText', HATCH: 'Hatch', SPLINE: 'Spline',
  ELLIPSE: 'Ellipse', POINT: 'Point', '3DFACE': 'Solid', SOLID: 'Solid', TRACE: 'Trace',
  DIMENSION: 'DimensionLinear', VIEWPORT: 'Viewport', LEADER: 'Leader', MLINE: 'MLine',
  POLYLINE2D: 'Polyline2D', POLYLINE3D: 'Polyline3D', POLYMESH: 'PolylineMesh',
  POLYPLINE: 'Polyline', POLYLINE: 'Polyline', POLYLINE_PFACE: 'PolylinePFace',
  MULTILEADER: 'Leader', WIPEOUT: 'Wipeout', IMAGE: 'ImageEntity', ATTRIB: 'AttributeEntity',
  ATTDEF: 'AttributeDefinition', VERTEX: 'Seqend', RAY: 'Ray', XLINE: 'Xline',
  'SOLID3D': 'Solid3D', REGION: 'Region', SURFACE: 'Surface', MESH: 'Polyline3D',
  TABLE: 'Table', TOLERANCE: 'Tolerance', SHAPE: 'Shape', SECTION: 'Section'
}

/** LibreDWG 实体颜色 → acad-ts-like Color 对象（rgbOfColor 可读） */
function acColor(e) {
  if (e.color != null && e.color > 0) {
    // 24-bit：低字节蓝、中绿、高红（见 entity.d.ts）
    const c = e.color
    return { isByLayer: false, isByBlock: false, isTrueColor: true, r: (c >> 16) & 255, g: (c >> 8) & 255, b: c & 255, getRgb() { return [this.r, this.g, this.b] } }
  }
  const ci = e.colorIndex
  if (ci == null || ci === 256) return { isByLayer: true, isByBlock: false, getRgb() { return null } }
  if (ci === 0) return { isByLayer: false, isByBlock: true, getRgb() { return null } }
  const rgb = ACI[ci] || [255, 255, 255]
  return { isByLayer: false, isByBlock: false, r: rgb[0], g: rgb[1], b: rgb[2], getRgb() { return [this.r, this.g, this.b] } }
}

/**
 * 把 LibreDWG DwgDatabase 转成 acad-ts-like doc（{ layers, modelSpace, blockRecords }）。
 * 块定义用 lazy getter，避免循环引用与重复 adapt。
 */
export function adaptDoc(db) {
  const layerEntries = (db.tables && db.tables.LAYER && db.tables.LAYER.entries) || []
  const layerMap = new Map()
  for (const l of layerEntries) {
    const rgb = (l.color != null && l.color > 0)
      ? [(l.color >> 16) & 255, (l.color >> 8) & 255, l.color & 255]
      : (ACI[l.colorIndex] || [255, 255, 255])
    layerMap.set(l.name, {
      name: l.name,
      color: { isByLayer: false, isByBlock: false, r: rgb[0], g: rgb[1], b: rgb[2], getRgb() { return [this.r, this.g, this.b] } },
      isOn: !l.off,
      layerFlags: l.frozen ? 1 : 0
    })
  }

  const brEntries = (db.tables && db.tables.BLOCK_RECORD && db.tables.BLOCK_RECORD.entries) || []
  // 先占位，再填 lazy entities，保证前向引用安全
  const blockDefMap = new Map()
  for (const br of brEntries) {
    blockDefMap.set(br.name, {
      _br: br,
      blockEntity: { basePoint: br.basePoint || { x: 0, y: 0, z: 0 } },
      basePoint: br.basePoint || { x: 0, y: 0, z: 0 },
      _cache: null
    })
  }
  // 用 Object.defineProperty 给每个块定义 lazy entities
  for (const [name, def] of blockDefMap) {
    Object.defineProperty(def, 'entities', {
      get() {
        if (this._cache) return this._cache
        const br = this._br
        this._cache = (br.entities || []).map((e) => adaptEntity(e, layerMap, blockDefMap))
        return this._cache
      },
      enumerable: true
    })
  }

  function adaptEntity(e) {
    if (!e) return e
    const acadName = TYPE_NAME[e.type] || e.type || 'Unknown'
    const o = Object.assign({}, e)
    o.objectName = 'AcDb' + acadName
    o.color = acColor(e)
    o.layer = layerMap.get(e.layer) || { name: e.layer || '0', color: null, isOn: true, layerFlags: 0 }
    switch (e.type) {
      case 'TEXT':
        o.value = e.text; o.height = e.textHeight; o.widthFactor = e.xScale
        o.horizontalAlignment = e.halign | 0; o.verticalAlignment = e.valign | 0
        o.insertPoint = e.startPoint ? { x: e.startPoint.x, y: e.startPoint.y, z: e.elevation || 0 } : null
        o.alignmentPoint = e.endPoint ? { x: e.endPoint.x, y: e.endPoint.y } : null
        break
      case 'MTEXT':
        o.value = e.text; o.height = e.textHeight; o.insertPoint = e.insertionPoint
        break
      case 'INSERT':
        o.insertPoint = e.insertionPoint
        o.isMultiple = (e.columnCount > 1) || (e.rowCount > 1)
        o.attributes = e.attribs
        o.block = blockDefMap.get(e.name) || null
        break
      case 'ELLIPSE':
        o.radiusRatio = e.axisRatio; o.startParameter = e.startAngle; o.endParameter = e.endAngle
        o.isFullEllipse = (e.startAngle === 0 && Math.abs(e.endAngle - TWO_PI) < 1e-6)
        break
      case 'POINT':
        o.location = e.position
        break
      case 'LWPOLYLINE':
      case 'POLYLINE':
        o.isClosed = !!(e.flag & 1)
        break
      case '3DFACE':
        o.firstCorner = e.corner1; o.secondCorner = e.corner2; o.thirdCorner = e.corner3; o.fourthCorner = e.corner4
        break
      case 'HATCH':
        o.paths = (e.boundaryPaths || []).map((p) => {
          if (p.vertices && p.vertices.length) {
            return { isPolyline: true, vertices: p.vertices, isClosed: p.isClosed }
          }
          return {
            edges: (p.edges || []).map((ed) => {
              if (ed.start && ed.end) return ed
              if (ed.center && ed.radius != null) return { center: ed.center, radius: ed.radius, startAngle: ed.startAngle, endAngle: ed.endAngle, counterClockWise: ed.isCCW !== false }
              if (ed.center && ed.end) return { center: ed.center, majorAxisEndPoint: ed.end, minorToMajorRatio: ed.lengthOfMinorRatio || ed.lengthOfMinorAxis || 1, startAngle: ed.startAngle, endAngle: ed.endAngle }
              return ed
            })
          }
        })
        o.isSolid = e.solidFill === 1
        o.pattern = { name: e.patternName || '' }
        break
      case 'DIMENSION':
        o.firstPoint = e.subDefinitionPoint1; o.secondPoint = e.subDefinitionPoint2
        break
      case 'VIEWPORT':
        o.center = e.viewportCenter; o.viewCenter = e.displayCenter; o.id = e.viewportId
        break
      default:
        break
    }
    return o
  }

  const modelEntities = (db.entities || []).map((e) => adaptEntity(e))
  const modelSpace = { entities: modelEntities, name: '*Model_Space', layout: { layoutName: 'Model' } }
  const blockRecords = brEntries.map((br) => ({
    name: br.name,
    entities: blockDefMap.get(br.name) ? blockDefMap.get(br.name).entities : (br.entities || []),
    basePoint: br.basePoint,
    layout: { layoutName: null }
  }))

  return {
    layers: layerEntries.map((l) => layerMap.get(l.name)).filter(Boolean),
    modelSpace,
    blockRecords
  }
}
