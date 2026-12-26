import asyncio, json, subprocess, urllib.request, websockets
ADB = r"E:/APP/工程管理相机/.workbuddy/tmp/setup/android-sdk/platform-tools/adb.exe"
pid = subprocess.run([ADB,"shell","pidof","com.gcxc.pro"],capture_output=True,text=True).stdout.strip()
subprocess.run([ADB,"forward","tcp:9222","localabstract:webview_devtools_remote_"+pid],capture_output=True)
tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list"))
ws = next(t for t in tabs if t.get("type")=="page")["webSocketDebuggerUrl"]

js = r'''(async()=>{
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const req=indexedDB.open('EngineeringCameraDB');
 const db=await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
 const all=await new Promise((res,rej)=>{const q=db.transaction('projects','readonly').objectStore('projects').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
 const src=all.find(x=>x.name==='上饶某单位健身房改造');
 if(!src) return {error:'源工程不存在'};
 const sp=src.singles[0];
 const units=sp.units;
 if(units.length<3) return {error:'单位不足3个',units:units.length};
 const clone=o=>JSON.parse(JSON.stringify(o));
 const mkKc=(us)=>{
   const pr=clone(src); pr.name='合并测试工程'; pr.id='SRC_P';
   pr.singles=[{...clone(sp), id:'SRC_S', units:clone(us)}];
   return {format:'GCXC_KC',version:1,scope:{type:'single',projectName:'合并测试工程'},project:pr,photos:[],drawings:[]};
 };
 // kcA: 单位0、单位1；kcB: 单位1（重叠）、单位2
 const kcA=mkKc(units.slice(0,2));
 const kcB=mkKc(units.slice(1,3));
 // 在 kcA 单位0 第一个清单项挂 2 张照片（其中 1 张与 kcB 重复）
 const findFirstItem=(kc)=>{
   for(const s of kc.project.singles) for(const u of s.units) for(const sec of u.sections) if((sec.items||[]).length) return {s,u,sec,it:sec.items[0]};
 };
 const locA=findFirstItem(kcA), locB=findFirstItem(kcB);
 const phA1={id:'PA1',projectId:'SRC_P',singleId:locA.s.id,divisionId:locA.u.id,sectionId:locA.sec.id,itemId:locA.it.id,dataUrl:'data:image/jpeg;base64,AAA',createdAt:1};
 const phA2={id:'PA2',projectId:'SRC_P',singleId:locA.s.id,divisionId:locA.u.id,sectionId:locA.sec.id,itemId:locA.it.id,dataUrl:'data:image/jpeg;base64,BBB',createdAt:2};
 kcA.photos.push(phA1,phA2);
 // kcB 里同清单项（单位1 第一个项）挂重复照片 + 新照片
 kcB.photos.push({id:'PB1',projectId:'SRC_P',singleId:locB.s.id,divisionId:locB.u.id,sectionId:locB.sec.id,itemId:locB.it.id,dataUrl:'data:image/jpeg;base64,BBB',createdAt:3});
 // 图纸：两份 KC 含同内容图纸，但可见索引不同（kcA 引单位0，kcB 引单位2）
 const dwg={id:'D1',projectId:'SRC_P',singleId:'SRC_S',unitId:'',singleIds:['SRC_S'],unitIds:[],name:'测试图纸.dwg',ext:'dwg',data:'BASE64TESTDATA',size:10};
 kcA.drawings.push(clone(dwg)); kcA.drawings[0].unitIds=[units[0].id];
 kcB.drawings.push(clone(dwg)); kcB.drawings[0].unitIds=[units[2].id];

 location.hash='#/import';
 await sleep(1000);
 const input=document.querySelector('input[type=file][multiple]');
 const dt=new DataTransfer();
 dt.items.add(new File([JSON.stringify(kcA)],'A.kc',{type:'application/octet-stream'}));
 dt.items.add(new File([JSON.stringify(kcB)],'B.kc',{type:'application/octet-stream'}));
 input.files=dt.files;
 input.dispatchEvent(new Event('change',{bubbles:true}));
 await sleep(1500);
 const items=[...document.querySelectorAll('.merge-item')].map(e=>e.querySelector('.merge-item-name')?.textContent);
 const summary=[...document.querySelectorAll('.merge-card .summary > div')].map(e=>e.querySelector('strong')?.textContent+':'+e.querySelector('span')?.textContent);
 const dedup=document.querySelector('.merge-dedup')?.textContent||'';
 const btn=[...document.querySelectorAll('.merge-card button')].find(b=>b.textContent.includes('确认合并'));
 const btnText=btn?.textContent||'';
 return {items,summary,dedup,btnText,srcUnits:units.length,
         expectUnits:3, expectSections:src.singles[0].units.reduce((n,u)=>n+(u.sections||[]).length,0),
         expectItems:src.singles[0].units.reduce((n,u)=>n+(u.sections||[]).reduce((m,s)=>m+(s.items||[]).length,0),0)};
})()'''

