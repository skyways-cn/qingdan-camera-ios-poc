#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通过 WebView CDP 查询真机 APP 工程库的全部工程与清单项数。"""
import asyncio
import json
import os
import subprocess
import urllib.request
import websockets

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
env = os.environ.copy()
env["NO_PROXY"] = "127.0.0.1,localhost"
env["no_proxy"] = "127.0.0.1,localhost"


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()


def main():
    pid = sh([ADB, "shell", "pidof", "com.gcxc.pro"])
    if not pid:
        print("APP 未运行")
        return
    # 重新建立端口转发
    subprocess.run([ADB, "forward", "tcp:9222", "localabstract:webview_devtools_remote_" + pid],
                   capture_output=True)
    tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list"))
    page = next(t for t in tabs if t.get("type") == "page")
    ws = page["webSocketDebuggerUrl"]
    print("当前页面:", page.get("url"), flush=True)

    js = r'''(async()=>{
      const req=indexedDB.open('EngineeringCameraDB');
      const db=await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
      const tx=db.transaction('projects','readonly');
      const all=await new Promise((res,rej)=>{const q=tx.objectStore('projects').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      return all.map(p=>{
        let items=0,units=0,sections=0;
        const collect=(u)=>{ if(u.sections&&u.sections.length) for(const s of u.sections){sections++; items+=(s.items||[]).length;}
          else items+=(u.items||[]).length; };
        for(const sp of (p.singleProjects||p.singles||[])) for(const u of (sp.units||[])){units++; collect(u);}
        for(const u of (p.units||[])){units++; collect(u);}
        return {name:p.name,id:p.id,items,units,sections,sp:(p.singleProjects||p.singles||[]).length,date:p.createdAt};
      });
    })()'''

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
                        print("EXC", json.dumps(res["exceptionDetails"], ensure_ascii=False)[:600])
                        return
                    return res["result"].get("value", [])

    arr = asyncio.run(run())
    if arr is None:
        return
    print("工程总数", len(arr))
    for i, p in enumerate(arr, 1):
        print(f"  {i:2d}. {p['name'][:50]} | 单项{p['sp']} 单位{p['units']} 分部{p['sections']} 项{p['items']} | id={p['id']}")


if __name__ == "__main__":
    main()
