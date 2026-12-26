#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通过 WebView CDP 精确删除真机 APP 中指定 id 的工程及其关联照片/图纸。

用法：python scripts/cdp-delete-project.py <projectId> [名称关键字校验]
为安全起见，删除前校验工程名包含关键字，并打印关联数据统计。
"""
import asyncio
import json
import os
import subprocess
import sys
import urllib.request
import websockets

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
env = os.environ.copy()
env["NO_PROXY"] = "127.0.0.1,localhost"
env["no_proxy"] = "127.0.0.1,localhost"


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()


def make_js(target_id, keyword):
    return r'''(async()=>{
      const TARGET=%s, KEYWORD=%s;
      const req=indexedDB.open('EngineeringCameraDB');
      const db=await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
      const getAll=async(store)=>new Promise((res,rej)=>{const q=db.transaction(store,'readonly').objectStore(store).getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const [projects,photos,drawings]=await Promise.all([getAll('projects'),getAll('photos'),getAll('drawings')]);
      const proj=projects.find(p=>p.id===TARGET);
      if(!proj) return {ok:false,msg:'未找到目标工程 id='+TARGET};
      if(KEYWORD && !(proj.name||'').includes(KEYWORD)) return {ok:false,msg:'名称校验失败: '+proj.name};
      const myPhotos=photos.filter(p=>p.projectId===TARGET);
      const myDrawings=drawings.filter(d=>d.projectId===TARGET);
      // 统计项数（兼容 singleProjects / singles / units 结构）
      let items=0;
      const collect=(u)=>{ if(u.sections&&u.sections.length) for(const s of u.sections) items+=(s.items||[]).length; else items+=(u.items||[]).length; };
      for(const sp of (proj.singleProjects||proj.singles||[])) for(const u of (sp.units||[])) collect(u);
      for(const u of (proj.units||[])) collect(u);
      const stat={name:proj.name,id:proj.id,keys:Object.keys(proj),items,photos:myPhotos.length,drawings:myDrawings.length,
                  sameNameCount:projects.filter(p=>p.name===proj.name).length};
      // 执行级联删除（复刻 db.js deleteProject）
      const tx=db.transaction(['projects','photos','drawings','drawingFiles','drawingPacks'],'readwrite');
      tx.objectStore('projects').delete(TARGET);
      for(const p of myPhotos) tx.objectStore('photos').delete(p.id);
      for(const d of myDrawings){
        tx.objectStore('drawings').delete(d.id);
        tx.objectStore('drawingFiles').delete(d.id);
        if(d.packHash) tx.objectStore('drawingPacks').delete(d.packHash);
      }
      await new Promise((res,rej)=>{tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error)});
      const remain=await getAll('projects');
      return {ok:true,stat,projectsBefore:projects.length,projectsAfter:remain.length,
              targetStillExists:remain.some(p=>p.id===TARGET)};
    })()''' % (json.dumps(target_id), json.dumps(keyword))


def main():
    if len(sys.argv) < 2:
        print("用法: python scripts/cdp-delete-project.py <projectId> [名称关键字]")
        return
    target_id = sys.argv[1]
    keyword = sys.argv[2] if len(sys.argv) > 2 else ""
    pid = sh([ADB, "shell", "pidof", "com.gcxc.pro"])
    if not pid:
        print("APP 未运行")
        return
    subprocess.run([ADB, "forward", "tcp:9222", "localabstract:webview_devtools_remote_" + pid],
                   capture_output=True)
    tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list"))
    page = next(t for t in tabs if t.get("type") == "page")
    ws = page["webSocketDebuggerUrl"]
    print("当前页面:", page.get("url"), flush=True)

    js = make_js(target_id, keyword)

    async def run():
        async with websockets.connect(ws, max_size=50 * 1024 * 1024) as c:
            await c.send(json.dumps({
                "id": 1, "method": "Runtime.evaluate",
                "params": {"expression": js, "awaitPromise": True, "returnByValue": True}
            }))
            while True:
                r = json.loads(await c.recv())
                if r.get("id") == 1:
                    res = r.get("result", {})
                    if "exceptionDetails" in res:
                        print("EXC", json.dumps(res["exceptionDetails"], ensure_ascii=False)[:800])
                        return
                    return res["result"].get("value", {})

    out = asyncio.run(run())
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
