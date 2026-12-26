#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通过 WebView CDP 校验真机某个工程的清单项名称质量（序号反查纠偏是否生效）。"""
import asyncio
import json
import sys
import os
import subprocess
import urllib.request
import websockets

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
env = os.environ.copy()
env["NO_PROXY"] = "127.0.0.1,localhost"
env["no_proxy"] = "127.0.0.1,localhost"

KEY = sys.argv[1] if len(sys.argv) > 1 else "返乡"


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()


def main():
    pid = sh([ADB, "shell", "pidof", "com.gcxc.pro"])
    if not pid:
        print("APP 未运行")
        return
    subprocess.run([ADB, "forward", "tcp:9222", "localabstract:webview_devtools_remote_" + pid],
                   capture_output=True)
    tabs = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json/list"))
    page = next(t for t in tabs if t.get("type") == "page")
    ws = page["webSocketDebuggerUrl"]

    js = r'''(async()=>{
      const KEY = %s;
      const req = indexedDB.open('EngineeringCameraDB');
      const db = await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
      const all = await new Promise((res,rej)=>{const q=db.transaction('projects','readonly').objectStore('projects').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});
      const p = all.find(x => (x.name||'').includes(KEY));
      if (!p) return {err:'project not found'};
      const items = [];
      let sections = 0, units = 0;
      let measureParents = 0, measureChildren = 0, topSections = 0, invalidParent = 0;
      const measureTree = [];
      const collect = (u) => {
        if (u.sections && u.sections.length) {
          const ids = new Set(u.sections.map(s => s.id));
          for (const s of u.sections) {
            sections++;
            if (s.parentId && !ids.has(s.parentId)) invalidParent++;
            if (!s.parentId) topSections++;
            if (s.isMeasure) measureParents++;
            if (s.subOfMeasure) measureChildren++;
            for (const it of (s.items||[])) items.push({...it, sec: s.name, unit: u.name});
          }
          for (const s of u.sections) {
            if (!s.isMeasure) continue;
            const kids = u.sections.filter(x => x.parentId === s.id);
            if (kids.length) measureTree.push({ unit: u.name, name: s.name, ownItems: (s.items||[]).length,
              children: kids.map(k => `${k.name}(${(k.items||[]).length})`) });
          }
        }
        else for (const it of (u.items||[])) items.push({...it, sec: '', unit: u.name});
      };
      for (const sp of (p.singleProjects||p.singles||[])) for (const u of (sp.units||[])) { units++; collect(u); }
      for (const u of (p.units||[])) { units++; collect(u); }
      const tail = items.filter(it => /(每增加|每超过|每增|每超)$/.test(it.name||''));
      const lead = items.filter(it => /^(1m钢支撑|撑$|每增加|每超过|1m)/.test(it.name||''));
      const codeNote = items.filter(it => /编码[:：]|\(\d{3,6}\)$/.test(it.name||''));
      const samples = items.filter(it => /柱支撑高度超过3\.6m|电梯井壁|梁支撑高度超过3\.6m|板支撑高度超过3\.6m|每超过1m钢支撑/.test(it.name||''))
          .slice(0, 24).map(it => `${it.code} | ${it.name} | ${it.sec}`);
      return { id:p.id, name:p.name, units, sections, items: items.length,
               topSections, measureParents, measureChildren, invalidParent,
               measureTree: measureTree.slice(0, 12),
               tailCnt: tail.length, tail: tail.slice(0,8).map(it=>`${it.code} | ${it.name} | ${it.sec}`),
               leadCnt: lead.length, lead: lead.slice(0,8).map(it=>`${it.code} | ${it.name} | ${it.sec}`),
               codeNoteCnt: codeNote.length, codeNote: codeNote.slice(0,5).map(it=>`${it.code} | ${it.name}`),
               samples };
    })()''' % json.dumps(KEY, ensure_ascii=False)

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
                        return None
                    return res["result"].get("value")

    v = asyncio.run(run())
    if not v:
        return
    print(json.dumps(v, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
