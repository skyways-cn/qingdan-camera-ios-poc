# 工程管理相机

工程现场「清单管理 + 拍照留证」安卓 APP：导入 PDF / Excel / CSV / XML / 江西电子标书 `.jxztbs` / `.kc` 清单，自动生成 `单项工程 → 单位工程 → 分部分项 → 清单项` 层级；逐项现场拍照（应用内 CameraX 相机 + 水印 / 时间 / 可选定位）；查看、导出照片 ZIP 与工程 `.KC`、全部备份与恢复；支持导入归档 DWG / DXF 图纸并**在应用内直接查看**（缩放平移、图层开关、测量、文字查找、批注标记、布局切换；不联网、内置字体与解析引擎），仍保留调用本机 CAD 应用的「外部打开」；支持微信 / QQ「用其他应用打开」直接导入。

- 当前版本：**4.0**（versionCode 12），设置页「关于」可见。2.0 起看图默认为自研轻量「快速模式」（只绘制屏幕范围内图元，大图不卡顿、不易闪退），原查看器保留为「专业模式」。
- 技术栈：Vue 3 + Vite 6 + Pinia + vue-router + IndexedDB（idb）+ Capacitor 6 + 原生 Java 桥（`GcNative` / `CameraActivity`）；图纸查看使用 `@mlightcad/cad-simple-viewer`（MIT）+ `@node-projects/acad-ts`（MIT，DWG→DXF 解析，独立 Worker 且失败自动回主线程）+ three.js。**全部依赖为宽松许可（MIT 等），可闭源发布，无 GPL 组件。**
- 包名：`com.gcxc.pro`（保持不变，避免无法覆盖安装与数据丢失）。

## 快速命令

```bash
npm run bump:minor   # 小改动：版本号 +0.1（每次改动功能/内容都需要升版本）
npm run bump:major   # 大改动：整数位 +1、小数位归 0
npm run build        # 前端构建到 dist/
npx cap copy android # 复制静态资源到安卓工程
```

安卓 APK 编译需在 `C:\gcxc-build\android` 进行（中文路径规避），完整构建 / 校验 / 交付步骤见 `../开发经验.md` 第 3 节。

## 约定

- 正式名称仅使用「工程管理相机」；旧名「工程相机Pro」已废弃，不再更新或交付 `工程相机Pro.apk`。
- `使用说明.md` / `工程管理相机使用说明.docx` 仅在用户明确要求时更新。
- 完整规则、架构、踩坑与测试方法见 `../开发经验.md`（项目内 `开发经验.md` 为同一份副本）。
