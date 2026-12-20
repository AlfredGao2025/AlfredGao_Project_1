# 轻剪（QingJian）

个人自用、本地优先的桌面视频剪辑工具。目标能力对齐剪映类工具的常用路径：导入素材 → 单轨时间线剪辑 → 预览 → 字幕 → 导出成片，智能字幕完全在本地完成（本地 ASR + 本地翻译，无云端 API / API Key / 上传）。

**当前仓库状态：M1 基础剪辑（含 MED-08 预览副本与长 GOP poster）**。已打通「导入素材 → 单轨时间线剪辑 → 固定 1080p 画布预览 → 自动保存/备份」主链路，H.265 4K 源使用 1080p H.264 预览副本播放；手动字幕、导出、本地 ASR/翻译分别在 M2–M4 接入。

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
| 导出 | FFmpeg 单次 `filter_complex` 直写 `.part` + 原子重命名 | 评审 §3.5；M2 接入 |
| 数据 | 单 JSON `.qjproj`（UTF-8 + `schemaVersion`），整数毫秒 + 1/30s 帧对齐 | 评审 §3.3；02 §1 |
| 构建 | Vite（渲染进程）+ tsc（主进程）+ esbuild（preload 打包为单文件） | 本骨架落地方式；`sandbox: true` 下 preload 不能 `require` 外部模块，故打包 |
| 打包 | electron-builder，本机可用即可，不做签名 / 公证 / 自动更新 | 02 §2 M5；06「运行方式」 |
| 测试 | Vitest（shared 层纯函数：时间对齐、项目时长、时间线编辑、媒体兼容性） | 本骨架落地方式 |

## 目录结构

