#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把指定单份 PDF 重新导入真机 APP（复用 batch-import-to-device.py 机制）。

机制：adb push → run-as 复制 cache/tmp_import/<原名> → am start VIEW(file:// URL编码)
→ MainActivity 复制到 cache/incoming → 网页 checkIncomingFile 识别建工程。
等待策略：incoming 增加 + IndexedDB 大小连续稳定，完成后打印 CDP 工程数。
"""
import os
import subprocess
import sys
import time
import urllib.parse

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
PKG = "com.gcxc.pro"
IDB = "app_webview/Default/IndexedDB/https_localhost_0.indexeddb.leveldb"
TMP_IMPORT = "cache/tmp_import"


def run(args):
    r = subprocess.run(args, capture_output=True)
    return r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace"), r.returncode


def adb(*args):
    return run([ADB, *args])


def sh(cmd):
    return adb("shell", cmd)


def dq(s):
    return '"' + s + '"'


def idb_size():
    out, _, _ = sh(f"run-as {PKG} sh -c 'cat {IDB}/* 2>/dev/null | wc -c'")
    try:
        return int(out.strip())
    except Exception:
        return 0


def incoming_count():
    out, _, _ = sh(f"run-as {PKG} sh -c 'ls -1 cache/incoming 2>/dev/null | wc -l'")
    try:
        return int(out.strip())
    except Exception:
        return 0


def pid():
    out, _, _ = sh("pidof " + PKG)
    return out.strip()


def crash_lines():
    out, _, _ = sh("logcat -d -t 200")
    return [l for l in out.splitlines()
            if "FATAL EXCEPTION" in l or "AndroidRuntime" in l or "copyIncomingFile failed" in l]


def main():
    if len(sys.argv) < 2:
        print("用法: python scripts/import-one-to-device.py <PDF完整路径>")
        return
    path = sys.argv[1]
    if not os.path.isfile(path):
        print("文件不存在:", path)
        return
    name = os.path.basename(path)
    size = os.path.getsize(path)
    tag = f"{name} ({size/1024/1024:.1f}MB)"
    print(f"导入 {tag}", flush=True)

    if not pid():
        sh("monkey -p " + PKG + " -c android.intent.category.LAUNCHER 1")
        time.sleep(3)
    sh("logcat -c")
    before_idb = idb_size()
    before_inc = incoming_count()
    print(f"导入前 IDB={before_idb} incoming={before_inc}", flush=True)

    # 1) push
    _, err, rc = adb("push", path, "/data/local/tmp/gcxc_batch.pdf")
    if rc != 0:
        print("失败 push:", err.strip())
        return

    # 2) 复制到 APP 私有 cache/tmp_import
    cp_cmd = f"run-as {PKG} sh -c 'mkdir -p {TMP_IMPORT} && cp /data/local/tmp/gcxc_batch.pdf {TMP_IMPORT}/{dq(name)}'"
    out, _, rc = sh(cp_cmd)
    if rc != 0 or "No such file" in out or "error" in out.lower():
        print("失败 cp:", out.strip())
        return

    # 3) 投递 VIEW intent
    uri = "file:///data/data/" + PKG + "/" + TMP_IMPORT + "/" + urllib.parse.quote(name, safe="")
    out, _, rc = adb("shell", "am", "start", "-a", "android.intent.action.VIEW",
                     "-d", uri, "-t", "application/pdf",
                     "-n", PKG + "/.MainActivity")
    if rc != 0 or "Error" in out:
        print("失败 am start:", out.strip())
        return

    # 4) 轮询等待
    timeout = 300
    t0 = time.time()
    stable = 0
    last_idb = before_idb
    inc_seen = False
    status = "TIMEOUT"
    while time.time() - t0 < timeout:
        time.sleep(2)
        if not pid():
            status = "CRASH"
            break
        cur_idb = idb_size()
        cur_inc = incoming_count()
        if cur_inc > before_inc:
            inc_seen = True
        if inc_seen and cur_idb > before_idb:
            if cur_idb == last_idb:
                stable += 1
                if stable >= 4:  # 连续 8s 大小不变
                    status = "OK"
                    break
            else:
                stable = 0
        last_idb = cur_idb

    sh(f"run-as {PKG} sh -c 'rm -f {TMP_IMPORT}/{dq(name)}'")
    crashes = crash_lines()
    dt = time.time() - t0
    delta = idb_size() - before_idb
    note = (" 崩溃:" + crashes[-1][:100]) if crashes else ""
    print(f"结果 {status} 用时{dt:.0f}s IDB+{delta} incoming+{incoming_count()-before_inc}{note}", flush=True)


if __name__ == "__main__":
    main()
