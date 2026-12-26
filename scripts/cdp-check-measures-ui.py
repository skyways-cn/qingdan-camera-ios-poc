#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通过 WebView CDP 校验真机单位工程页「措施项目 → 可折叠子分部 → 清单项」的嵌套渲染。

流程：找到指定工程中名称匹配的单位工程 → 跳转其页面 → 定位「措施项目」父分部卡片 →
点击展开 → 断言子分部折叠头出现 → 展开首个「含清单项」的普通分部（非措施）对比 → 展开首个子分部校验清单项。
用法：python scripts/cdp-check-measures-ui.py [工程关键字] [单位关键字]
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

KEY = sys.argv[1] if len(sys.argv) > 1 else "返乡"
UNIT_KEY = sys.argv[2] if len(sys.argv) > 2 else "食堂"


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
      const KEY = %s, UNIT_KEY = %s;
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const req = indexedDB.open('EngineeringCameraDB');
      const db = await new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error) });
      const all = await new Promise((res, rej) => { const q = db.transaction('projects','readonly').objectStore('projects').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error) });
      const p = all.find(x => (x.name || '').includes(KEY));
      if (!p) return { err: 'project not found' };
      let sid = '', uid = '', uname = '', singleName = '';
      outer:
      for (const sp of (p.singles || [])) for (const u of (sp.units || [])) {
        if ((u.name || '').includes(UNIT_KEY)) { sid = sp.id; uid = u.id; uname = u.name; singleName = sp.name; break outer }
      }
      if (!uid) return { err: 'unit not found' };
      location.hash = '#/project/' + p.id + '/single/' + sid + '/unit/' + uid;
      await sleep(1600);
      const sections = [...document.querySelectorAll('.tree > .section')];
      const measure = document.querySelector('.tree > .section.section-measure');
      const info = {
        hash: location.hash,
        unitName: uname,
        singleName,
        sectionCount: sections.length,
        hasMeasureCard: !!measure,
        measureBadge: measure ? (measure.querySelector('.section-header .tag-measure')?.textContent || '') : '',
        measureTitle: measure ? (measure.querySelector('.section-header .node-title')?.textContent || '') : '',
        subBeforeClick: measure ? measure.querySelectorAll('.sub-header').length : -1
      };
      if (!measure) return info;
      // 统一从「折叠」状态开始测试（页面状态可能沿用上次会话的展开状态）
      if (info.subBeforeClick > 0) {
        measure.querySelector('.section-header').click();
        await sleep(400);
      }
      info.subAfterClose = measure.querySelectorAll('.sub-header').length;
      measure.querySelector('.section-header').click();
      await sleep(400);
      const subHeaders = [...measure.querySelectorAll('.sub-header')];
      info.subAfterClick = subHeaders.length;
      info.subTitles = subHeaders.map(h => (h.querySelector('.node-title')?.textContent || '') + ' | ' + ([...h.querySelectorAll('.tag')].map(t => t.textContent).join(',')));
      info.itemsVisibleBeforeSubClick = [...measure.querySelectorAll('.item-list')].filter(el => el.offsetParent !== null).length;
      // 展开第一个子分部
      const firstSub = subHeaders[0];
      if (firstSub) {
        firstSub.click();
        await sleep(400);
        const subItemList = firstSub.nextElementSibling;
        const isOpenList = !!subItemList && subItemList.classList && subItemList.classList.contains('item-list') && subItemList.offsetParent !== null;
        info.firstSubExpanded = isOpenList;
        info.firstSubItemCount = isOpenList ? subItemList.querySelectorAll('.item-row').length : 0;
        info.firstSubFirstItem = isOpenList ? ((subItemList.querySelector('.item-name') || subItemList.querySelector('.ls-name'))?.textContent || '').trim() : '';
        info.hasAddItemBtn = isOpenList ? !!subItemList.querySelector('.add-btn') : false;
        info.landscape = isOpenList ? !!subItemList.querySelector('.ls-head') : false;
        // 再次点击折叠：清单项列表应从 DOM 隐藏
        firstSub.click();
        await sleep(300);
        info.firstSubCollapsedAgain = measure.querySelectorAll('.item-row').length === 0;
      }
      return info;
    })()''' % (json.dumps(KEY, ensure_ascii=False), json.dumps(UNIT_KEY, ensure_ascii=False))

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
                        return None
                    return res["result"].get("value")

    v = asyncio.run(run())
    if v is not None:
        print(json.dumps(v, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
