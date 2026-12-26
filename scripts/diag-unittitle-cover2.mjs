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
// 针对每个"单位工程/单项工程汇总表"，只取"一 分部分项工程量清单计价合计"之后的 1.x 二级序号行
for(const [k,p] of Object.entries(CASES)){
  const data=new Uint8Array(readFileSync(p))
  const pdf=await pdfjsLib.getDocument({data,useSystemFonts:true,verbosity:0}).promise
  const rows=[]
  for(let i=1;i<=pdf.numPages;i++){try{const c=await(await pdf.getPage(i)).getTextContent();rows.push(...imp.pdfItemsToRows(c.items).map(r=>({...r,page:i})))}catch{}}
  let tot=0, withAmt=0, blocks=[]
  for(let i=0;i<rows.length;i++){
    const l=(rows[i].cells||[]).map(c=>c.s).join('').replace(/\s/g,'')
    if(!/汇总表/.test(l)||l.length>30||!/单位工程|单项工程/.test(l))continue
    let inSection1=false
    let bTot=0,bAmt=0
    for(let j=i+1;j<=Math.min(rows.length-1,i+45);j++){
      const cells=rows[j].cells||[]
      const l2=cells.map(c=>c.s).join('').replace(/\s/g,'')
      if(/注：/.test(l2)||/汇总表$/.test(l2))break
      if(/分部分项工程量清单计价合计/.test(l2)){inSection1=true;continue}
      if(/^[一二三四五六七八九十]、|^(单价措施|总价措施|其他项目|规费)/.test(l2)){inSection1=false}
      if(!inSection1)continue
      const sorted=[...cells].sort((a,b)=>a.x-b.x)
      const cc=sorted.find(c=>/^\d+\.\d+$/.test(String(c.s).trim()))
      if(!cc)continue
      tot++; bTot++
      if(cells.some(c=>c.x>300&&/^-?\d{1,3}(?:,\d{3})*\.\d{2}$/.test(String(c.s).trim()))){withAmt++;bAmt++}
    }
    if(bTot) blocks.push(`${bAmt}/${bTot}`)
  }
  console.log(`${k.padEnd(12)} 二级序号行=${tot} 带金额=${withAmt} 覆盖率=${tot?(withAmt/tot*100).toFixed(0):'-'}% 各表=${blocks.join(',')}`)
}
