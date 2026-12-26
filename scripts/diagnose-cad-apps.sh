#!/bin/bash
# 真机诊断：找出手机上能打开 DWG/DXF 的 app，以及各 MIME + URI 组合实际匹配到谁。
# 关键：CAD app 多用 pathPattern + */* 注册，只有 URI 带 .dwg 后缀才能命中。
# 用法：手机 USB 调试连上后，Agent 直接运行本脚本。

ADB="E:/APP/工程管理相机/.workbuddy/tmp/setup/android-sdk/platform-tools/adb.exe"
TEST_URI="file:///sdcard/Download/__probe.dwg"

echo "==================== 1. 已连接设备 ===================="
"$ADB" devices -l

echo ""
echo "==================== 2. 设备基本信息 ===================="
echo -n "型号: "; "$ADB" shell getprop ro.product.model
echo -n "Android: "; "$ADB" shell getprop ro.build.version.release
echo -n "SDK: "; "$ADB" shell getprop ro.build.version.sdk

echo ""
echo "==================== 3. 第三方应用包名（CAD/图纸/压缩/文件/WPS） ===================="
"$ADB" shell pm list packages -3 | sed 's/^package://' | grep -iE "cad|dwg|dxf|autocad|gstar|图纸|看图|zarchiver|rar|zip|file|wps|office|document" | sort -u

echo ""
echo "==================== 4. 带 .dwg 后缀 URI 的匹配（关键，测 pathPattern） ===================="
echo "测试 URI: $TEST_URI"
for mime in "application/acad" "application/x-acad" "application/dwg" "application/x-dwg" "application/autocad_dwg" "application/dxf" "image/vnd.dwg" "image/vnd.dxf" "application/octet-stream"; do
  line=$("$ADB" shell cmd package resolve-activity --brief -a android.intent.action.VIEW -d "$TEST_URI" -t "$mime" 2>&1 | grep -vE "^$" | head -1)
  echo "  $mime  =>  ${line:-<无匹配>}"
done

echo ""
echo "==================== 5. 不指定 MIME、仅 URI 后缀的匹配 ===================="
"$ADB" shell cmd package resolve-activity --brief -a android.intent.action.VIEW -d "$TEST_URI" 2>&1 | grep -vE "^$" | head -8

echo ""
echo "==================== 6. 列出所有能处理 VIEW+dwg URI 的 app（含重复） ===================="
"$ADB" shell cmd package query-activities --brief -a android.intent.action.VIEW -d "$TEST_URI" 2>&1 | grep -vE "^$" | head -30

echo ""
echo "==================== 7. 查看某个候选 app 的 intent-filter ===================="
echo "手动运行: adb shell dumpsys package <包名> | grep -A60 'Activity filters'"
echo "示例:     adb shell dumpsys package <包名> | grep -iE 'dwg|mimeType|pathPattern|scheme'"
