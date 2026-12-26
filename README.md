# 轻剪（QingJian）

个人自用、本地优先的桌面视频剪辑工具。目标能力对齐剪映类工具的常用路径：导入素材 → 单轨时间线剪辑 → 预览 → 字幕 → 导出成片，智能字幕完全在本地完成（本地 ASR + 本地翻译，无云端 API / API Key / 上传）。

**当前仓库状态：M5 打磨（V1 收口）**。已打通「导入素材 → 单轨时间线剪辑 → 固定 1080p 画布预览 → 手动字幕/样式/SRT → 1080p 或 4K30 烧录导出 → 本地 ASR → 本地翻译/校对」主链路。M5 在 M1–M4 之上补齐：**统一任务中心**（导出/识别/翻译/模型下载/预览副本统一记录阶段、分片/批次、`out_time`、`speed`、进度与预计剩余，并统一取消）、**取消杀进程树**（Windows `taskkill /T /F`、POSIX 负 PID）、长项目/4K 资源与导出页提示复核、**真实媒体探测统一 ffprobe**（解析函数可单测，文件名不再参与兼容性判定）、**Windows 安装包（NSIS + portable）内置 ASR small 与 Opus-MT int8 模型**（首启校验复制、可删除/恢复）、打包资源目录与隐私/许可说明。模型 `.bin` 与运行时仍不随仓库提供；本机已完成一次真实模型验收（whisper.cpp v1.9.6 + 官方 ggml-base、CTranslate2 int8 Opus-MT en→zh）：**10 分钟真实语音识别 51.2s（WER 7.8%）**、**200 行翻译约 2.5s**，均远低于验收线；译文属“可读草稿”级、需人工校对。数据与局限见[真实模型验收](#真实模型验收本地实测)。

> 说明：产品文档把翻译排在 M4。M3 已提前落地翻译引擎骨架、批处理与检查点；M4 继续补齐 `TR-03/TR-04` 的回写策略、校对与单条重译，以及 `TR-05` 的进度/内存提示。真实 Opus-MT 推理质量与性能已在本地 int8 模型上实测，结论为“速度达标、质量可读但需校对”。

## 目录

- [技术选型](#技术选型)
- [目录结构](#目录结构)
- [环境要求](#环境要求)
- [安装与运行](#安装与运行)
- [可用脚本](#可用脚本)
- [当前已实现 / 未实现](#当前已实现--未实现)
- [数据与时间模型](#数据与时间模型)
- [验证记录](#验证记录)
- [M5 全量验收（AC-01~19）](#m5-全量验收ac-0119)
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
| 测试 | Vitest（shared 层纯函数：时间对齐、项目时长、时间线编辑、媒体兼容性、字幕/SRT/ASS/导出预检、ASR 分块去重与翻译批次/检查点） | 本骨架落地方式 |
| 智能字幕 | whisper.cpp CLI（可选 `QINGJIAN_WHISPER`）+ ASR base/small/medium 模型；Opus-MT int8（可选 `QINGJIAN_OPUS_RUNNER`）；真实引擎不可用时用内置演示引擎，界面明确标注 | 02 §M3/M4；06 Q04/Q05 |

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
│   │   ├── models.ts         # 本地模型仓库：状态/体积/磁盘检查、下载续传、导入/删除、whisper/Opus 运行时检测
│   │   ├── asr.ts            # 语音识别任务：V1 原声提取、10 分钟切块/5 秒重叠、asr-job.json 检查点续跑/取消
│   │   ├── translate.ts      # 翻译任务：200 行/批、tr-job.json 检查点、失败项重试、单条重译、译文回写结构
│   │   ├── task-gate.ts      # ASR / 翻译 / 模型下载长任务互斥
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
│   ├── models.ts             # ASR 三档 + Opus-MT 模型目录、状态判定、体积/磁盘检查（纯函数）
│   ├── asr.ts                # ASR 分块计划、重叠去重、30fps 对齐导入、耗时估算（纯函数）
│   ├── translate.ts          # 翻译批次/检查点/续跑/部分失败/回写模式/单条重译来源（纯函数 + 演示词典）
│   ├── fs.ts                 # Linux/Windows/macOS 文件系统输出解析（FAT32/网络盘/同卷）
│   ├── time.ts               # 毫秒 ↔ 帧对齐、时间码、时长格式
│   └── ipc.ts                # IPC 通道、AppInfo、项目/素材/导出结果与全局导出状态类型
├── src/                      # 渲染进程（React）
│   ├── main.tsx              # React 入口
│   ├── App.tsx               # HashRouter + 四个页面
│   ├── components/           # AppShell / ExportDock（全局导出入口）/ ErrorBoundary / Toast / ConfirmDialog
│   ├── editor/               # 编辑器：状态与自动保存、素材库、字幕面板/样式/SRT、智能字幕弹窗、预览、检查器、时间线
│   ├── lib/api.ts            # 桌面桥接访问入口（浏览器预览时降级）
│   ├── pages/                # 首页（项目列表）/ 编辑器 / 导出 / 设置
│   └── styles/global.css     # 深色工作台样式（无 UI 框架）
├── tests/                    # Vitest：时间/项目/编辑/媒体/字幕/导出预检 + M3 模型、ASR 分块去重、翻译批次检查点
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
2. 打包后 `resources/bin/ffprobe|ffmpeg`（Windows 安装包已内置，含 whisper-cli）；
3. 系统 `PATH` 中的 `ffprobe` / `ffmpeg`。

设置页会显示 ffprobe 是否可用。Linux 可直接 `sudo apt install ffmpeg`；Windows/macOS 可安装官方发行版后把可执行文件目录加入 PATH。未安装时导入会提示“无法解析媒体信息”，不影响项目打开与已有素材的剪辑。

### 本地模型与真实引擎（可选）

V1 的 Windows 安装包**内置默认组合**（ASR small + Opus-MT int8，约 257MB，见[Windows 安装包](#windows-安装包内置模型)）：首启从安装包复制到用户数据目录 `models/`（Windows 为 `%APPDATA%\qingjian\models`，Linux 为 `~/.config/qingjian/models`），按内置 SHA-256 校验，无需联网。模型 `.bin` 不随仓库提交；其余档位（base / medium）仍按下述方式下载或导入。模型管理与下载源在设置页「本地模型」或编辑器「智能字幕」弹窗中操作：

- **离线导入**：点击“导入本地模型”，选择 ggml / ONNX 文件；导入会复制到 `models/` 并记录 SHA-256 与体积（`models/manifest.json`，标记为本地导入、未与官方 manifest 比对）。
- **下载源（可选）**：设置 `QINGJIAN_MODEL_BASE_URL` 后可按文件名下载（`ggml-base-q5_1.bin`、`ggml-small-q5_1.bin`、`ggml-medium-q5_0.bin`、`opus-mt-int8.bin`），支持 `.part` 续传；可用 `QINGJIAN_MODEL_SHA256_ASR_SMALL` 等环境变量指定期望 SHA-256。
- **whisper.cpp**：设置 `QINGJIAN_WHISPER` 指向 `whisper-cli`（或确保其在 PATH 中），并准备所选档位模型；主进程按 `-m <model> -f <wav> -oj -of <prefix>` 调用并解析 JSON。
- **Opus-MT 运行时**：设置 `QINGJIAN_OPUS_RUNNER` 指向外部 runner；接口约定为 `--model <file> --input <json> --output <json> --target zh [--source en|ja]`，输入 `{ lines: string[] }`，输出等长 JSON 字符串数组。
- **兜底**：真实引擎/模型不可用时，界面显示“未检测到 whisper.cpp / Opus-MT 运行时”与“模型未下载”，开始按钮禁用；勾选“使用演示引擎”后可跑通分块、检查点、续跑、入轨与翻译回写，结果明确标注“演示引擎 / [演示]”。本机已完成真实模型实测（whisper.cpp base + CTranslate2 int8 Opus-MT，纯 CPU），数据见[真实模型验收](#真实模型验收本地实测)；演示引擎仅用于没有模型时的流程验证。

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
| `npm run fetch:binaries` | 按固定 SHA-256 下载/解压 sidecar 二进制到 `resources/bin`（FFmpeg、whisper.cpp、VC 运行库） |
| `npm run fetch:opus` | 按固定 SHA-256 准备内置翻译 runner 的 Python 运行时（`resources/opus/python`） |
| `npm run fetch:models` | 按固定 SHA-256 下载内置模型到 `resources/models`（可复现构建） |
| `npm run pack` | 构建后用 electron-builder 产出免安装目录（`release/`） |
| `npm run pack:win` | 构建后产出 Windows NSIS + portable 安装包（`release/`） |
| `npm run dist` | 构建后按 `electron-builder.yml` 的 `win` 目标打包 |

## Windows 安装包（内置模型与运行时）

范围：**只做 Windows**（NSIS 安装包 + portable 免安装版）；macOS 的 dmg/zip 与对应打包脚本、CI job 已在本分支移除，不再产出。基线为 `main` 的 `6ada2a5` + 本分支打包改动。

```bash
# 1. 安装依赖
npm install

# 2. 下载 sidecar 二进制（FFmpeg 9.1 static + whisper.cpp v1.8.2 + VC 运行库，约 214MB，按固定 SHA-256 校验）
node scripts/fetch-binaries.mjs

# 3. 准备内置翻译 runner 的 Python 运行时（Python 3.10 embed + CTranslate2/SentencePiece/NumPy，约 135MB）
node scripts/fetch-opus-runner.mjs

# 4. 下载内置模型（ASR small + Opus-MT int8，约 257MB，按固定 SHA-256 校验）
node scripts/fetch-models.mjs

# 5. 构建 + 打包（Windows 上可同时出 NSIS 与 portable）
npm run pack:win
```

产物（`release/`，已 gitignore，不入库）：

| 产物 | 说明 |
| --- | --- |
| `release/qingjian-0.1.0-win-x64-setup.exe` | NSIS 安装包（可选安装目录、非管理员安装、带卸载器） |
| `release/qingjian-0.1.0-win-x64-portable.exe` | 免安装单文件版 |
| `release/win-unpacked/` | 解包目录，便于核对包内资源，也是安装后的实际体积 |

- 包内资源：
  - `resources/bin/`：`ffmpeg.exe` / `ffprobe.exe`（FFmpeg 9.1-essentials static x64，**GPLv3**）、`whisper-cli.exe` + `whisper.dll` + `ggml.dll` + `ggml-base.dll` + `ggml-cpu.dll`（whisper.cpp **v1.8.2** 官方 Windows x64，MIT）、`msvcp140.dll` / `vcruntime140.dll` / `vcruntime140_1.dll`（VC++ 2015-2022 14.44.35211.0，app-local 再分发），附 `README.txt`（版本/来源/许可/SHA-256）与 `SHA256SUMS.txt`。
  - `resources/models/`：`ggml-small-q5_1.bin`、`opus-mt-int8.bin`、`README.txt`、`SHA256SUMS.txt`。
  - `resources/opus/`：内置 Opus-MT 翻译 runner（`runner.py` + Python 3.10 embeddable + CTranslate2 4.9.4 / SentencePiece / NumPy / PyYAML + `spm/` 分词模型 + `ct2/` 词表），主进程自动定位，无需 `QINGJIAN_OPUS_RUNNER`；版本/来源/许可见 `resources/opus/README.txt`。
  - `resources/PRIVACY.txt`。
- 体积：sidecar 约 214MB + 内置翻译 runner 约 135MB + 内置模型约 257MB + Electron 运行时/前端约 100MB；解包目录实测 942MB，portable 约 403MiB、NSIS 约 427MiB（见实测记录）。
- 模型来源与许可：whisper small 来自 `ggerganov/whisper.cpp` 官方发布（OpenAI Whisper，MIT）；Opus-MT 为 `Helsinki-NLP/opus-mt-en-zh` 的 CTranslate2 int8 转换版（**CC-BY-4.0**，署名见 `resources/PRIVACY.txt` 与 `resources/models/README.txt`，模型主页 <https://huggingface.co/Helsinki-NLP/opus-mt-en-zh>）。
- 构建环境：Windows 上 `npm run pack:win` 同时产出 NSIS 与 portable；Linux/macOS 上 NSIS 需要 wine（本容器 wine 不可用，见下）。CI 为 `.github/workflows/build-installers.yml`（`windows-latest`：`npm test` → `fetch-binaries` → `fetch-models` → `electron-builder --win nsis portable`）。

已知限制：

- 安装包**未签名**，首次运行会触发 SmartScreen 提示（更多信息 → 仍要运行）；无自动更新。
- 翻译开箱可用（英→中），但**内置模型只有 en→zh**：源语言选日语会明确报错（需另配 ja→zh 模型）；翻译结果为机器草稿。`QINGJIAN_OPUS_RUNNER` 仍可作为外部 runner 覆盖。
- 内置 Python 运行时（Windows embeddable）与 CTranslate2 只做了文件/SHA-256 与 Linux 同版本依赖下的翻译验证，**未在真实 Windows 上执行**。
- whisper.cpp 为官方 **v1.8.2** Windows 预编译（v1.9.6 无 Windows 资产；Linux 验收用的 v1.9.6 源码编译不适用于 Windows），CLI 调用参数一致，但未在真实 Windows 上跑过识别。
- Opus-MT 没有公开的等价 CTranslate2 int8 转换产物，CI 需通过仓库变量 `QINGJIAN_OPUS_MODEL_URL` 提供，否则 CI 产物只内置 whisper small（本地构建已内置真实文件）。
- 内置于安装包的模型只覆盖默认组合（small + Opus）；base/medium 仍需下载或导入。
- 本容器无法执行 Windows 二进制、也无法运行 32 位 NSIS 桩：`ffmpeg.exe` / `whisper-cli.exe` 只做了 PE 架构（x86-64）与依赖 DLL 静态核对，NSIS 包未在本机安装验证。

### 实测构建记录（2026-12-21，Linux 交叉构建）

环境：Linux（5 核 CPU、无 GPU、无 root）、Node 22.23.4、electron 38.8.6、electron-builder 26.18.1；基线 `main` `6ada2a5` + 本分支。

```bash
npm run build
npx electron-builder --win portable --x64 --publish never
# NSIS：本机 wine 无法运行 32 位安装桩，改用 electron-builder 自带纯 JS 卸载器提取路径
QINGJIAN_NSIS_JS_UNINSTALLER=true npx electron-builder --win nsis --x64 --publish never
```

> `QINGJIAN_NSIS_JS_UNINSTALLER` 是只存在于本机 `node_modules` 的临时开关（走 electron-builder 在 macOS Catalina 上用的 `UninstallerReader` 纯 JS 路径），没有提交；CI 在 Windows 上走正常 NSIS 流程。

| 产物 | 体积 | SHA-256 |
| --- | --- | --- |
| `release/qingjian-0.1.0-win-x64-portable.exe` | 422,563,756 字节（约 403MiB） | `9d5abbc49e3b359225946af991fd8bc01dae7a292de8185a414c23a095e7a4fe` |
| `release/qingjian-0.1.0-win-x64-setup.exe`（NSIS） | 447,932,731 字节（约 427MiB） | `1855c40a89bbe8800b6c0165c72ee62d805a1368c1d3d7b980cfda65b5790bd9` |
| `release/win-unpacked/`（安装后大致体积） | 942MB | — |
| `resources/opus/`（Python 3.10 embed + CTranslate2 4.9.4 + SentencePiece/NumPy/PyYAML + 词表/分词） | 约 135MB | 见 `resources/opus/README.txt` |
| `resources/bin/ffmpeg.exe` | 110,590,976 字节 | `ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07` |
| `resources/bin/ffprobe.exe` | 110,374,912 字节 | `df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08` |
| `resources/bin/whisper-cli.exe` | 481,280 字节 | `dc1648751878e91acb5cfaa69bd85cff64ede44497a108844ad9d4f106cb14e8` |
| 内置模型 `ggml-small-q5_1.bin` | 190,085,487 字节 | `ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb` |
| 内置模型 `opus-mt-int8.bin` | 79,567,635 字节 | `327584c20bb83c7e89d595bcfa30b6ef3771c10816f707e892c4bbb1f808a8fb` |

包内核对（`release/win-unpacked/resources`）：`app.asar`、`PRIVACY.txt`、`models/{ggml-small-q5_1.bin, opus-mt-int8.bin, README.txt, SHA256SUMS.txt}`、`bin/{ffmpeg.exe, ffprobe.exe, whisper-cli.exe, whisper.dll, ggml*.dll, msvcp140.dll, vcruntime140*.dll, README.txt, SHA256SUMS.txt}`、`elevate.exe`。

首启播种实测（`XDG_CONFIG_HOME` 指向空目录启动应用）：

- 首次启动自动复制两个模型并写 `models/manifest.json`：`source=builtin`、`verified=true`、体积与 SHA-256 与内置记录一致；`models/builtin-seeded.json` 记录 `["asr-small","opus-mt-int8"]`。
- 设置页“删除”后文件消失；**重启不会静默还原**（marker 生效）；调用“恢复内置”后文件重建，状态 `ready`、文案“安装包内置（已按内置 SHA-256 校验）”。
- 界面核对（CDP + 截图）：设置页显示“安装包内置”徽标与“恢复内置”按钮，两个模型均为“已就绪”；侧栏任务中心不会出现假的“模型下载”条目。

翻译 runner 实测（Linux + 同版本 CTranslate2 4.8.1 执行 `resources/opus/runner.py`，模型与词表与包内一致）：

- 首次运行自动在模型目录建 `.opus-mt-int8-ct2/`（硬链接 model.bin + `config.json` + `shared_vocabulary.json`），不复制 80MB。
- `"Hello, this is a short test." → "你好,这是个短试"`、`"The weather is nice today." → "今天天气不错"`，质量属可读草稿。
- 关键坑：词表必须用 CT2 转换版的 `shared_vocabulary.json`（行序与权重一致），按 spm piece 顺序现生成会输出乱码；该词表与 `config.json` 取自公开仓库 `gaudi/opus-mt-en-zh-ctranslate2`（CC-BY-4.0）。

wine 与 NSIS 的三次尝试（均未成功运行安装桩）：

1. 无系统 wine，`--win nsis` 报 `spawn wine ENOENT`；
2. 下载 Kron4ek wine 10.0 amd64：`wine` 为 32 位 ELF、缺 32 位 loader；`wine64` 可运行，但安装桩无输出挂起（`wine cmd /c echo` 也挂起，说明本容器 PE 执行环境不可用）；
3. 换 `wine-10.0-amd64-wow64` 与 electron-builder 官方 `toolsets.wine=1.0.1`（wine 11）：前者安装桩挂起，后者报 `failed to load ntdll.dll error c0000135`。
   结论：本容器无法通过 wine 生成/验证 NSIS 卸载器；改用 electron-builder 自带的纯 JS `UninstallerReader`（macOS Catalina 同款路径）提取卸载器后成功打包，产物体积 395MiB，含 `__uninstaller.exe` 载荷与 blockmap。

Windows 运行步骤：

1. 校验安装包：`Get-FileHash .\qingjian-0.1.0-win-x64-setup.exe -Algorithm SHA256`，与上表一致。
2. 运行安装包（未签名 → SmartScreen 选“更多信息 → 仍要运行”），选择安装目录；或直接运行 portable 版（首次启动解压到临时目录，稍慢）。
3. 首启会把 `resources\models` 的两个模型复制到 `%APPDATA%\qingjian\models` 并校验（约 257MB，需几秒磁盘时间）。
4. 打开“设置 → 本地模型”，确认 ASR small 与 Opus-MT 为“已就绪 / 安装包内置”，引擎检测显示 whisper.cpp 可用（来自 `resources\bin`）；ffprobe 显示可用。
5. 新建项目 → 导入视频（H.264/H.265 8bit SDR，≤10GB）→ 时间线剪辑 → 智能字幕“语音识别”（真实引擎，无需联网）。
6. 翻译：直接可用（英→中），主进程自动调用 `resources\opus\python\python.exe runner.py`，无需环境变量；选日语源会明确提示需另配模型。
7. 导出 1080p 或 4K30（内置 ffmpeg 直接调用，无需系统安装 FFmpeg）。

## 当前已实现 / 未实现

已实现（M1 基础剪辑 + M2 字幕与导出 + M3 ASR + M4 翻译校对 + M5 打磨）：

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
- 智能字幕（M3 / ASR-01~06、UI-SUB-01；翻译按用户要求提前落地 ASR-04/TR-01~05）
  - 模型仓库：ASR base/small/medium 三档（默认 small，无 large）+ Opus-MT int8；展示体积区间、占用空间、`.part` 可续传、SHA-256、磁盘预检（默认组合约 350–500MB，建议预留 ≥1GB）；未配置下载源时禁用下载并提示“导入本地模型/演示引擎”，V1 不提供 large/Qwen
  - 模型可用性检测：whisper.cpp（`QINGJIAN_WHISPER` 或 PATH）与 Opus-MT runner（`QINGJIAN_OPUS_RUNNER`）分别检测；模型缺失/损坏/未下载时状态可读，真实引擎不可用时必须显式勾选演示引擎才能开始
  - 语音识别：只提取 V1 视频轨原声（按片段顺序、裁剪后拼接并映射回时间线），A1 不参与；中/英/日自动检测或手动指定；单片段 >10 分钟按 10 分钟切块、相邻块 5 秒重叠；每块写 `asr-job.json`（块状态/相对时间/文本），重启或取消后从第一个未完成块继续，按时间窗口 + 文本归一化去重；取消/失败删除当前块 WAV、保留检查点，不修改项目字幕
  - 识别进度：阶段（准备/提取音频/识别/合并）、块序号与视频片段序号、预计剩余、可选 `speed`；耗时超过预估时提示“切换 base”并可继续等待或取消；长项目（>30 分钟）提示耗时与可取消
  - 识别导入：结果预览（语言/引擎/段数/前 30 段），30fps 帧对齐、裁到项目时长、最短 1 帧；替换现有字幕（有字幕时二次确认）或追加（重叠跳过并计数）；识别结果直接写入 S1，可继续用手动字幕校对/合并/拆分/微调
  - 字幕翻译：仅翻译非中文原文（中→中跳过），固定目标中文；每 200 行/批写 `tr-job.json`，取消/失败从第一个未完成批继续，已完成批不重跑；单行失败保留原文并标记，支持“重试失败项”；应用译文后 `text` 为译文、`sourceText` 保留原文，可再次导出 SRT
  - 界面：左侧字幕面板新增“智能字幕”入口；弹窗分「语音识别 / 翻译字幕」，显示模型状态与体积口径、演示引擎开关、语言/导入方式、进度/取消/续跑、结果预览与应用/导入；设置页新增「本地模型」面板（下载/取消/导入/删除/刷新/磁盘与引擎检测）
  - 检测点与清理：`cache/asr/<projectId>/asr-job.json`、`cache/translate/<projectId>/tr-job.json`，清除检查点不影响项目与已有字幕；退出应用终止子进程，检查点保留供下次续跑
- 翻译校对与单条重译（M4 / TR-03、TR-04、TR-05、ASR-07、UI-SUB-02）
  - 应用前校对：翻译结果每行同时显示只读原文与可编辑译文，应用前可直接修改；清空编辑框回退到本次翻译结果
  - 三种回写方式：保留原文并标记失败（默认，可重试）、仅导入成功行（失败行不动）、全部保留原文（放弃本次译文）；成功后 `sourceText`/`sourceLang` 保留原文与源语言
  - 失败与重试：失败行保留原文并标记“译失败”，支持整批“重试失败项”或手动填写译文后按成功行导入；单条重译失败给出具体原因
  - 单条重译：检查器显示“原文（只读）/译文（可编辑）”，可只重译当前条；重新取 `sourceText` 而不是旧译文，中文原文直接拒绝；真实引擎不可用时，若用户已在智能字幕勾选演示引擎（确认状态持久化）或该条已是演示结果，则继续用演示引擎，否则明确报错
  - 结构编辑：合并/拆分保留两段 `sourceText` 与 `sourceLang`，时间微调沿用 SUB-02；编辑译文不清空原文；空译文失焦恢复上一个有效值；SRT 导出使用译文
  - 进度与资源提示：翻译批次/行进度、速度（行/秒）、已用时、预计剩余、取消；显示“small≈0.5GB + Opus≈0.3GB 常驻串行”与内存不足提示，长项目提示 180 分钟约 2000–3000 行/20–30 分钟；V1 不提供 large-v3/Qwen
- M5 打磨（QA-02~07、DOC-01）
  - 统一任务中心：订阅导出/ASR/翻译/模型下载/预览副本事件，收敛为同一种任务快照（阶段、分片/批次/`out_time`、`speed`、进度、预计剩余、可取消）；侧栏常驻展示，离开页面后仍可查看与取消；结束后保留最近 6 条并可关闭
  - 统一取消：按任务类型分发；导出删 `.part`/ASS/滤镜脚本，ASR/翻译保留检查点并删当前块 WAV，模型下载保留 `.part`，预览副本删 `.part`；取消/退出统一杀进程树（Windows `taskkill /T /F`、POSIX 负 PID 进程组）
  - 真实媒体探测统一 ffprobe：`shared/media.ts` 的 `parseFfprobeJson` 负责流选择、位深/HDR/帧率/码率解析；文件名与扩展名只用于展示和前置提示，不参与兼容性判定；新增 6 条解析单测（4K/10bit/HDR/29.97fps/封面图流/非法 JSON）
  - 长项目与 4K 提示复核：导出页在 >30 分钟时提示耗时/临时磁盘随时间增长（3 小时 1080p 约 9–13GB、4K 约 20–50GB）；导出预检文案补齐 4K 需 40–65GB、6–10 小时、内存 2–4GB/建议 16GB；编辑器/智能字幕提示沿用既有阈值
  - 打包：`electron-builder.yml` 增加 `resources/bin` sidecar 目录（打包后位于 `resources/bin`，主进程优先读取 ffmpeg/ffprobe/whisper-cli），未放置时回退环境变量/PATH；Windows 安装包已放入 FFmpeg 9.1 static、whisper.cpp v1.8.2 与 VC 运行库（`scripts/fetch-binaries.mjs` 按固定 SHA-256 准备）；翻译 runner 随包内置 Python 3.10 embed + CTranslate2，主进程自动定位（`resources/opus`，`scripts/fetch-opus-runner.mjs` 准备），不再依赖 `QINGJIAN_OPUS_RUNNER`
  - 内置模型：Windows 安装包内置 ASR small（`ggml-small-q5_1.bin`，190,085,487 字节）与 Opus-MT int8（`opus-mt-int8.bin`，79,567,635 字节）；首启按内置 SHA-256 复制到 `models/` 并写 `manifest.json`（`source=builtin`），无需联网；设置页新增“安装包内置”标记与“恢复内置”按钮，删除后不会被静默还原（`models/builtin-seeded.json`），详见[Windows 安装包](#windows-安装包内置模型)
  - 说明与隐私：README 与设置页补充“全部本机处理、无云端 API/Key/上传”，联网仅发生在主动下载模型；列明 FFmpeg/whisper.cpp/Whisper/Opus-MT/Noto Sans SC 许可与个人自用边界

未实现（按里程碑推进）：

- M1 余项：波形 peaks 交互（当前为静态波形图）、预览副本容量提示与批量清理（当前为单条删除/设置页列表）
- M4 真实模型验收剩余项：只测了英文语音与英→中翻译（中文语音、日→中翻译未测）；本机无 GPU/`--disable-gpu`，CUDA/Metal 分支未验证；10 分钟素材由 118s 真实语音循环生成，只代表耗时口径、不代表内容多样性；`ggml-base-q5_1.bin` 实际是官方 f16 base（体积 148MB），Opus 侧用的是 CTranslate2 int8 转换版，量化前后质量未做对照
- M5 遗留：Windows 安装包未在真实 Windows 上运行验证（同一构建代码在 Linux 上验证了内置模型播种/删除/恢复；取消进程树 `taskkill /T /F`、字体检测、文件系统预检仍未实机验证）；本容器 wine 无法执行 PE，NSIS 包的本机安装验证与 Windows 上 whisper 识别均未实测（安装包由 electron-builder 纯 JS 卸载器路径产出）；官方模型下载源未验证（本地 HTTP 源已覆盖下载/取消/续传/SHA/恢复代码路径）；180 分钟项目与 3 小时 4K 导出仍为边界样本 + 短片换算（见 [M5 全量验收](#m5-全量验收ac-0119)），未做真实 6–10 小时连续导出；预览播放帧率与 seek P95 因无显示服务器未实测
- V1 明确不做：多轨/画中画、转场、变速、调色、关键帧、软字幕封装、撤销/重做、云同步/账号/API Key

## 数据与时间模型

- 项目文件：单个 UTF-8 JSON（`.qjproj`），字段见 `shared/types.ts`；`schemaVersion` 当前为 `1`。
- 时间单位：**整数毫秒**；片段边界按 **1/30s** 帧对齐（`shared/time.ts` 的 `snapMsToFrame`）。1/30s = 33.333…ms，无法用整数毫秒精确表示，因此对齐单次误差 ≤0.5ms，预览/字幕/导出统一走同一函数，不累积漂移。
- 固定规格：画布与预览 1920×1080 / 30fps / 16:9；导出 1080p（默认）或 4K30（可选），4K 仅 H.264 8bit + AAC。
- 上限：单项目 ≤180 分钟、单文件 ≤10GB；>30 分钟按长项目提示。
- 翻译字幕字段：`text` 为当前显示文本（翻译后为译文），`sourceText` 保留原文，`sourceLang` 记录原文语言，`translated`/`translationFailed` 标记状态；`lang` 在翻译后为 `zh`，单条重译按 `sourceLang` 取原文。旧项目缺少 `sourceLang` 时按文本推断（假名→ja、拉丁字母→en）。
- 存储位置（`app.getPath('userData')`，Linux 为 `~/.config/qingjian`）：
  - `projects/<id>.qjproj`：项目 JSON；`<id>.qjproj.bak`：上一版备份（只保留 1 个）
  - `cache/thumbs/<assetId>.jpg`、`cache/waveforms/<assetId>.png`：缩略图与波形，可清理，不影响原素材
  - `cache/previews/<assetId>.mp4` + `index.json`：H.265 4K 预览副本与清单元数据（原片路径/时长），可删除/重建
  - `cache/posters/<assetId>_<秒>.jpg`：长 GOP seek 首帧 poster（按素材最多 60 张，自动清理最旧）
  - `cache/export-jobs.json`：导出任务 ledger（`.part`/ASS 路径），成功后删除、启动时用于清理残留；`cache/export-cleanup.log`：启动清理日志
  - `models/<文件名>` + `models/manifest.json`：本地模型与校验记录（SHA-256/体积/来源）；`.part` 为未完成下载（可续传），`.importing` 为导入中间文件（启动清理）
  - `cache/asr/<projectId>/asr-job.json`：ASR 检查点（块计划、状态、相对时间/文本、签名）；同目录 `chunk-*.wav` 为当前块临时音频，完成/取消后删除
  - `cache/translate/<projectId>/tr-job.json`：翻译检查点（200 行/批、行结果、失败标记、签名）；`batch-*-in/out.json` 为真实 Opus runner 临时文件，批次结束删除
- 导出临时文件：ASS 写到目标目录的 `.qj-sub-<jobId>.ass`，滤镜图写 `.qj-filter-<jobId>.txt`，成片先写 `<目标>.mp4.part`；成功原子重命名、失败/取消删除，避免跨卷复制与半成品。
- 编辑规则：V1 数组顺序即时间线顺序，时长变化自动带动后续片段（无空隙）；A1 按 `startMs` 绝对定位，不重叠、不循环；所有边界按 1/30s 帧对齐。

> 说明：`05-开发任务拆解.md` 的 DATA-01 仍写「90kHz tick / 30fps 帧长 3000」，而技术评审报告 §3.1/§3.3 已明确 V1 放弃 90kHz tick、改用整数毫秒。骨架按**评审报告结论**实现，建议在 ARCH-01 收敛 ADR 时同步修订 05，避免数据层两套时间基准。

## 验证记录

本机（Linux，Node 22.23.4，Xvfb 虚拟显示）验证结果：

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过（渲染进程 + 主进程两个 tsconfig，无报错） |
| 单元测试 | `npm run test` | 通过：11 个测试文件 / 116 个用例（时间对齐、项目时长/上限、编辑操作、媒体兼容性、**ffprobe JSON 解析**、M2 字幕/SRT/ASS、导出预检与**长项目/4K 提示**、跨平台文件系统解析、字体输出解析、M3 模型状态/磁盘、ASR 分块去重/对齐导入、翻译批次/检查点/回写、M4 回写模式/单条重译来源/译文合并拆分、**M5 进程树取消**） |
| 生产构建 | `npm run build` | 通过：`dist/`（index.html + CSS 29.53kB + JS 388.65kB）、`dist-electron/`（含 `asr.js`、`translate.js`、`models.js`、`task-gate.js`、`task-center.js`、`process-tree.js` 与打包后的 preload） |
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
| M3 模型与异常提示（CDP 驱动） | Electron + 远程调试 | 通过：弹窗显示默认组合“约 350–500MB / 以 POC-03 manifest 为准”、small 未下载、whisper.cpp 未检测到、未配置 `QINGJIAN_MODEL_BASE_URL` 的离线提示；未勾选演示引擎时“开始识别”禁用；勾选后才可开始；设置页「本地模型」显示 4 个条目、磁盘检查与引擎状态 |
| M3 ASR 分块/取消/续跑/入轨（CDP 驱动） | Electron + 21 分钟 H.264 测试视频 | 通过：按 10 分钟/5 秒重叠切成 3 块；首块完成后取消 → 检查点状态 `canceled`、保留 1 块/150 段、当前块 WAV 删除；继续识别从第 2 块开始，最终 316 段（重叠去重后有序不重叠）；导入 S1 后项目 316 条字幕，面板计数一致 |
| M3 翻译批次/续跑/部分失败 | Electron IPC 管线 | 通过：2600 行按 200 行/批切 13 批；完成首批后取消 → 检查点保留 1 批/200 行；再次开始 `resumed=true`、已完成批不重跑，最终 2600 行/13 批/0 失败且 id 无重复；含 `[[FAIL]]` 的 3 行项目 → 1 行失败、其余 2 行正常，失败行保留错误信息；`retryFailed` 复用检查点 |
| M3 翻译应用（CDP 驱动） | Electron + 远程调试 | 通过：316 行英文演示字幕全部生成中文译文；应用后 316 条字幕 `translated=true`、`sourceText` 保留英文原文、字幕列表显示“译”标记；中文字幕跳过规则由单测覆盖 |
| M3 演示引擎说明 | Electron 弹窗 | 演示识别/翻译结果均带“演示引擎 / [演示]”标注；未配置真实引擎时开始按钮禁用、勾选后才可开始（真实引擎实测见“真实模型验收”） |
| M4 翻译结果校对与应用（CDP 驱动） | Electron + 远程调试 | 通过：4 条英文字幕（含 1 条 `[[FAIL]]`）演示翻译后，结果预览 4 行原文+可编辑译文；应用前修改第二行译文被保留；应用后 3 行 `translated=true`、`sourceText`/`sourceLang` 保留、失败行 `translationFailed=true` 且保留原文；三种回写方式选项齐全 |
| M4 检查器校对/单条重译（CDP 驱动） | Electron + 远程调试 | 通过：检查器显示只读原文与可编辑译文；译文清空失焦恢复有效值；单条重译从 `sourceText` 重新生成、原文不变；失败行重译给出 `[[FAIL]]` 具体原因并保留原文 |
| M4 合并/拆分/SRT（CDP 驱动） | Electron + 远程调试 | 通过：合并后 `sourceText` 同时包含两条原文且保留 `sourceLang=en`；拆分后两段均保留原文/源语言；SRT 预览使用译文 |
| M4 常驻内存提示 | Electron 设置页 | 通过：显示“内存可用：small（约 0.5GB）与 Opus（约 0.3GB）常驻串行；V1 不支持 large-v3”，并展示空闲内存与磁盘检查；实测 whisper base 峰值 RSS 约 380MB、CT2 int8 Opus runner 约 660MB（含 Python/CT2 运行时），Opus 口径偏乐观（见风险） |
| M5 统一任务中心（主进程冒烟脚本） | Electron headless + 真实 20s 1080p 导出（中文路径 + 烧录字幕） | 通过：中文文件名/中文输出路径可探测并导出；任务中心记录 `kind=export / state=running / stage=合成中 / progress=4% / out_time=0.7s / total=20s / speed=1.4× / eta≈13.8s`；统一 `cancelTask` 后任务变为 `canceled` 并提示“临时文件已清理”，`.part`/ASS/滤镜脚本均无残留 |
| M5 进程树取消（单测） | `npx vitest run tests/process-tree.test.ts` | 通过：POSIX 子进程以独立进程组启动，负 PID `SIGKILL` 后 178ms 内退出；Windows `taskkill /T /F` 分支未在实机覆盖 |
| M5 ffprobe 解析（单测） | `npm run test` | 通过：4K H.264、29.97fps、H.265 10bit、HDR（PQ/HLG/BT.2020）、纯音频/封面图流、非法 JSON 共 6 例；真实探测只走 ffprobe JSON |
| M5 打包（Linux dir） | `npm run pack` | 通过：`release/linux-unpacked` 约 297MB，`resources/bin` 随包复制；打包后应用 `--headless` 启动无崩溃（仅无 DBus/GPU 的环境告警） |
| 真实 ASR 验收（whisper.cpp base，CDP 驱动） | Electron + 真实语音 | 通过：2 分钟素材（118.47s）12.6s/22 段/WER 8.66%；**10 分钟素材 51.2s**/111 段/1 块/语言检测 en，远低于 12 分钟验收线；界面标记 whisper.cpp、无演示标注 |
| 真实翻译验收（Opus-MT int8，CDP 驱动） | Electron + CTranslate2 | 通过：22 条真实 ASR 字幕 3s 完成（6.8 行/秒、0 失败、`engine=opus`、界面标记 Opus-MT int8）；应用后 `translated=true` 且保留 `sourceText`；200 行 runner 实测 2.2–2.5s（含启动 4.7–5.2s），远低于 2 分钟；质量见“真实模型验收” |
| 打包（Linux dir） | `npx electron-builder --dir` | 通过：`release/linux-unpacked/`（约 297MB），打包后的应用可启动并正常显示首页（M1 验证，M2 未重新打包） |

截图见 `screenshots/`（未纳入版本库）：M1 截图 `m1-home.png`、`m1-editor.png`、`m1-delete-confirm.png`、`m1-preview-copy.png`；M2 截图 `m2-editor-subtitles.png`、`m2-subtitle-created.png`、`m2-subtitle-style.png`、`m2-subtitle-merged-split.png`、`m2-srt-dialog.png`、`m2-export-precheck.png`、`m2-export-progress.png`、`m2-export-done.png`、`m2-export-frame-1s.png`、`m2-export-4k-frame-1s.png`；M2 遗留截图 `m2x-export-precheck.png`、`m2x-export-dock-progress.png`、`m2x-export-dock-canceled.png`、`m2x-export-dock-done.png`、`m2x-font-fallback-frame.png`；M3 截图 `m3-01-dialog.png`、`m3-02-model-missing.png`、`m3-03-asr-progress.png`、`m3-04-canceled.png`、`m3-05-asr-result.png`、`m3-06-imported.png`、`m3-07-translate-config.png`、`m3-08-translate-result.png`、`m3-09-editor-translated.png`、`m3-10-settings-models.png`；M4 截图 `m4-01-translate-result.png`、`m4-02-applied.png`、`m4-03-proofread.png`、`m4-04-retranslate-failed.png`、`m4-05-merged-split.png`、`m4-06-srt.png`、`m4-07-settings-memory.png`；真实模型验收截图 `m4-real-01-asr-2min.png`、`m4-real-02-asr-10min.png`、`m4-real-03-tr-result.png`、`m4-real-04-tr-applied.png`。

> 环境说明：本机无桌面会话，使用 Xvfb 虚拟显示 + `--no-sandbox` 启动 Electron 进行验证；Electron 二进制通过 `ELECTRON_MIRROR` 镜像下载（默认源在本网络下超时）。

## 真实模型验收（本地实测）

> 环境：Linux / 5 核 CPU（无 GPU）/ `--disable-gpu` / Xvfb；whisper.cpp v1.9.6（源码编译），模型为官方 `ggml-base.bin`（f16，147,951,465 字节，按应用约定命名为 `ggml-base-q5_1.bin`——**文件名沿用，内容不是 q5_1 量化版**）；翻译为 `Helsinki-NLP/opus-mt-en-zh` 的 CTranslate2 int8 版（`model.bin` 79,567,635 字节，`source.spm`/`target.spm` 与官方 SHA-256 一致），运行时 `ctranslate2 4.8.1` + `sentencepiece`。
> 语音素材为 LibriSpeech 真实英文朗读（`hf-internal-testing/librispeech_asr_dummy`，73 条），按整句拼接、句间 0.8s 静音；10 分钟素材由其中 118s 循环生成。下列数字均由真实引擎产出，未使用演示引擎。

### ASR（whisper.cpp + ggml-base，CPU，auto 语言检测）

| 调用方式 | 音频 | 耗时 | 实时倍率 | 语言检测 | WER |
| --- | --- | --- | --- | --- | --- |
| CLI `whisper-cli` | 118s | 10.2s | 11.6× | en（p=0.9998） | 7.48% |
| CLI `whisper-cli` | **600s** | **49.2s** | **12.2×** | en（p=0.9998） | 7.80%（前 5 循环） |
| 应用内（CDP 驱动） | 118s | 12.6s | 9.4× | en | 8.66% |
| 应用内（CDP 驱动） | **600s** | **51.2s** | **11.7×** | en | — |

- 验收线 10 分钟素材 ≤12 分钟：**实测 51.2s，约为上限的 7%**，余量充足；应用内比 CLI 多约 2s（FFmpeg 提取 WAV + IPC + 检查点写入）。
- WER 口径：转大写、去标点、`MISTER→MR` 后按词计算（编辑距离 / 参考词数），参考 254 词；未做数字/缩写归一化，严格 WER 可能略低。
- 体感：连续朗读基本逐句正确；专有名词（Birkett Foster、Linnell、Michelangelo）与生僻词（similes→“similarly”、finish→“Finnish”）偶有错词；10 分钟连续识别无漂移、无重复幻觉。
- 峰值内存：whisper base（f16）约 380MB RSS。

### 翻译（Opus-MT int8 / CTranslate2，CPU，英→中）

| 场景 | 行数 | 纯推理 | 端到端（含进程/模型加载） | 速度 | 失败行 |
| --- | --- | --- | --- | --- | --- |
| runner CLI | 200 | 2.15–2.47s | 4.7–5.2s | 约 85 行/秒 | 0 |
| runner CLI | 800 | 8.05s | 9.5s | 约 100 行/秒 | 0 |
| 应用内（CDP 驱动，单批） | 22 | — | 约 3s | 6.8 行/秒（界面统计，含批处理与检查点） | 0 |

- 验收线 200 行 ≤2 分钟：**实测约 5s（含进程启动），约为上限的 4%**。
- 参数：`intra_threads=4–5`、`beam_size=2`、`no_repeat_ngram_size=3`；beam=1 再快约 40%，但个别句子更生硬。
- 质量（人工审阅 200 行 + 22 条真实 ASR 字幕）：
  - 通顺：`Still I will proudly declare that there is something queer about it.` → `我仍然自豪地宣布,有 怪异的东西。`
  - 生硬：`As for etchings, there are two kinds, British and foreign.` → `至于雕刻,有两种英国和外国的`
  - 断裂（ASR 半句导致）：`He has graved oats, whether Sir Frederick…` → `他吃过麦片弗雷德里克·雷顿爵士的作品是否真的是希腊语`
- 主要问题：①被切成半句时译文常断裂/语义漂移；②长句易漏译后半段；③搭配生硬、偶有重复（`他最痛苦地哀痛地哀哀叹离婚`）；④中文标点与空格不规范（runner 已清理汉字间空格）。
- 结论：**可作初稿/占位，不能直接交付**；M4 的“应用前逐条改译文 + 单条重译”正对应这一质量水位。
- 峰值内存：runner 进程约 660MB RSS（int8 模型 79.5MB，其余为 CTranslate2/Python 运行时与线程工作区），高于文档“Opus≈0.3GB”的估算。

截图：`screenshots/m4-real-01-asr-2min.png`、`m4-real-02-asr-10min.png`、`m4-real-03-tr-result.png`、`m4-real-04-tr-applied.png`。

### 联调踩坑

- CTranslate2 转换版 `config.json` 为 `add_source_eos=false`，源端不手动补 `</s>` 时该模型会输出 `你好,你好,你好…` 这类重复幻觉；补上即恢复，`beam_size`/`repetition_penalty` 都不是根因。runner 已内置并注释。
- HuggingFace 直连不稳定（TLS/断流后模型截断，whisper 报 “expected 245 tensors, got 239”），改用 `hf-mirror.com` 并按 LFS 声明体积校验后可用。
- `librispeech_asr_dummy` 的 parquet（9.7MB）足够做质量与耗时验收，无需下载 337MB 的 openslr 全集。

## M5 全量验收（AC-01~19）

> 验收对象：`main` 的 `1c93b2f`；验收工作在 `verify/m5-acceptance` 分支，只新增 `verify/` 脚本与结果，**未改业务代码**。
> 环境：Linux / 5 核 / 无 GPU / 无显示服务器；Node 22.23.4、Electron 38.8.6、ffmpeg 7.1.6；磁盘可用约 1.4TB。

### 验收方式

全部用例可重复执行，测试媒体由 ffmpeg 合成（不提交媒体文件）：

```bash
npm run build
bash verify/media.sh      # 生成 8 个测试媒体（4K H.264/H.265、10bit/HDR、60fps、25 分钟长音频等）
bash verify/run-all.sh    # 9 个套件、76 条用例，结果写入 verify/acceptance-results.json
```

- `verify/pure-cases.cjs`（36 条）：真实 ffprobe + 共享层纯函数（导入判定、180 分钟、空间预检、ASS 两套比例、ASR 分块、翻译批次/续跑、无空隙时间线、音量淡化）。
- `verify/main-flows.cjs`（19 条）：Electron 主进程真实执行项目保存/备份恢复、1080p 与 4K 导出、取消清理、`app-media://` Range、H.265 4K 预览副本生成/取消/删除/重建。
- `verify/asr-resume.cjs`（run1/2/3，8 条）：**三个独立 Electron 进程**模拟应用重启，验证 25 分钟音频切 3 块、取消、引擎失败、续跑不重跑。
- `verify/translate-resume.cjs`（run1/2/3，7 条）：450 行 / 3 批，取消、批次失败、只重试失败批、450 行回写与 SRT/ASS。
- `verify/model-download.cjs`（6 条）：本地 HTTP 下载源（支持 Range）验证进度、取消、续传、SHA-256 失败、文件截断损坏。
- 真实 whisper / Opus-MT 模型不在仓库与本环境；续跑与取消用与 `whisper-cli`、Opus-MT runner **同契约的替身**驱动应用自身流程（`verify/stubs/`），不代表识别/翻译质量；真实模型性能沿用[真实模型验收](#真实模型验收本地实测)。
- 每条用例的实测值、环境快照、未验证项的验证条件与步骤见 [verify/acceptance-results.json](verify/acceptance-results.json)。

### AC 结论

| AC | 结论 | 主要证据 |
| --- | --- | --- |
| AC-01 生命周期与数据保护 | 通过 | 保存→再次保存生成 `.bak`；主文件写坏后从备份恢复 v1；删除项目保留原始素材；渲染层无撤销/重做入口（仅“不提供”说明） |
| AC-02 导入与 10GB 上限 | 通过 | 6 个真实样本 ffprobe 判定：4K H.264、4K H.265 8bit 可导入且 H.265 需预览副本；H.265 10bit/HDR、H.264 10bit 拒绝；60fps 提示按 30fps；10GB+1B 阻止 |
| AC-03 180 分钟与长项目提示 | 通过 | 180 分钟正好可入轨，再追加 33ms 被阻止；>30 分钟判定；181 分钟导出预检阻止；导出/识别/翻译/素材面板均有长项目提示 |
| AC-04 单轨剪辑 | 通过 | 波纹裁剪后下一段自动到 8000ms 无空隙；分割右段 `sourceIn=5000`；波纹删除后首段回 0；重排连续；极限裁剪保留 33ms（另见 116 条单测） |
| AC-05 预览与时间显示 | 通过（播放流畅度未验证） | `app-media://` 200/206/416/403 全通过；固定 1080p 画布与降采样/预览副本提示；DOM 字幕与导出共用样式；播放 fps 与 seek P95 见下节 |
| AC-06 手动字幕/样式/SRT | 通过 | 1080p 与 4K ASS 字号 48/96、描边 3/6、MarginV 60/120、MarginL 40/80、PlayRes 正确；SRT 时间码与无样式 |
| AC-07 模型提示与下载 | 通过 | 目录仅 base/small/medium + Opus-MT int8，默认 small，提示 350–500MB；下载进度、取消、重试、删除、占用空间、损坏识别 |
| AC-08 本地 ASR | 通过（中/日真实识别未验证） | 25 分钟切 3 块、只取 V1 原声（A1 不参与）；取消保留检查点且清 WAV；跨进程续跑不重跑已完成块；失败可再续跑 |
| AC-09 本地翻译与校对 | 通过（日→中未验证） | 450 行全部回写、SRT/ASS 可导出；失败行保留原文可重试；真实英→中 200 行历史实测约 5s |
| AC-10 智能字幕异常与取消 | 通过 | 未配置下载源/取消/引擎失败/SHA 失败/文件截断/磁盘与内存提示均有可读文案与恢复路径；取消不破坏已有字幕 |
| AC-11 音频与混音 | 通过 | 音量夹紧 200%、淡化夹紧 5s 且 ≤一半；A1 自由起点且不重叠；导出成片 AAC 48kHz 双声道 |
| AC-12 导出两档与字幕 | 通过 | 1080p 7.3s、4K 41.0s 均成功；3840×2160/1920×1080、30fps、H.264 8bit、AAC；时长误差 0ms；烧录与不烧录均通过；放大提示存在 |
| AC-13 范围与口径 | 通过 | 渲染层检索 12 类禁止项，命中全部为“不提供/不做”说明文案，无功能入口 |
| AC-14 基本可用性 | 通过（预览 fps 未验证） | 4K 导出 0.39–1.46× 实时；真实模型 10 分钟识别 51.2s、200 行翻译约 5s；长任务有进度/预计剩余/取消 |
| AC-15 长项目与 4K 资源提示 | 通过 | 180 分钟项目保存/重开/列表时长正确；1080p 成片 10.51GB、4K 38.72GB/需 50.33GB、预计 6–10h、2–4GB 内存与 40–65GB 提示均在预检中 |
| AC-16 预览协议与长 GOP | 通过（seek P95 未验证） | `app-media://` Range 与白名单；导入仅 ffprobe + size/mtime；去抖/poster 代码路径与预览副本地基验证 |
| AC-17 空间预检与残留清理 | 通过 | 19GB 阻止 1080p、30GB 阻止 4K 且给 1080p 方案、FAT32/跨卷阻止；导出中只有 `.part`/ASS/滤镜脚本；取消后无残留；账本启动扫描与清理日志生效 |
| AC-18 长任务与续跑 | 通过 | 任务中心含阶段/分块/批次/out_time/speed/预计剩余；取消杀进程树；ASR 3 块与翻译 3 批跨进程续跑、失败恢复、模型 `.part` 保留；翻译取消后按“已译/未开始/失败”分别计数 |
| AC-19 4K/H.265 边界 | 通过（3 小时实测未做） | H.265 4K 生成 1080p H.264 副本并可删除/重建；删副本后仍能导出原片；4K 导出规格与 2× ASS 正确；10bit/HDR 拒绝 |

> 计数口径（本次补充）：翻译取消后任务中心与智能字幕弹窗区分**已译 / 未开始（含已取消）/ 失败**，未开始的行不计入失败（450 行取消后显示“已译 200/450 · 未开始 250 行”，状态为已取消）；批次真正失败时仍显示“失败 200 行”并可重试。对应单测与取消回归见 `tests/translate.test.ts`、`verify/translate-resume.cjs`。

### 实测指标

| 场景 | 结果 | 备注 |
| --- | --- | --- |
| 1080p 30s（烧录中文字幕） | 7.3s（4.10× 实时），成片 30.9MB，`.part` 峰值 30.1MB，ffmpeg RSS 峰值 459MB | 成片与估算一致；无残留 |
| 4K30 60s（合成低复杂度画面） | 41.0s（1.46× 实时），成片 228.7MB（估算 231MB），RSS 1.46GB | 仅代表低复杂度上界 |
| 4K30 30s（噪声高复杂度） | 77.0s（0.39× 实时），成片 117MB，RSS 1.51GB，`.part` 峰值 117MB | 更接近真实素材的编码压力 |
| 3 小时 4K 换算 | 按 0.39× → 约 7.7h、成片约 38.0GB、需 50.3GB 可用；按 1.46× → 2.0h | 与文档 6–10h / 40–65GB 口径一致（高复杂度侧） |
| H.265 4K 30s → 1080p H.264 预览副本 | 9.0s，副本 14MB | 3 小时体量约 5GB 量级，与文档 5–8GB 同量级 |
| 取消导出（4K，8% 进度） | 5.8s 内完成取消与清理 | `.part`/ASS 无残留，0 个 ffmpeg 残留进程 |
| ASR 25 分钟 | 3 块；取消时块 0 完成、WAV 清理、0.1s 完成取消 | 重启续跑块 0 仅调用 1 次；合并 6 段映射正确；引擎失败 → 检查点 failed → 再续跑成功 |
| 翻译 450 行 | 200/200/50 三批；取消于第 2 批，0.1s 清理，任务中心显示“已译 200/450 · 未开始 250 行” | 重启只补未完成批；失败批 200 行计入“失败”并可重试；重试只跑失败批，最终 450 行回写、SRT 450 条 |
| 模型下载（本地 HTTP 源） | 60MB 完整下载；2.5MB 处取消保留 `.part`，续传 `Range: bytes=2621440-` | SHA 失败保留 `.part` 且不标记就绪；416 后恢复就绪；文件截断标记 corrupt |

### 无法在本环境验证的项

以下不算通过，已记录验证条件与步骤（完整版见 `verify/acceptance-results.json` 的 `unverified`）：

1. **Windows 实机**：`taskkill /T /F` 分支、NSIS 安装包、盘符/中文路径/跨卷/FAT32。条件：Windows 10/11 x64、Node ≥20.19、ffmpeg 在 PATH；步骤：`npm ci && npm run build && npm run test && npm run dist` → 安装 → 中文路径素材导出中途取消 → 任务管理器确认无 ffmpeg 残留 → 逐条走 AC-01~19。
2. **macOS 实机**：DMG、未签名首次打开、字体回退、移动盘。条件：macOS 12+、Homebrew ffmpeg；步骤同上并按文档验证 Gatekeeper 与字体回退。
3. **官方模型下载源**：无官方地址/POC-03 manifest。条件：可访问下载源与各文件 SHA-256；步骤：设置 `QINGJIAN_MODEL_BASE_URL`/`QINGJIAN_MODEL_SHA256_*` → 下载 small/Opus → 中途取消续传 → 断网验证离线可用。
4. **预览播放帧率与 seek P95**：无显示服务器。条件：桌面环境 + 真实 4K/长 GOP 素材；步骤：播放 1 分钟并统计 `[perf] seek` 日志 P95，连续拖动 50 次观察“定位中”与 poster。
5. **中/日真实 ASR 与日→中翻译**：无对应模型与语料。条件：zh/ja whisper 模型、Opus-MT ja→zh；步骤：各 5 分钟语音，auto 与手动语言各测一次并抽样人工核对。
6. **真实 180 分钟项目导出与 3 小时 4K**：需 8 小时以上连续运行与 ≥80GB 空闲。条件与步骤：构造 180 分钟时间线，1080p/4K 各导出一次并记录 wall time、`.part` 峰值、RSS、成片体积，与本次换算值比对。

### 遗留风险

- 4K 导出倍率对素材复杂度极敏感（0.39×–1.46×），3 小时结论仍属换算，真实长片需实机复核。
- 本次 ffmpeg RSS 峰值 1.5GB 低于文档 2–4GB 估算（短片 + 合成画面），长片内存占用仍需实测。
- 预览流畅度、seek P95、Windows/macOS 与官方模型源仍是未验证项，不能视为通过。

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

仓库：<https://github.com/AlfredGao2025/VidoT>（公开仓库，默认分支 `main`；旧地址 `AlfredGao2025/AlfredGao_Project_1` 已重命名，访问会 301 跳转到新地址）。

已推送 `main`（稳定线）与 `build/installers`（打包发布线），`v0.1.0-win-green`、`v0.1.1-win-green` 两个 Release 及资产在新地址下均可下载。新环境接入：

```bash
# 方式一：HTTPS + Personal Access Token
git remote add origin https://github.com/AlfredGao2025/VidoT.git
git branch -M main
git push -u origin main

# 方式二：SSH（需已配置 SSH Key）
git remote add origin git@github.com:AlfredGao2025/VidoT.git
git branch -M main
git push -u origin main
```

推送前先 `git fetch --all` 确认远端分支状态，避免覆盖已有提交。

## 个人使用与许可证边界

- 隐私：素材探测、预览、识别、翻译与导出全部在本机完成；不上传素材、字幕或项目，不使用云端 API / API Key。联网只发生在用户主动下载模型时，也可导入本地模型完全离线使用。
- 本项目定位个人自用，不对外分发或销售；不分发安装包、源码或项目文件。一旦对外分发，需重新评估许可。
- FFmpeg（含 libx264，GPL）、whisper.cpp（MIT）、Whisper 模型（MIT）、Opus-MT（CC-BY-4.0）、Noto Sans SC（OFL）的许可说明将在应用「关于」页与 DOC-01 中列出。
- H.264 专利：个人非商业使用实际风险低，本节不构成法律意见。

## 已知限制

- 导出同一时间只允许 1 个任务；侧栏任务中心可在当前应用会话内查看/取消导出、识别、翻译、模型下载与预览副本，应用重启后已完成任务不恢复（运行中任务残留由启动扫描清理，ASR/翻译/下载保留检查点或 `.part` 可续跑）。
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
- 智能字幕真实引擎与模型：仓库不提供 whisper.cpp / Opus-MT 运行时与模型。本机已用 whisper.cpp base 与 CTranslate2 int8 Opus-MT 完成真实验收（10 分钟素材 51.2s、200 行约 5s，均达标），但仍存在缺口：只测英文语音与英→中翻译（中文语音、日→中未测）；无 GPU，CUDA/Metal 分支未验证；10 分钟素材是 118s 音频循环，仅代表耗时口径；`ggml-base-q5_1.bin` 实为 f16 base，Opus 为 int8 转换版，量化前后质量未对照；WER/译文质量均为人工抽检，不构成质量承诺。
- 模型下载仅实现 HTTP(S) 源 + `.part` 续传 + 可选 SHA-256；本环境未配置 `QINGJIAN_MODEL_BASE_URL`，下载链路未做真实网络实测；“导入本地模型”会复制文件并按体积/哈希记录，但未与官方 manifest 比对。
- Opus-MT runner 的 CLI/JSON 契约（`--model/--input/--output/--target`）已与真实 CTranslate2 int8 模型联调通过，但译文质量只到“可读草稿”：半句/长句易断裂漏译、搭配生硬，界面提示“本地翻译结果供参考”，不承诺可直接交付。另外该模型峰值内存约 660MB，高于界面上“Opus≈0.3GB”的提示；`estimateTranslationTimeMs` 按 600ms/行估算（22 行估 13.2s、实际 3s），预计耗时/剩余时间明显偏保守，后续应按实测速度回填。
- ASR 为单任务串行（与翻译/模型下载互斥）：CPU 识别期间只能等待或取消；当前没有独立“任务中心”，关闭智能字幕弹窗后进度仍在主进程运行，但需重新打开弹窗查看（导出除外，有侧栏入口）。
- ASR 只识别 V1 原声，A1 音乐不参与；切块固定 10 分钟（文档允许 10–15 分钟），重叠固定 5 秒；块内无并行、无 GPU 加速分支的实机验证。
- 翻译应用前可逐条修改，但仍按批次整批回写；结果预览最多展示/编辑前 50 行，更多行需应用后在字幕面板校对。单条重译不写 `tr-job.json`、不支持中途取消（只调用一次 runner），批量翻译仍可取消并续跑。
- 单条重译只更新 `text`，不修改其他字幕与检查点；若批量翻译检查点尚未应用，单条重译不会改变该检查点结果。
- 内存提示仅做警告（空闲内存 <1GB 时变色），不做自动降级；V1 不包含 large-v3，因此没有 large→small/base 的运行时切换。演示引擎的用户确认保存在 `localStorage`，关闭应用后仍生效，可在智能字幕中取消勾选。
- 字幕文本变化会导致批量翻译检查点签名失效并重新开始，避免译文错位；旧项目缺少 `sourceLang` 时按文本推断源语言，极端混合语言行可能推断错误。
