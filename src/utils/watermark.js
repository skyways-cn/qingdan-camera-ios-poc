import dayjs from 'dayjs'

/**
 * 在图片上绘制水印
 * @param {string} dataUrl 原始图片 dataURL
 * @param {object} meta 水印元数据 {projectName, divisionName, sectionName, itemName, itemCode, gps, note}
 * @param {object} config 水印配置
 * @returns {Promise<string>} 加水印后的 dataURL
 */
export function applyWatermark(dataUrl, meta, config = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 2400 / Math.max(img.width, img.height))
        const w = Math.round(img.width * scale)
        const h = Math.round(img.height * scale)
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0, w, h)

        const fontSize = Math.max(18, Math.round((config.fontSize || 28) * (w / 1200)))
        const pad = Math.round(fontSize * 0.6)
        const lineHeight = Math.round(fontSize * 1.45)
        const fieldMap = {
          projectName: meta.projectName ? `工程：${meta.projectName}` : '',
          divisionName: meta.divisionName ? `单位工程：${meta.divisionName}` : '',
          // 兼容旧配置字段名 unitName
          unitName: meta.divisionName ? `单位工程：${meta.divisionName}` : '',
          sectionName: meta.sectionName ? `分部分项：${meta.sectionName}` : '',
          itemName: meta.itemName ? `清单项：${meta.itemName}${meta.itemCode ? `（${meta.itemCode}）` : ''}` : '',
          time: `时间：${dayjs().format('YYYY-MM-DD HH:mm:ss')}`,
          gps: config.showGps && meta.gps ? `位置：${meta.gps}` : '',
          custom: config.customText || ''
        }
        const keys = (config.fields || ['projectName', 'divisionName', 'itemName', 'time']).slice()
        // 位置信息、自定义文字独立于“显示字段”复选组，开启后始终附加到水印
        if (config.showGps && meta.gps && !keys.includes('gps')) keys.push('gps')
        if (config.customText && !keys.includes('custom')) keys.push('custom')
        const rawLines = keys.map(k => fieldMap[k]).filter(Boolean)

        if (!rawLines.length) { resolve(canvas.toDataURL('image/jpeg', 0.88)); return }

        ctx.font = `${fontSize}px -apple-system, "Microsoft YaHei", sans-serif`
        ctx.textBaseline = 'top'
        // 长文本（如地址/特征描述）按画布宽度自动换行，避免超出照片边界
        const maxTextW = Math.max(fontSize * 4, w - pad * 4)
        const lines = []
        rawLines.forEach(raw => {
          if (ctx.measureText(raw).width <= maxTextW) { lines.push(raw); return }
          let cur = ''
          for (const ch of raw) {
            if (cur && ctx.measureText(cur + ch).width > maxTextW) {
              lines.push(cur)
              cur = ch
            } else {
              cur += ch
            }
          }
          if (cur) lines.push(cur)
        })
        let maxW = 0
        lines.forEach(l => { maxW = Math.max(maxW, ctx.measureText(l).width) })
        const boxW = Math.min(w - pad * 2, maxW + pad * 2)
        const boxH = lines.length * lineHeight + pad * 1.6

        const pos = config.position || 'bottom'
        let x = pad
        let y = h - boxH - pad
        if (pos === 'top') y = pad
        else if (pos === 'top-right') { x = w - boxW - pad; y = pad }
        else if (pos === 'bottom-right') { x = w - boxW - pad; y = h - boxH - pad }
        else if (pos === 'center') { x = (w - boxW) / 2; y = (h - boxH) / 2 }

        ctx.fillStyle = config.bgColor || 'rgba(0,0,0,0.55)'
        roundRect(ctx, x, y, boxW, boxH, Math.round(fontSize * 0.35))
        ctx.fill()

        ctx.fillStyle = config.color || '#FFFFFF'
        lines.forEach((line, i) => {
          ctx.fillText(line, x + pad, y + pad * 0.8 + i * lineHeight)
        })

        resolve(canvas.toDataURL('image/jpeg', 0.88))
      } catch (err) {
        reject(err)
      }
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 生成缩略图 */
export function makeThumbnail(dataUrl, maxSize = 240) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height))
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/jpeg', 0.7))
    }
    img.onerror = reject
    img.src = dataUrl
  })
}

/** 从 dataURL 获取尺寸 */
export function getImageSize(dataUrl) {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve({ width: img.width, height: img.height })
    img.onerror = () => resolve({ width: 0, height: 0 })
    img.src = dataUrl
  })
}
