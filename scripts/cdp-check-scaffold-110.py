#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通过 WebView CDP 校验真机返乡工程脚手架序号 109/110/111 名称与特征（v8.2 修复点）。"""
import asyncio, json, os, subprocess, urllib.request, websockets

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
env = os.environ.copy()
env["NO_PROXY"] = "127.0.0.1,localhost"
env["no_proxy"] = "127.0.0.1,localhost"

def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()

JS = r'''(async()=>{
  const req = indexedDB.open('EngineeringCameraDB');
  const db = await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
  const all = await new Promise((res,rej)=>{const q=db.transaction('projects','readonly').objectStore('projects').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
  const p = all.find(x => (x.name||'').includes('返乡'));
  if (!p) return {err:'project not found'};
  const rows = [];
  for (const sp of p.singles||[]) for (const u of sp.units||[]) for (const s of u.sections||[]) {
    if (/脚手架工程/.test(s.name||''))
      for (const it of s.items||[]) rows.push({u:u.name, sec:s.name, code:it.code, name:it.name, desc:it.description});
  }
  const c110 = rows.filter(r => r.code === '011701002001');
  return {
    scaffoldItemCount: rows.length,
    c110Count: c110.length,
    c110AllComplete: c110.every(r => r.name === '砌筑高度在3.6m以外的砖块内墙脚手架'),
    c110Samples: c110.slice(0,6),
    // 食堂单位脚手架前 5 项
    canteenScaffold: rows.filter(r => (r.u||'').includes('食堂')).slice(0,6),
    badNames: rows.filter(r => /^(砌筑高度在3\.6m以外的|砖块内墙脚手架)/.test(r.name||'') && r.name !== '砌筑高度在3.6m以外的砖块内墙脚手架' && r.name !== '砖块内墙脚手架')
  };
})()'''

async def main():
    pid = sh([ADB, "shell", "pidof", "com.gcxc.pro"])
    if not pid:
        print("APP 未运行"); return
    subprocess.run([ADB, "forward", "tcp:9222", "localabstract:webview_devtools_remote_" + pid], capture_output=True)
    tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list"))
    ws = next(t for t in tabs if t.get("type") == "page")["webSocketDebuggerUrl"]
    async with websockets.connect(ws, max_size=50*1024*1024) as c:
        await c.send(json.dumps({"id":1,"method":"Runtime.evaluate","params":{"expression":JS,"awaitPromise":True,"returnByValue":True}}))
        while True:
            r = json.loads(await c.recv())
            if r.get("id") == 1:
                res = r.get("result", {})
                if "exceptionDetails" in res:
                    print("EXC", json.dumps(res["exceptionDetails"], ensure_ascii=False)[:500]); return
                print(json.dumps(res["result"].get("value"), ensure_ascii=False, indent=2)); return

asyncio.run(main())
