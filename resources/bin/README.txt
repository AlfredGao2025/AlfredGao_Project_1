Windows sidecar 二进制说明（resources/bin）
==========================================

打包后本目录位于 <安装目录>\resources\bin。主进程按以下优先级查找可执行文件：
  1. 环境变量 QINGJIAN_FFMPEG / QINGJIAN_FFPROBE / QINGJIAN_WHISPER / QINGJIAN_LLAMA_CLI
  2. 本目录（resources\bin；llama-cli 在 resources\bin\llama）
  3. 系统 PATH
本目录随安装包分发，用户无需另装 FFmpeg、whisper.cpp 或 llama.cpp；替换文件后重启应用即可生效。

一、清单（全部为 Windows x64 PE，machine=0x8664）

| 文件 | 体积(字节) | SHA-256 |
| --- | --- | --- |
| ffmpeg.exe | 98,730,496 | 1fcb0cb525085cc5be3ad4be16799d60786b65cc36951622a018d00f78c0fb5d |
| ffprobe.exe | 98,532,352 | dd315ae1b6575220f9a503343d68e55983b5bf966a43c63874f3c646dc83742f |
| whisper-cli.exe | 481,280 | dc1648751878e91acb5cfaa69bd85cff64ede44497a108844ad9d4f106cb14e8 |
| whisper.dll | 483,840 | 4155edb6868810b56423cb0089fee85f4e8739fb86053b269f4e7c6350ec61ff |
| ggml.dll | 67,584 | 4f681cca3014879e623b9b44f69b0864a9ddd530c32ce05c106105f4eec0897a |
| ggml-base.dll | 528,384 | 3eefa9a256a7ef4774ec07d553ccecb771498a92000d0db7ab3443d79b795e86 |
| ggml-cpu.dll | 603,648 | 91240f9a352783312430e3b5d816621675afd2dfb9df28161bea235c4b7f1ce3 |
| msvcp140.dll | 557,728 | 0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9 |
| vcruntime140.dll | 124,544 | d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066 |
| vcruntime140_1.dll | 49,792 | 1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f |
| llama\llama-cli.exe | 9,728 | 46767a88adeb015f42d5e7ec6a2d7320d3491928fe354a0e339846a22d6382a2 |
| llama\llama-cli-impl.dll | 3,441,152 | b81069c02ede3b052c644dec692e58097b3d059787e1a073734696b3e8084cbc |
| llama\llama-common.dll | 8,945,152 | 110b6b5ca3ea080eaecdfcbd97ab847dc65f81b41fd67d47ce0a956ddd76c47b |
| llama\llama.dll | 4,713,472 | 9f81b17a3a1e578d47974fcfd767c0a4d8ea07422ae1b1379d37949cbbd2ca4d |
| llama\ggml.dll | 78,848 | 0d0409a265fadc103057432906e8aa0af4fb6d88684a59bcfe0639f6dd4e1f8c |
| llama\ggml-base.dll | 892,416 | 8d246d12856b5f9088b6a4c5125a045914b42b6ad7aa8871e533804fe59573c0 |
| llama\libomp.dll | 856,064 | 1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40 |
| llama\ggml-cpu-*.dll（14 个 CPU 变体） | 约 23MB | 见 SHA256SUMS.txt |

根目录 SHA256SUMS.txt 为上述文件的机器可读清单（sha256sum -c 可直接校验；llama 子目录文件以 llama/ 前缀列出）。

二、版本、来源与许可

