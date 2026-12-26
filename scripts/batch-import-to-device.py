#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把批量测试用PDF逐份导入真机上的「工程管理相机」APP。

机制：adb push 到 /data/local/tmp → run-as 复制到 APP 私有 cache/tmp_import/<原名>
→ am start ACTION_VIEW(file://, URL编码) → MainActivity 复制到 cache/incoming
→ 网页 checkIncomingFile 读取并自动识别建工程（写入 IndexedDB）。

逐份等待网页端写入完成再投下一份，避免 pendingIncomingJson 被覆盖。
"""
import os
import subprocess
import time
import urllib.parse

ADB = r"E:\APP\工程管理相机\.workbuddy\tmp\setup\android-sdk\platform-tools\adb.exe"
PDF_DIR = r"E:\APP\工程管理相机\批量测试用PDF"
PKG = "com.gcxc.pro"
IDB = "app_webview/Default/IndexedDB/https_localhost_0.indexeddb.leveldb"
TMP_IMPORT = "cache/tmp_import"


def run(args):
    r = subprocess.run(args, capture_output=True)
    return r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace"), r.returncode


def adb(*args):
    return run([ADB, *args])


def sh(cmd):
    """把整条设备命令作为单个参数交给 adb shell（避免多层引号解析）"""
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


def ensure_app():
    if pid():
        return True
    sh("monkey -p " + PKG + " -c android.intent.category.LAUNCHER 1")
    time.sleep(3)
    return bool(pid())


def main():
    files = sorted(f for f in os.listdir(PDF_DIR) if f.lower().endswith(".pdf"))
    print(f"共 {len(files)} 份 PDF，逐份导入 {PKG}", flush=True)

    results = []
    for idx, name in enumerate(files, 1):
        path = os.path.join(PDF_DIR, name)
        size = os.path.getsize(path)
        timeout = 300 if size > 10 * 1024 * 1024 else (90 if size > 2 * 1024 * 1024 else 45)
        sh("logcat -c")
        before_idb = idb_size()
        before_inc = incoming_count()
        tag = f"[{idx}/{len(files)}] {name[:36]} ({size/1024/1024:.1f}MB)"

        if not ensure_app():
            print(f"{tag} | 失败：APP 无法启动", flush=True)
            results.append((name, "FAIL_APP"))
            continue

        # 1) push 到 /data/local/tmp
        _, err, rc = adb("push", path, "/data/local/tmp/gcxc_batch.pdf")
        if rc != 0:
            print(f"{tag} | 失败：push {err.strip()}", flush=True)
            results.append((name, "FAIL_PUSH"))
            continue

        # 2) 复制到 APP 私有 cache/tmp_import/<原名>（双引号包文件名，单引号包 sh -c）
        cp_cmd = f"run-as {PKG} sh -c 'mkdir -p {TMP_IMPORT} && cp /data/local/tmp/gcxc_batch.pdf {TMP_IMPORT}/{dq(name)}'"
        out, _, rc = sh(cp_cmd)
        if rc != 0 or "No such file" in out or "error" in out.lower():
            print(f"{tag} | 失败：cp {out.strip()}", flush=True)
            results.append((name, "FAIL_CP"))
            continue

        # 3) 投递 VIEW intent（URL 编码）
        uri = "file:///data/data/" + PKG + "/" + TMP_IMPORT + "/" + urllib.parse.quote(name, safe="")
        out, _, rc = adb("shell", "am", "start", "-a", "android.intent.action.VIEW",
                         "-d", uri, "-t", "application/pdf",
                         "-n", PKG + "/.MainActivity")
        if rc != 0 or "Error" in out:
            print(f"{tag} | 失败：am start {out.strip()}", flush=True)
            results.append((name, "FAIL_INTENT"))
            continue

        # 4) 轮询等待：incoming 增加 + IndexedDB 稳定增长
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
                    if stable >= 3:  # 连续 6s 大小不变
                        status = "OK"
                        break
                else:
                    stable = 0
            last_idb = cur_idb

        # 清理临时文件
        sh(f"run-as {PKG} sh -c 'rm -f {TMP_IMPORT}/{dq(name)}'")
        crashes = crash_lines()
        dt = time.time() - t0
        delta = idb_size() - before_idb
        note = (" 崩溃:" + crashes[-1][:100]) if crashes else ""
        print(f"{tag} | {status} 用时{dt:.0f}s IDB+{delta} incoming+{incoming_count()-before_inc}{note}", flush=True)
        results.append((name, status, delta, dt))

    print("\n=== 汇总 ===", flush=True)
    ok = sum(1 for r in results if r[1] == "OK")
    print(f"成功 {ok}/{len(results)}", flush=True)
    for r in results:
        if r[1] != "OK":
            print("  未成功:", r[0], r[1], flush=True)
    print("最终 IndexedDB 大小:", idb_size(), "incoming 文件数:", incoming_count(), "进程:", pid(), flush=True)


if __name__ == "__main__":
    main()