async def main():
  async with websockets.connect(ws, max_size=80*1024*1024) as c:
    await c.send(json.dumps({"id":1,"method":"Runtime.evaluate","params":{"expression":js,"awaitPromise":True,"returnByValue":True}}))
    while True:
      r=json.loads(await c.recv())
      if r.get("id")==1:
        res=r.get("result",{})
        if "exceptionDetails" in res: print("EXC", json.dumps(res["exceptionDetails"],ensure_ascii=False)[:800]); return
        print("PREVIEW:", json.dumps(res["result"].get("value"),ensure_ascii=False,indent=2))
        break
    # 点击确认合并
    js2=r'''(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const btn=[...document.querySelectorAll('.merge-card button')].find(b=>b.textContent.includes('确认合并'));
      if(!btn) return {error:'确认合并按钮不存在'};
      btn.click();
      await sleep(2000);
      const req=indexedDB.open('EngineeringCameraDB');
      const db=await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
      const all=await new Promise((res,rej)=>{const q=db.transaction('projects','readonly').objectStore('projects').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const p=all.find(x=>x.name==='合并测试工程');
      if(!p) return {error:'合并后工程未找到',hash:location.hash};
      const photos=await new Promise((res,rej)=>{const q=db.transaction('photos','readonly').objectStore('photos').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const drawings=await new Promise((res,rej)=>{const q=db.transaction('drawings','readonly').objectStore('drawings').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const pp=photos.filter(x=>x.projectId===p.id), dd=drawings.filter(x=>x.projectId===p.id);
      const itemIds=new Set(), secIds=new Set();
      let units=0,sections=0,items=0;
      for(const sp of p.singles||[]) for(const u of sp.units||[]){units++; for(const s of u.sections||[]){sections++;secIds.add(s.id); for(const it of s.items||[]){items++;itemIds.add(it.id)}}}
      return {id:p.id,hash:location.hash,units,sections,items,
              photoCount:pp.length,photoItemsValid:pp.every(x=>itemIds.has(x.itemId)),
              drawingCount:dd.length,drawingUnitIds:dd[0]?.unitIds||[],
              invalidUnitIds:(dd[0]?.unitIds||[]).filter(id=>![...secIds].includes(id))};
    })()'''
    await c.send(json.dumps({"id":2,"method":"Runtime.evaluate","params":{"expression":js2,"awaitPromise":True,"returnByValue":True}}))
    while True:
      r=json.loads(await c.recv())
      if r.get("id")==2:
        res=r.get("result",{})
        if "exceptionDetails" in res: print("EXC2", json.dumps(res["exceptionDetails"],ensure_ascii=False)[:800]); return
        print("MERGED:", json.dumps(res["result"].get("value"),ensure_ascii=False,indent=2))
        return
asyncio.run(main())
