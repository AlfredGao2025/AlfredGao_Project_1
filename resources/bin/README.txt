Windows sidecar 二进制说明（resources/bin）
==========================================

打包后本目录位于 <安装目录>\resources\bin。主进程按以下优先级查找可执行文件：
  1. 环境变量 QINGJIAN_FFMPEG / QINGJIAN_FFPROBE / QINGJIAN_WHISPER 指定的绝对路径
  2. 本目录（resources\bin）
  3. 系统 PATH
本目录随安装包分发，用户无需另装 FFmpeg 或 whisper.cpp；替换文件后重启应用即可生效。

一、清单（全部为 Windows x64 PE，machine=0x8664）

| 文件 | 体积(字节) | SHA-256 |
| --- | --- | --- |
| ffmpeg.exe | 110,590,976 | ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07 |
| ffprobe.exe | 110,374,912 | df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08 |
| whisper-cli.exe | 481,280 | dc1648751878e91acb5cfaa69bd85cff64ede44497a108844ad9d4f106cb14e8 |
| whisper.dll | 483,840 | 4155edb6868810b56423cb0089fee85f4e8739fb86053b269f4e7c6350ec61ff |
| ggml.dll | 67,584 | 4f681cca3014879e623b9b44f69b0864a9ddd530c32ce05c106105f4eec0897a |
| ggml-base.dll | 528,384 | 3eefa9a256a7ef4774ec07d553ccecb771498a92000d0db7ab3443d79b795e86 |
| ggml-cpu.dll | 603,648 | 91240f9a352783312430e3b5d816621675afd2dfb9df28161bea235c4b7f1ce3 |
| msvcp140.dll | 557,728 | 0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9 |
| vcruntime140.dll | 124,544 | d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066 |
| vcruntime140_1.dll | 49,792 | 1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f |

同目录 SHA256SUMS.txt 为上述文件的机器可读清单（sha256sum -c 可直接校验）。

二、版本、来源与许可

1) FFmpeg / ffprobe
   - 版本：FFmpeg 9.1-essentials_build-www.gyan.dev（static x64，构建日期 2026-11-20）
   - 来源：https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip
     （压缩包 SHA-256：b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd，119,467,219 字节）
   - 许可：GPL v3（essentials 构建含 libx264 等 GPL 组件）；源码对应 FFmpeg commit 74e4393595
     （https://github.com/FFmpeg/FFmpeg/commit/74e4393595）。分发/修改需遵守 GPL v3。
   - 备注：只取 bin/ffmpeg.exe 与 bin/ffprobe.exe，未包含 ffplay.exe 与文档目录。

2) whisper.cpp CLI
   - 版本：whisper.cpp v1.8.2 官方 Windows x64 预编译包（文件时间戳 2025-10-15）
   - 来源：https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip
     （压缩包 SHA-256：b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732，3,832,432 字节）
   - 许可：MIT（whisper.cpp 与 OpenAI Whisper 模型均为 MIT）
   - 只取 whisper-cli.exe 与运行所需 whisper.dll、ggml.dll、ggml-base.dll、ggml-cpu.dll。
   - 版本差异：README「真实模型验收」里的 Linux 实测用源码编译的 v1.9.6；v1.9.6 没有官方 Windows 预编译资产，
     安装包改用同仓库 v1.8.2 官方预编译（CLI 参数 -m/-f/-oj/-of 与本项目调用方式一致），未在本环境实测 Windows 运行。

3) Microsoft Visual C++ 运行库（应用本地部署）
   - 版本：14.44.35211.0（VC++ 2015-2022 x64 Redistributable）
   - 来源：https://aka.ms/vs/17/release/vc_redist.x64.exe
     （安装包 SHA-256：cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b，25,635,768 字节；
     从该安装包内 vc_runtimeAdditional x64 组件提取）
   - 许可：Microsoft Visual C++ Redistributable 允许随应用做 app-local 再分发（见 Microsoft 再分发清单）。
   - 原因：whisper.cpp 官方 Windows 构建依赖 MSVCP140/VCRUNTIME140/VCRUNTIME140_1，未安装运行库的干净系统会缺 DLL。

三、获取与重建
1. 自动下载（需要的网络可达 gyan.dev / GitHub / aka.ms，且本机有 7-Zip 的 7z 或 7zz）：
     node scripts/fetch-binaries.mjs
   脚本会按上面的压缩包 SHA-256 校验、提取并生成 SHA256SUMS.txt；已存在且校验通过的文件会跳过。
2. 手动放置：按第一节文件名把文件放进本目录（保持文件名不变），然后对照 SHA256SUMS.txt 校验：
     PowerShell: Get-FileHash .\ffmpeg.exe -Algorithm SHA256
     Linux/macOS: sha256sum -c SHA256SUMS.txt
3. 缺失时行为：不放置任何文件也能打包，但设置页会显示“ffprobe 不可用 / 未检测到 whisper.cpp”，
   导入素材与智能字幕只能走提示与演示引擎；不放占位文件。

四、运行前提
- 安装包已内置模型（resources\models），本目录提供引擎后即可直接识别/翻译，无需联网。
- 翻译仍需外部 CTranslate2 runner（QINGJIAN_OPUS_RUNNER），本目录不包含该运行时。