```
.
├── electron/                 # 主进程（Node 侧）
│   ├── main/
│   │   ├── index.ts          # 应用入口：单实例、单窗口、路由装载
│   │   ├── ipc.ts            # typed IPC：项目读写、素材导入/定位、缺失检查、副本与 poster
│   │   ├── media.ts          # ffprobe 探测、缩略图/波形图、长 GOP 首帧 poster
│   │   ├── preview-copies.ts # H.265 4K → 1080p H.264 预览副本：生成/进度/取消/删除/重建/清理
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
│   ├── time.ts               # 毫秒 ↔ 帧对齐、时间码、时长格式
│   └── ipc.ts                # IPC 通道、AppInfo、项目与素材结果类型、app-media 地址
├── src/                      # 渲染进程（React）
│   ├── main.tsx              # React 入口
│   ├── App.tsx               # HashRouter + 四个页面
│   ├── components/           # AppShell / ErrorBoundary / Toast / ConfirmDialog
│   ├── editor/               # 编辑器：状态与自动保存、素材库、预览、检查器、时间线
│   ├── lib/api.ts            # 桌面桥接访问入口（浏览器预览时降级）
│   ├── pages/                # 首页（项目列表）/ 编辑器 / 导出 / 设置
│   └── styles/global.css     # 深色工作台样式（无 UI 框架）
├── tests/                    # Vitest：时间对齐、项目时长/上限、编辑操作、媒体兼容性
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
- 不需要 GPU；**M1 需要本机可用的 FFmpeg / ffprobe**（不随仓库提供二进制）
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

已实现（M1 第一批，MED-01/02/07、MED-06 基础、TL-02、PRV-01、AUD-01、DATA-02）：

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

未实现（按里程碑推进）：

- M1 余项：波形 peaks 交互（当前为静态波形图）、预览副本容量提示与批量清理（当前为单条删除/设置页列表）
- 手动字幕、字幕样式、SRT、ASS 烧录与 1080p/4K30 导出（M2）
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
- 编辑规则：V1 数组顺序即时间线顺序，时长变化自动带动后续片段（无空隙）；A1 按 `startMs` 绝对定位，不重叠、不循环；所有边界按 1/30s 帧对齐。

> 说明：`05-开发任务拆解.md` 的 DATA-01 仍写「90kHz tick / 30fps 帧长 3000」，而技术评审报告 §3.1/§3.3 已明确 V1 放弃 90kHz tick、改用整数毫秒。骨架按**评审报告结论**实现，建议在 ARCH-01 收敛 ADR 时同步修订 05，避免数据层两套时间基准。

## 验证记录

本机（Linux，Node 22.23.4，Xvfb 虚拟显示）验证结果：

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（渲染进程 + 主进程两个 tsconfig，无报错） |
| 单元测试 | `npm run test` | 通过：4 个测试文件 / 48 个用例（时间对齐、项目时长/上限、入轨/裁剪/分割/波纹删除/重排、音量淡化夹紧、4K/10bit/HDR/60fps 兼容判定、10GB 上限与码率估算） |
| 生产构建 | `npm run build` | 通过：`dist/`（index.html + CSS 20.33kB + JS 325.47kB）、`dist-electron/`（含 `preview-copies.js`） |
| ffprobe / 缩略图 / 波形 | Electron 主进程自测脚本 | 通过：12s H.264 视频探测为 1280×720/30fps/8bit/7.5Mbps；生成 10.5KB 缩略图与波形图；MP3 探测为 8.0s |
| 项目保存 / 备份 / 列表 | Electron 主进程自测脚本 | 通过：首次保存无备份，第二次保存生成 `.bak`；列表可读；读取正常 |
| 批量导入与拒绝分支 | Electron 主进程自测脚本 | 通过：合法视频/音频导入并生成缩略图/波形；损坏 MP4 提示“无法解析媒体信息”；11GB 稀疏文件提示“单个文件不能超过 10GB” |
| 端到端界面（CDP 驱动） | Electron + 远程调试 | 通过：项目列表 1 项；打开项目后素材卡片 2、V1 片段 2、A1 片段 1、视频 `readyState=4`、`src` 为 `app-media://`；播放推进时间码；分割产生 3 段并提示；音量改 150% 后自动保存为“已保存”；删除弹窗确认后片段数回落；无 console 异常 |
| 预览副本主流程（MED-08） | Electron 主进程自测脚本 | 通过：4K H.265 8bit（8s）生成 1080p H.264 副本 2.9MB；删除后状态 `missing` 且文件消失；重建成功；生成到 6% 时取消 → `missing`、无 `.part`；启动清理删除伪造 `.part` |
| 预览副本界面（CDP 驱动） | Electron + 远程调试 | 通过：副本缺失时提示“预览副本已删除，请重建后预览”且不播放原片；点重建 4922ms 后就绪，`src` 指向 `cache/previews/media_h265.mp4`、`readyState=4`；设置页列出 1 条 2.9MB；删除后回到重建提示；H.264 4K 片段直接播放原片、不走副本；无 console 异常 |
| 10bit 实文件拒绝 | Electron 主进程自测脚本 | 通过：4K H.265 10bit 文件被拒绝导入并提示转 SDR 8bit，未进入素材库 |
| 4K H.265 原片可解码性 | Electron 帧率测试 | Chromium 报 `MEDIA_ERR_SRC_NOT_SUPPORTED`（code 4），证实必须使用预览副本 |
| 桌面启动（构建产物） | `npx electron .` | 通过：Electron 38.8.6 / Chromium 140 启动，四个页面均可切换 |
| 打包（Linux dir） | `npx electron-builder --dir` | 通过：`release/linux-unpacked/`（约 297MB），打包后的应用可启动并正常显示首页 |

截图见 `screenshots/`（未纳入版本库）：`m1-home.png`、`m1-editor.png`、`m1-delete-confirm.png`、`m1-preview-copy.png`。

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

- 手动字幕、导出、本地 ASR/翻译尚未接入（M2–M4）。
- 预览副本生成速度依赖 CPU 与源时长（本机 8s 4K H.265 约 4.9s）；长素材首次导入需等待后台生成完成才能预览该素材。
- 预览副本只生成视频轨（音频保留 AAC 128k）；极端多音轨/多视频轨素材不在 V1 范围。
- 长 GOP seek 的 poster 是 480px 占位图，seek 完成前画面精度低于最终解码帧；超过 3s 的极端素材仍可能体感等待。
- 设置页可逐条删除/重建副本，暂无按大小上限自动清理与容量统计。
- 音频波形为 `showwavespic` 渲染的静态图（仅解码前 5 分钟），不是可交互 peaks。
- 预览中片段音量 >100% 只能按 100% 播放（HTMLMediaElement 上限），导出会按实际增益映射（M2 实现）。
- 项目重命名、字幕轨编辑、撤销/重做均未提供（撤销为 V1 明确不做）。
- 仅验证了 Linux 上的运行与 `dir` 级打包；Windows NSIS / macOS DMG 需在对应平台执行 `npm run dist`（未做签名/公证）。
- 未接入 whisper.cpp / marian 二进制与本地模型。
- 无撤销/重做（V1 决策：自动保存 + 1 个备份 + 删除确认，V1.1 改进）。