1) FFmpeg / ffprobe
   - 版本：FFmpeg 8.0-essentials_build（GyanD/codexffmpeg 8.0 发行版，static x64）
   - 来源：https://github.com/GyanD/codexffmpeg/releases/download/8.0/ffmpeg-8.0-essentials_build.zip
     （压缩包 SHA-256：647e467caf82b9fa200a562769b5ff4d736aaf725804ed2c64ea9752106fa569，105,748,282 字节）
   - 许可：GPL v3（essentials 构建含 libx264 等 GPL 组件）。分发/修改需遵守 GPL v3。
   - 为什么固定 8.0：8.1-dev/master 起移除了 -filter_complex_script，改用 -/filter_complex；
     应用会按 `ffmpeg -version` 探测版本并自动选择参数写法（≥7.1 用 -/filter_complex，更老回退旧参数），
     因此既有 8.0 也有 7.x 的机器都能正常导出。
   - 备注：只取 bin/ffmpeg.exe 与 bin/ffprobe.exe，未包含 ffplay.exe 与文档目录。

2) whisper.cpp CLI
   - 版本：whisper.cpp v1.8.2 官方 Windows x64 预编译包（文件时间戳 2025-10-15）
   - 来源：https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip
     （压缩包 SHA-256：b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732，3,832,432 字节）
   - 许可：MIT（whisper.cpp 与 OpenAI Whisper 模型均为 MIT）
   - 只取 whisper-cli.exe 与运行所需 whisper.dll、ggml.dll、ggml-base.dll、ggml-cpu.dll。

3) llama.cpp CLI（日→中 Qwen 推理）
   - 版本：llama.cpp b13572 官方 Windows CPU x64 预编译包
   - 来源：https://github.com/ggml-org/llama.cpp/releases/download/b13572/llama-b13572-bin-win-cpu-x64.zip
     （压缩包 SHA-256：7798987b5d45b2d48709dd3fe905983170529ee2e0838d957a99dbc8600f9529，27,741,410 字节）
   - 许可：MIT；libomp.dll 来自 LLVM OpenMP（Apache-2.0 with LLVM exception，见 llama\LICENSE-LLVM-OpenMP）
   - 只取 llama-cli 及其依赖（impl/common/llama/ggml 各 DLL、CPU 变体与 libomp），共约 40MB。
   - 用途：日→中主力模型 Qwen2.5-3B（resources\models 内置）的推理运行时；缺失时自动回退 Opus-MT 并在任务中心写明原因。

4) Microsoft Visual C++ 运行库（应用本地部署）
   - 版本：14.44.35211.0（VC++ 2015-2022 x64 Redistributable）
   - 来源：https://aka.ms/vs/17/release/vc_redist.x64.exe
     （安装包 SHA-256：cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b，25,635,768 字节；
     从该安装包内 vc_runtimeAdditional x64 组件提取）
   - 许可：Microsoft Visual C++ Redistributable 允许随应用做 app-local 再分发（见 Microsoft 再分发清单）。
   - 原因：whisper.cpp / llama.cpp 官方 Windows 构建依赖 MSVCP140/VCRUNTIME140/VCRUNTIME140_1，未安装运行库的干净系统会缺 DLL。

三、获取与重建
1. 自动下载（需要网络可达 GitHub / aka.ms，且本机有 7-Zip 的 7z 或 7zz）：
     node scripts/fetch-binaries.mjs
   脚本会按上面的压缩包 SHA-256 校验、提取并生成 SHA256SUMS.txt；已存在且校验通过的文件会跳过。
   llama.cpp 子目录未包含在 fetch-binaries.mjs 中，按第二节第 3 条下载同一压缩包后解压到 resources/bin/llama 即可。
2. 手动放置：按第一节文件名把文件放进本目录（保持文件名不变），然后对照 SHA256SUMS.txt 校验：
     PowerShell: Get-FileHash .\ffmpeg.exe -Algorithm SHA256
     Linux/macOS: sha256sum -c SHA256SUMS.txt
3. 缺失时行为：不放置任何文件也能打包，但设置页会显示“ffprobe 不可用 / 未检测到 whisper.cpp”，
   导入素材与智能字幕只能走提示与演示引擎；不放占位文件。

四、运行前提
- 安装包已内置模型（resources\models），本目录提供引擎后即可直接识别/翻译，无需联网。
- Opus-MT 翻译运行时（Python + CTranslate2）位于 resources\opus，由 scripts/fetch-opus-runner.mjs 准备。
