# 轻剪（QingJian）

个人自用、本地优先的桌面视频剪辑工具。目标能力对齐剪映类工具的常用路径：导入素材 → 单轨时间线剪辑 → 预览 → 字幕 → 导出成片，智能字幕完全在本地完成（本地 ASR + 本地翻译，无云端 API / API Key / 上传）。

**当前仓库状态：M2 字幕与导出（含全局导出入口、字体回退与长项目优化）**。已打通「导入素材 → 单轨时间线剪辑 → 固定 1080p 画布预览 → 手动字幕/样式/SRT → 1080p 或 4K30 烧录导出」主链路；导出任务离开导出页后仍可在侧栏查看/取消，H.265 4K 源使用 1080p H.264 预览副本播放。本地 ASR/翻译在 M3–M4 接入。

## 目录

- [技术选型](#技术选型)
- [目录结构](#目录结构)
- [环境要求](#环境要求)
- [安装与运行](#安装与运行)
- [可用脚本](#可用脚本)
- [当前已实现 / 未实现](#当前已实现--未实现)
- [数据与时间模型](#数据与时间模型)
- [验证记录](#验证记录)
- [性能验收（MED-06 / POC-01）](#性能验收med-06--poc-01)
- [推送到 GitHub](#推送到-github)
- [个人使用与许可证边界](#个人使用与许可证边界)
- [已知限制](#已知限制)

## 技术选型

选型以《轻剪（个人自用版）V1 简化技术方案》（技术评审报告，2026-12-20，结论：通过，可作为 M0 开工基线）与 01/02/05/08 号产品文档为准。

| 维度 | 选型 | 依据 |
| --- | --- | --- |
| 桌面壳 | Electron + React + TypeScript，单窗口 | 评审 §3.2；06「桌面端技术栈」 |
| 进程模型 | Main + Renderer，preload 通过 `contextBridge` 暴露白名单 API | 评审 §3.1（个人单轨场景不需要独立 Media Utility 进程） |
| 媒体处理 | FFmpeg / ffprobe 由主进程 `child_process.spawn` 启动，**不随仓库提供二进制** | 评审 §3.2；M1 接入 |
| 预览 | HTML5 `<video>` / `<audio>` + DOM 字幕，双 video 预加载切换 | 评审 §3.4；M1 接入 |
| 导出 | FFmpeg 单次 `filter_complex` 直写 `.part` + 原子重命名 | 评审 §3.5；M2 已接入 |
| 数据 | 单 JSON `.qjproj`（UTF-8 + `schemaVersion`），整数毫秒 + 1/30s 帧对齐 | 评审 §3.3；02 §1 |
| 构建 | Vite（渲染进程）+ tsc（主进程）+ esbuild（preload 打包为单文件） | 本骨架落地方式；`sandbox: true` 下 preload 不能 `require` 外部模块，故打包 |
| 打包 | electron-builder，本机可用即可，不做签名 / 公证 / 自动更新 | 02 §2 M5；06「运行方式」 |
| 测试 | Vitest（shared 层纯函数：时间对齐、项目时长、时间线编辑、媒体兼容性、字幕/SRT/ASS/导出预检） | 本骨架落地方式 |

## 目录结构

```
.
├── electron/                 # 主进程（Node 侧）
│   ├── main/
│   │   ├── index.ts          # 应用入口：单实例、单窗口、路由装载
│   │   ├── ipc.ts            # typed IPC：项目读写、素材导入/定位、缺失检查、副本与 poster
│   │   ├── media.ts          # ffprobe 探测、缩略图/波形图、长 GOP 首帧 poster
│   │   ├── preview-copies.ts # H.265 4K → 1080p H.264 预览副本：生成/进度/取消/删除/重建/清理
│   │   ├── export.ts         # 导出管线：预检、ASS、输入去重、滤镜脚本、.part 原子替换、取消/残留清理
│   │   ├── fonts.ts          # Noto Sans SC 可用性检测与跨平台中文回退
│   │   ├── projects.ts       # .qjproj 保存（原子写）、1 个备份、列表与删除
│   │   └── app-media.ts      # app-media:// 协议（HTTP 206 Range，替代 file://）
│   └── preload/
│       └── index.ts          # contextBridge 暴露 window.qingjian
├── shared/                   # 主进程与渲染进程共享的契约与纯函数
│   ├── constants.ts          # 画布/导出档位/上限/音频参数/默认字幕样式
│   ├── types.ts              # .qjproj 项目 Schema
│   ├── project.ts            # 创建空项目、时长计算、上限判定
│   ├── timeline.ts           # 时间线编辑：入轨/波纹裁剪/分割/波纹删除/重排/音量
│   ├── media.ts              # 4K/编码/位深/HDR 兼容判定与 10GB 时长估算
│   ├── subtitles.ts          # 手动字幕 CRUD、0.1s 微调、合并/拆分、项目级样式
│   ├── srt.ts                # SRT 生成（UTF-8、按开始时间、不写样式）
│   ├── ass.ts                # ASS 生成（1080p 1× / 4K 2×、颜色/描边/位置/背景条）
│   ├── export.ts             # 导出规格、空间预检、4K 耗时与放大提示
│   ├── fs.ts                 # Linux/Windows/macOS 文件系统输出解析（FAT32/网络盘/同卷）
│   ├── time.ts               # 毫秒 ↔ 帧对齐、时间码、时长格式
│   └── ipc.ts                # IPC 通道、AppInfo、项目/素材/导出结果与全局导出状态类型
├── src/                      # 渲染进程（React）
│   ├── main.tsx              # React 入口
│   ├── App.tsx               # HashRouter + 四个页面
│   ├── components/           # AppShell / ExportDock（全局导出入口）/ ErrorBoundary / Toast / ConfirmDialog
│   ├── editor/               # 编辑器：状态与自动保存、素材库、字幕面板/样式/SRT、预览、检查器、时间线
│   ├── lib/api.ts            # 桌面桥接访问入口（浏览器预览时降级）
│   ├── pages/                # 首页（项目列表）/ 编辑器 / 导出 / 设置
│   └── styles/global.css     # 深色工作台样式（无 UI 框架）
├── tests/                    # Vitest：时间对齐、项目时长/上限、编辑操作、媒体兼容性、M2 字幕/SRT/ASS/导出预检
├── index.html                # 渲染进程 HTML 入口
├── vite.config.ts            # 渲染进程构建配置（base: './' 以适配 file://）
├── vitest.config.ts          # 单元测试配置
├── tsconfig.json             # 渲染进程 + shared + tests（noEmit）
├── tsconfig.node.json        # electron + shared（编译到 dist-electron）
├── electron-builder.yml      # Windows NSIS / macOS DMG / Linux dir
└── package.json
```

构建产物：`dist/`（渲染进程静态资源）、`dist-electron/`（主进程与 preload 的 CJS 产物）、`release/`（打包输出，未提交）。

## 环境要求

- Node.js **≥ 20.19.0**（Vite 7 要求；本地验证使用 Node 22.23.4）
- npm ≥ 10（仓库使用 `package-lock.json` 锁定依赖）
- 开发与运行：Windows 10+ / macOS 12+ / 常见 Linux 桌面
- 不需要 GPU；**导入素材与导出需要本机可用的 FFmpeg / ffprobe**（不随仓库提供二进制）
- 中国大陆网络下载 Electron 二进制较慢时，可设置镜像后重装依赖：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

### FFmpeg 配置

导入素材时主进程会调用 ffprobe 探测、ffmpeg 生成缩略图与波形图。查找顺序：

1. 环境变量 `QINGJIAN_FFPROBE` / `QINGJIAN_FFMPEG` 指定的绝对路径；
2. 打包后 `resources/bin/ffprobe|ffmpeg`（可选 sidecar 目录）；
3. 系统 `PATH` 中的 `ffprobe` / `ffmpeg`。

设置页会显示 ffprobe 是否可用。Linux 可直接 `sudo apt install ffmpeg`；Windows/macOS 可安装官方发行版后把可执行文件目录加入 PATH。未安装时导入会提示“无法解析媒体信息”，不影响项目打开与已有素材的剪辑。

## 安装与运行

```bash
# 1. 安装依赖（会下载 Electron 二进制）
npm install

# 2. 开发模式：Vite 渲染进程（5173）+ Electron 桌面窗口
npm run dev
```

`npm run dev` 会先编译主进程/preload（`tsc`），等待 5173 端口就绪后启动 Electron；渲染进程改动由 Vite 热更新，主进程改动需重新执行该命令。

```bash
# 生产构建（类型检查 + 渲染进程构建 + 主进程编译）
npm run build

# 启动构建后的桌面应用（需先 build）
npx electron .

# 仅预览渲染进程界面（浏览器打开 http://localhost:4173，无 IPC）
npm run preview

# 单元测试
npm run test
```

## 可用脚本

| 脚本 | 作用 |
| --- | --- |
| `npm run dev` | 并行启动 Vite 与 Electron（开发） |
| `npm run dev:renderer` | 仅启动 Vite 开发服务器（127.0.0.1:5173） |
| `npm run typecheck` | 两个 tsconfig 的 `tsc --noEmit` 类型检查 |
| `npm run build` | typecheck + 渲染进程构建 + 主进程编译 + preload 打包 |
| `npm run build:electron` | 主进程 `tsc` + preload `esbuild --bundle` |
| `npm run test` | Vitest 运行 `tests/` 下用例 |
| `npm run preview` | `vite preview` 预览构建后的界面（浏览器环境） |
| `npm run pack` | 构建后用 electron-builder 产出免安装目录（`release/`） |
| `npm run dist` | 构建后产出安装包（Windows NSIS / macOS DMG） |

## 当前已实现 / 未实现

已实现（M1 基础剪辑 + M2 字幕与导出）：

- 项目与数据
  - 首页项目列表、新建项目、打开、删除（二次确认，不删原始素材）
  - `.qjproj` 自动保存（800ms 防抖、原子写）、覆盖前保留 1 个 `.qjproj.bak`、主文件损坏时自动从备份恢复
  - 时间线纯函数：V1 紧凑入轨、波纹左/右裁剪、分割（右段源入点同步）、波纹删除、前移/后移/拖拽重排、A1 自由起点与不重叠、音量 0–200%、淡入淡出 0–5s（≤片段一半）、最短 1 帧、180 分钟上限
- 素材（MED-01/02/07）
  - 系统文件选择框多选导入；只做 ffprobe + size/mtime，不做全量 SHA-256
  - 单文件 >10GB 阻止并提示，其余文件继续导入；损坏文件单独提示，不崩溃
  - 兼容性：H.264/H.265 8bit SDR 允许；**10bit / HDR / 非 H.264、H.265 编码拒绝**并提示转码；H.265 4K 标记“需要预览副本”；>30fps 提示按 30fps 时间线处理；4K H.264 提示降采样预览
  - 缩略图（ffmpeg 首帧）与音频波形图（showwavespic）缓存到用户缓存目录；4K/编码/帧率标识；筛选、搜索
  - 素材缺失高亮：重新定位（保留素材 id 与片段引用）或移除（同时清理引用片段）
- 预览（PRV-01）
  - 固定 1080p / 16:9 画布，视频与 A1 均通过 `app-media://`（HTTP 206）读取
  - 播放/暂停、逐帧、拖动定位、时间码、回到开头；跨片段自动续播，到尾停止并回到开头
  - seek 去抖 140ms + “定位中”；4K 源与预览副本提示；按片段音量/淡入淡出实时应用（预览音量上限 100%）
  - 长 GOP seek 期间用 ffmpeg 首帧 poster 占位，seek 完成后覆盖为解码帧；控制台输出 `[perf] seek …ms` 性能日志
- 预览副本（MED-08，V1 唯一代理例外）
  - 仅 **H.265 4K 8bit SDR** 源需要 1080p H.264 副本；10bit/HDR 继续拒绝；H.264 4K 直接降采样，不生成通用代理
  - 导入后自动后台生成，素材库/检查器实时显示进度，可取消；删除/重建；设置页集中管理缓存
  - 副本缺失或生成中时不回退原片，预览区提示重建；导出始终读原片，删除副本不影响项目与 4K 导出
  - 生成写 `.part` 后原子重命名；启动清理残留 `.part`；清单 `previews/index.json` 支持重建
- 时间线交互
  - V1/A1 片段点击选中、左右裁剪手柄、A1 拖动移动、V1 拖拽交换顺序、工具栏前移/后移/分割/删除，快捷键 `S` / `Delete`
  - 检查器展示起止/时长/源入出点/素材余量，调整音量与淡化，V1/A1 完全遵循无空隙与不重叠规则
- 基础能力：`app-media://` 白名单在导入/打开项目时登记；设置页显示 ffprobe 可用性；统一 Toast、错误边界与二次确认弹窗
- 字幕（M2 / SUB-01~06）
  - 左侧「字幕」面板：在播放头新建 3 秒字幕（默认 1 帧最短、与现有字幕重叠时自动顺延到空档/轨尾），按开始时间排序，点击选中并定位
  - 检查器：文本失焦提交（空内容恢复上一个有效值）、开始/时长按 1/30s 步进、前移/后移/缩短/延长 0.1s、合并下一条、拆分、删除二次确认
  - 合并：时间取并集，中文直接拼接、英文/数字之间补空格；拆分优先按播放头、否则按文本中点，两段均 ≥1 帧
  - 项目级样式：字号 36–72 @1080p、文字/描边颜色、描边 0–6、底部/顶部/居中、背景条开关；预览 DOM 与导出 ASS 共用参数，4K 导出字号/描边/边距 2×
  - SRT：UTF-8（无 BOM）、`HH:MM:SS,mmm --> HH:MM:SS,mmm`、按开始时间排序、不写样式；空项目提示无字幕
  - ASS 默认烧录进画面，可关闭“烧录字幕”输出无字幕视频；V1 不做软字幕封装与字体导入
- 导出（M2 / EXP-01~06、JOB-03）
  - 1080p（默认）/ 4K30 两档，固定 16:9 / 30fps / H.264 8bit `yuv420p` + AAC 192kbps 48kHz 立体声 MP4，不提供编码器/码率/封装/帧率选项
  - 空间预检：1080p 需 `max(20GB, 成片×1.5)`；4K 需 `max(40GB, 成片×1.3)`，不足阻止 4K 但可一键改用 1080p；FAT32 与不同卷阻止；默认不加 faststart
  - 提示：4K 性能/内存/临时磁盘占用、预计耗时区间；时间线含 1080p 源导 4K 时提示放大画面
  - 单次 `filter_complex` 直写 `<目标>.part`，成功后原子重命名为成片；同名文件不覆盖；失败/取消清理 `.part` 与 ASS
  - 进度：阶段（准备/合成/封装）、`out_time` 百分比、`speed`、预计剩余、取消；完成显示大小与实际时长，可打开所在文件夹或再次导出
  - 启动扫描 `cache/export-jobs.json` 残留并清理 `.part`/ASS/滤镜脚本，写 `cache/export-cleanup.log`，不误删项目/素材/模型
- M2 遗留补齐
  - 全局导出入口：侧栏常驻显示导出进度/速度/阶段，离开导出页可继续查看与取消；完成后显示大小/时长并可打开所在文件夹
  - 字幕字体：优先 Noto Sans SC；Linux 用 fontconfig 检测并回退到支持中文的字体（本机回退 Noto Sans CJK SC），Windows/macOS 检查 Noto 字体文件并回退微软雅黑/苹方等；设置页与导出预检展示实际字体，缺少中文字体时阻止烧录并提示关闭烧录
  - 长项目导出优化：同一素材路径只添加一次 `-i`（输入去重）；源分辨率等于目标时跳过 `scale/pad`；单片段不再走 `concat`；滤镜图写入 `.qj-filter-<jobId>.txt` 并用 `-filter_complex_script`，规避 Windows 命令行长度上限
  - 跨平台空间预检：Linux `df -T`、Windows PowerShell CIM + `fsutil` 兜底、macOS `diskutil` + `mount` 兜底；ASS/.part/滤镜脚本均写目标目录，天然同卷；无法识别文件系统或网络盘时给出提示，不再静默

未实现（按里程碑推进）：

- M1 余项：波形 peaks 交互（当前为静态波形图）、预览副本容量提示与批量清理（当前为单条删除/设置页列表）
- 本地 ASR（M3）、本地翻译（M4）、打磨与验收（M5）
- V1 明确不做：多轨/画中画、转场、变速、调色、关键帧、软字幕封装、撤销/重做、云同步/账号/API Key

## 数据与时间模型

- 项目文件：单个 UTF-8 JSON（`.qjproj`），字段见 `shared/types.ts`；`schemaVersion` 当前为 `1`。
- 时间单位：**整数毫秒**；片段边界按 **1/30s** 帧对齐（`shared/time.ts` 的 `snapMsToFrame`）。1/30s = 33.333…ms，无法用整数毫秒精确表示，因此对齐单次误差 ≤0.5ms，预览/字幕/导出统一走同一函数，不累积漂移。
- 固定规格：画布与预览 1920×1080 / 30fps / 16:9；导出 1080p（默认）或 4K30（可选），4K 仅 H.264 8bit + AAC。
- 上限：单项目 ≤180 分钟、单文件 ≤10GB；>30 分钟按长项目提示。
- 存储位置（`app.getPath('userData')`，Linux 为 `~/.config/qingjian`）：
  - `projects/<id>.qjproj`：项目 JSON；`<id>.qjproj.bak`：上一版备份（只保留 1 个）
  - `cache/thumbs/<assetId>.jpg`、`cache/waveforms/<assetId>.png`：缩略图与波形，可清理，不影响原素材
  - `cache/previews/<assetId>.mp4` + `index.json`：H.265 4K 预览副本与清单元数据（原片路径/时长），可删除/重建
  - `cache/posters/<assetId>_<秒>.jpg`：长 GOP seek 首帧 poster（按素材最多 60 张，自动清理最旧）
  - `cache/export-jobs.json`：导出任务 ledger（`.part`/ASS 路径），成功后删除、启动时用于清理残留；`cache/export-cleanup.log`：启动清理日志
- 导出临时文件：ASS 写到目标目录的 `.qj-sub-<jobId>.ass`，滤镜图写 `.qj-filter-<jobId>.txt`，成片先写 `<目标>.mp4.part`；成功原子重命名、失败/取消删除，避免跨卷复制与半成品。
- 编辑规则：V1 数组顺序即时间线顺序，时长变化自动带动后续片段（无空隙）；A1 按 `startMs` 绝对定位，不重叠、不循环；所有边界按 1/30s 帧对齐。

> 说明：`05-开发任务拆解.md` 的 DATA-01 仍写「90kHz tick / 30fps 帧长 3000」，而技术评审报告 §3.1/§3.3 已明确 V1 放弃 90kHz tick、改用整数毫秒。骨架按**评审报告结论**实现，建议在 ARCH-01 收敛 ADR 时同步修订 05，避免数据层两套时间基准。

## 验证记录

本机（Linux，Node 22.23.4，Xvfb 虚拟显示）验证结果：

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（渲染进程 + 主进程两个 tsconfig，无报错） |
| 单元测试 | `npm run test` | 通过：7 个测试文件 / 80 个用例（时间对齐、项目时长/上限、编辑操作、媒体兼容性、M2 字幕/SRT/ASS、导出预检、跨平台文件系统解析、字体输出解析） |
| 生产构建 | `npm run build` | 通过：`dist/`（index.html + CSS 25.95kB + JS 354.91kB）、`dist-electron/`（含 `export.js`、`fonts.js` 与打包后的 preload） |
| ffprobe / 缩略图 / 波形 | Electron 主进程自测脚本 | 通过：12s H.264 视频探测为 1280×720/30fps/8bit/7.5Mbps；生成 10.5KB 缩略图与波形图；MP3 探测为 8.0s |
| 项目保存 / 备份 / 列表 | Electron 主进程自测脚本 | 通过：首次保存无备份，第二次保存生成 `.bak`；列表可读；读取正常 |
| 批量导入与拒绝分支 | Electron 主进程自测脚本 | 通过：合法视频/音频导入并生成缩略图/波形；损坏 MP4 提示“无法解析媒体信息”；11GB 稀疏文件提示“单个文件不能超过 10GB” |
| 端到端界面（CDP 驱动） | Electron + 远程调试 | 通过：项目列表 1 项；打开项目后素材卡片 2、V1 片段 2、A1 片段 1、视频 `readyState=4`、`src` 为 `app-media://`；播放推进时间码；分割产生 3 段并提示；音量改 150% 后自动保存为“已保存”；删除弹窗确认后片段数回落；无 console 异常 |
| 预览副本主流程（MED-08） | Electron 主进程自测脚本 | 通过：4K H.265 8bit（8s）生成 1080p H.264 副本 2.9MB；删除后状态 `missing` 且文件消失；重建成功；生成到 6% 时取消 → `missing`、无 `.part`；启动清理删除伪造 `.part` |
| 预览副本界面（CDP 驱动） | Electron + 远程调试 | 通过：副本缺失时提示“预览副本已删除，请重建后预览”且不播放原片；点重建 4922ms 后就绪，`src` 指向 `cache/previews/media_h265.mp4`、`readyState=4`；设置页列出 1 条 2.9MB；删除后回到重建提示；H.264 4K 片段直接播放原片、不走副本；无 console 异常 |
| 10bit 实文件拒绝 | Electron 主进程自测脚本 | 通过：4K H.265 10bit 文件被拒绝导入并提示转 SDR 8bit，未进入素材库 |
| 4K H.265 原片可解码性 | Electron 帧率测试 | Chromium 报 `MEDIA_ERR_SRC_NOT_SUPPORTED`（code 4），证实必须使用预览副本 |
| 桌面启动（构建产物） | `npx electron .` | 通过：Electron 38.8.6 / Chromium 140 启动，四个页面均可切换 |
| M2 字幕界面（CDP 驱动） | Electron + 远程调试 | 通过：新建字幕与现有 0.5–2.5s 字幕重叠时顺延到 2.5–5.5s；文本失焦提交；后移/延长 0.1s 后为 2.6s + 3.1s；样式改 64px/金色/顶部/关闭背景条，预览叠加 `font-size 21.4px`（按画布宽度换算）且位置/颜色正确；合并后文本“初始字幕新建字幕已编辑”；按播放头 1.2s 拆分为 0.5–1.2s / 1.2–5.7s；SRT 预览时间与文本正确；空文本失焦恢复；删除确认后字幕数 2→1；无 console 异常 |
| M2 SRT 导出 | Electron 保存对话框 | 通过：保存为 UTF-8 无 BOM、LF 换行，内容 `00:00:00,500 --> 00:00:01,200` 等，按开始时间排序，不含样式 |
| M2 1080p 导出（界面） | Electron + 原生保存对话框 | 通过：预检显示预计成片 8.0MB / 所需 20.0GB / 可用空间；保存后进度 8% 显示 `1.27×` 与预计剩余；完成大小 8.5MB、实际时长 00:00:08:00；`ffprobe` 为 1920×1080 H.264 `yuv420p` + AAC 48kHz 立体声，时长 8.000s（与时间线误差 0 帧）；`moov` 位于文件尾部（未加 faststart）；无 console 异常 |
| M2 烧录一致性 | 抽帧 + SSIM | 通过：烧录帧在顶部按项目样式显示金色描边字幕，4K 帧同位置且字号 2×；同一时刻未烧录版本 SSIM All=0.991774（自比 1.000000），确认字幕已写入画面；关闭烧录后画面无字幕 |
| M2 4K30 导出 | Electron IPC 管线 | 通过：3840×2160 H.264 + AAC，时长 8.000s，31.0MB；字幕按 2× 比例烧录 |
| M2 取消与清理 | Electron IPC 管线 | 通过：4K 导出进行中取消 → 收到 `canceled:true`，无 `.part`、无 `.qj-sub-*.ass`、无半成品；同名成片再次导出被拒绝（“目标文件已存在”） |
| M2 启动残留清理（JOB-03） | 重启 Electron | 通过：伪造成片 `.part`、ASS 与滤镜脚本 + ledger 后重启，启动即清理、ledger 清空，并写入 `cache/export-cleanup.log` |
| M2 全局导出入口（CDP 驱动） | Electron + 远程调试 | 通过：60 片段导出开始后离开导出页，侧栏显示“导出中 7% · 合成中 · 4.07×”；点侧栏“取消导出”后显示“导出已取消/临时文件已清理”；8s 导出完成后侧栏显示“8.2MB · 00:00:08:00”，并存在“打开所在文件夹”按钮且点击成功 |
| M2 字幕字体回退 | Electron + 抽帧 | 通过：本机无 Noto Sans SC，检测回退到 Noto Sans CJK SC；导出预检显示“Noto Sans CJK SC（回退字体）”并提示；运行中 ASS 的 `Style:` 使用 `Noto Sans CJK SC`，抽帧中文字幕正常、无方框；设置页同步显示回退状态 |
| M2 跨平台文件系统预检 | 单元测试 + Electron | 通过：本机预检显示 `virtiofs · 临时文件与目标同卷`；Linux `df`、Windows CIM/`fsutil`、macOS `diskutil`/`mount` 的解析与网络盘识别由 7 个单测覆盖（Windows/macOS 未在对应系统实机运行） |
| M2 长项目导出优化 | Electron IPC 管线 | 30 片段 × 1s（30s 成片）：优化前 30 个输入、**10.07s**；优化后 1 个去重输入，**5.91s / 6.17s / 6.07s**，约缩短 40%；滤镜图 6609 字符写入 `.qj-filter-*.txt`，导出结束后无残留 |
| 打包（Linux dir） | `npx electron-builder --dir` | 通过：`release/linux-unpacked/`（约 297MB），打包后的应用可启动并正常显示首页（M1 验证，M2 未重新打包） |

截图见 `screenshots/`（未纳入版本库）：M1 截图 `m1-home.png`、`m1-editor.png`、`m1-delete-confirm.png`、`m1-preview-copy.png`；M2 截图 `m2-editor-subtitles.png`、`m2-subtitle-created.png`、`m2-subtitle-style.png`、`m2-subtitle-merged-split.png`、`m2-srt-dialog.png`、`m2-export-precheck.png`、`m2-export-progress.png`、`m2-export-done.png`、`m2-export-frame-1s.png`、`m2-export-4k-frame-1s.png`；M2 遗留截图 `m2x-export-precheck.png`、`m2x-export-dock-progress.png`、`m2x-export-dock-canceled.png`、`m2x-export-dock-done.png`、`m2x-font-fallback-frame.png`。

> 环境说明：本机无桌面会话，使用 Xvfb 虚拟显示 + `--no-sandbox` 启动 Electron 进行验证；Electron 二进制通过 `ELECTRON_MIRROR` 镜像下载（默认源在本网络下超时）。

## 性能验收（MED-06 / POC-01）

**口径**：Linux / 5 核 / 软件解码（`--disable-gpu`）/ Xvfb；通过 `app-media://` 在 Electron 窗口内播放；每个文件先 warmup 1 次，再随机 seek 20 次（4K 文件 8–10 次），记录 `currentTime` 赋值到 `seeked` 事件的耗时。该数据**不含**应用层 140ms 去抖（去抖期间由 poster 覆盖），也不含 ffmpeg poster 生成时间。

| 素材 | 规格 | 样本 | P50 | P95 | 最大 | 验收线 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 普通 GOP | 1080p H.264 20s，GOP 1s（g=30） | 20 | 25ms | **33ms** | 36ms | ≤1500ms | 通过 |
| 长 GOP | 1080p H.264 20s，GOP 20s（g=600） | 20 | 262ms | **476ms** | 485ms | ≤3000ms | 通过 |
| 4K H.264 | 3840×2160 H.264 10s，GOP 1s | 10 | 76ms | **112ms** | 112ms | ≤1500ms | 通过（直接降采样，不生成代理） |
| 4K H.265 预览副本 | 1080p H.264 副本（8s） | 8 | 140ms | **297ms** | 297ms | ≤3000ms | 通过 |

**长 GOP 首帧 poster（ffmpeg 输入前 seek，480px JPEG）**：

| 目标时间 | 首次生成 | 命中缓存 |
| --- | --- | --- |
| 5s | 444ms | 0ms |
| 10s | 465ms | 0ms |
| 15s | 618ms | 0ms |
| 19s | 738ms | 0ms |

应用层首次长 GOP 定位 ≈ 140ms 去抖 + max(poster 738ms, seek 476ms) ≈ **0.9s**，低于 3s 验收线。

**播放帧率（3s 采样）**：4K H.264 原片 29.7fps；4K H.265 预览副本 29.9fps；4K H.265 原片在 Chromium 中 `MEDIA_ERR_SRC_NOT_SUPPORTED`（code 4），无法直接预览。

**预览副本生成**：4K H.265 8bit 8s 源 → 1080p H.264 2.9MB，点击重建到可播放约 **4.9s**（本机软件编码）。

> 限制：测试素材为 `testsrc2` 合成画面（低复杂度），真实手机 4K H.265 素材的生成耗时与 seek 延迟可能更高；上述数据用于验收口径验证，不做跨机器承诺。

## 推送到 GitHub

仓库：<https://github.com/AlfredGao2025/AlfredGao_Project_1>（公开空仓库，默认分支 `main`）。

本次任务环境未挂载该仓库，也没有可用的推送凭据（无 GitHub Token / SSH Key），因此**只完成了本地 `git init` 与提交，未推送到远端**。可在具备凭据的机器上执行：

```bash
# 方式一：HTTPS + Personal Access Token
git remote add origin https://github.com/AlfredGao2025/AlfredGao_Project_1.git
git branch -M main
git push -u origin main

# 方式二：SSH（需已配置 SSH Key）
git remote add origin git@github.com:AlfredGao2025/AlfredGao_Project_1.git
git branch -M main
git push -u origin main
```

推送前请确认远端仍为空仓库（若已有初始提交，先 `git pull --rebase origin main`）。

## 个人使用与许可证边界

- 本项目定位个人自用，不对外分发或销售；不分发安装包、源码或项目文件。一旦对外分发，需重新评估许可。
- FFmpeg（含 libx264，GPL）、whisper.cpp（MIT）、Whisper 模型（MIT）、Opus-MT（CC-BY-4.0）、Noto Sans SC（OFL）的许可说明将在应用「关于」页与 DOC-01 中列出。
- H.264 专利：个人非商业使用实际风险低，本节不构成法律意见。

## 已知限制

- 导出同一时间只允许 1 个任务；侧栏全局入口可在当前应用会话内查看/取消/打开成片，但应用重启后状态不保留（启动会清理未完成任务残留）。
- 同一素材的 `-i` 已去重，但每个片段仍有独立 trim 滤镜链；片段极多时长滤镜图仍线性增长（已改用 `-filter_complex_script` 规避命令行长度上限，编码耗时仍随片段数增加）。
- ASS 字体固定 Noto Sans SC，未随仓库打包；缺失时 Linux 通过 fontconfig 回退、Windows/macOS 按系统字体文件回退，字形可能与 Noto 不完全一致。Windows/macOS 的字体检测分支尚未在对应系统实机验证。
- 空间预检按文档使用固定 20GB（1080p）/40GB（4K）下限，小项目也会被要求较高可用空间；Linux 用 `df -T`、Windows 用 PowerShell CIM/`fsutil`、macOS 用 `diskutil`/`mount`，均失败时提示“未能识别文件系统”并按可用空间判断。Windows/macOS 分支未实机验证。
- 字幕为单轨 S1、项目级样式，不支持逐条样式、字体、动画、软字幕封装；V1 明确不做。
- 预览副本生成速度依赖 CPU 与源时长（本机 8s 4K H.265 约 4.9s）；长素材首次导入需等待后台生成完成才能预览该素材。
- 预览副本只生成视频轨（音频保留 AAC 128k）；极端多音轨/多视频轨素材不在 V1 范围。
- 长 GOP seek 的 poster 是 480px 占位图，seek 完成前画面精度低于最终解码帧；超过 3s 的极端素材仍可能体感等待。
- 设置页可逐条删除/重建副本，暂无按大小上限自动清理与容量统计。
- 音频波形为 `showwavespic` 渲染的静态图（仅解码前 5 分钟），不是可交互 peaks。
- 预览中片段音量 >100% 只能按 100% 播放（HTMLMediaElement 上限），导出按实际增益映射。
- 项目重命名、撤销/重做未提供（撤销为 V1 明确不做）。
- 仅验证了 Linux 上的运行与 `dir` 级打包；Windows NSIS / macOS DMG 需在对应平台执行 `npm run dist`（未做签名/公证）。
- 未接入 whisper.cpp / marian 二进制与本地模型。
