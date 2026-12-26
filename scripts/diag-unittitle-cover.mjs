import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
const ROOT = process.cwd()
const imp = await import(pathToFileURL(`${ROOT}/src/utils/importer.js`).href)
const CASES = {
  jiangyong: 'E:/APP/工程管理相机/参考文件/江永学校（智能化安装工程）(2).PDF',
  qianshan: 'E:/APP/工程管理相机/参考文件/铅山县工业园区新质生产力标准厂房及配套项目(一期工程)/铅山县工业园区新质生产力标准厂房及配套项目(一期工程).PDF',
  xinzhou: 'E:/APP/工程管理相机/参考文件/信州区市染织厂宿舍地块安置小区建设项目(第10期).pdf',
  elevator: 'E:/APP/工程管理相机/参考文件/铅山城南新苑电梯层门漏水解决方案与报价.PDF',
  yiyangSmall: 'E:/APP/工程管理相机/批量测试用PDF/弋阳县殡仪馆改扩建工程 安装及室外清标少量.PDF',
  yiyangFull: 'E:/APP/工程管理相机/批量测试用PDF/弋阳县殡仪馆改扩建工程.PDF',
}
for(const [k,p] of Object.entries(CASES)){
  const data=new Uint8Array(readFileSync(p))
  const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
  const rows=[]
  for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
  const titles = imp.extractUnitTitles(rows)
  // 统计单位工程汇总表中 1.x 行的金额覆盖率
  let tot=0, withAmt=0
  for(let i=0;i<rows.length;i++){
    const l=(rows[i].cells||[]).map(c=>c.s).join('').replace(/\s/g,'')
    if(!/汇总表/.test(l)||l.length>30)continue
    if(!/单位工程|单项工程/.test(l))continue
    for(let j=i+1;j<=Math.min(rows.length-1,i+45);j++){
      const cells=rows[j].cells||[]
      const l2=cells.map(c=>c.s).join('').replace(/\s/g,'')
      if(/注：/.test(l2)||/汇总表$/.test(l2))break
      const sorted=[...cells].sort((a,b)=>a.x-b.x)
      const cc=sorted.find(c=>/^\d+(\.\d+){0,2}$/.test(String(c.s).trim()))
      if(!cc)continue
      const name=sorted.filter(c=>c.x>cc.x&&/[\u4e00-\u9fa5]/.test(c.s)&&!/(名称|金额|序号|合计|小计|其中|暂估|规费|税金|措施|其他|造价|人工费|机械费|材料费)/.test(c.s)).map(c=>c.s).join('')
      if(!name||name.length<3||name.length>50)continue
      tot++
      if(cells.some(c=>c.x>300&&/^\d{1,3}(?:,\d{3})*\.\d{2}$/.test(String(c.s).trim())))withAmt++
    }
  }
  console.log(`${k.padEnd(12)} unitTitles=${titles.length} 汇总表1.x行=${tot} 带金额=${withAmt} 覆盖率=${tot?(withAmt/tot*100).toFixed(0):'-'}%`)
}
