安装包内置模型说明（resources/models）
======================================

本目录随 Windows 绿色包分发（解压后位于 <解压目录>\resources\models），
首次启动时由主进程复制到用户模型目录（%APPDATA%\qingjian\models），
复制过程按下方固定 SHA-256 校验，全程不联网。

一、内置清单（4 个，合计约 2.34GB）
1. ggml-small-q5_1.bin
   - 体积：190,085,487 字节（约 181MB）
   - SHA-256：ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb
   - 来源：ggerganov/whisper.cpp 官方发布（huggingface.co/ggerganov/whisper.cpp）
   - 上游模型：OpenAI Whisper small（MIT）
   - 用途：智能字幕的语音识别默认档位（ASR small）
2. opus-mt-int8.bin
   - 体积：79,567,635 字节（约 76MB）
   - SHA-256：327584c20bb83c7e89d595bcfa30b6ef3771c10816f707e892c4bbb1f808a8fb
   - 来源：Helsinki-NLP/opus-mt-en-zh（英→中）的 CTranslate2 int8 转换版 model.bin
   - 许可：CC-BY-4.0（署名见 resources/PRIVACY.txt 第二节）
   - 用途：字幕翻译（英→中）的兜底引擎，以及日→中在 Qwen 不可用时的回退引擎
3. opus-mt-ja-zh-int8.bin
   - 体积：79,568,155 字节（约 76MB）
   - SHA-256：7ab464d2b671fa1f1245e5565bf1fca90bbeefdcfb8b2fc88e80839bd31f746e
   - 来源：Helsinki-NLP/opus-mt-ja-zh（日→中）的 CTranslate2 int8 转换版 model.bin
   - 许可：CC-BY-4.0
   - 用途：日→中回退引擎（Qwen 运行时缺失、内存不足或显式选择时）
4. qwen2.5-3b-instruct-q4_k_m.gguf
   - 体积：2,104,932,768 字节（约 2.0GB）
   - SHA-256：626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d
   - 来源：Qwen/Qwen2.5-3B-Instruct-GGUF（ModelScope 镜像）的 q4_k_m 量化版
   - 许可：Apache-2.0
   - 用途：日→中主力翻译引擎（16 行小批 + 前文上下文 + 格式校验与降批重试），
     由 resources\bin\llama\llama-cli.exe 推理；Qwen2.5-7B 为可选高质量模式，不随包内置。

二、为什么模型文件不入库
模型体积大且受上游许可约束，仓库只保留本说明、SHA256SUMS.txt 与获取脚本；
构建前执行 `node scripts/fetch-models.mjs` 按固定 SHA-256 下载（缺文件时跳过并提示），
校验通过才会被打进绿色包。四个文件都由该脚本处理（Qwen 走 ModelScope 地址）。

三、获取方式
  node scripts/fetch-models.mjs            # 下载缺失项并校验
  node scripts/fetch-models.mjs --strict   # 四个都必须就位，否则退出码 1
自定义镜像：QINGJIAN_WHISPER_MODEL_URL / QINGJIAN_OPUS_MODEL_URL /
QINGJIAN_OPUS_JA_MODEL_URL / QINGJIAN_QWEN_3B_URL。
自行转换的 Opus 模型 SHA-256 可能与记录不同，需要同步更新 shared/models.ts 的
BUILTIN_MODELS、scripts/fetch-models.mjs 与本说明。

四、运行时说明
模型文件之外，本包同时内置推理运行时（无需另装）：
- whisper.cpp：resources\bin\whisper-cli.exe（ASR small 识别）
- llama.cpp：resources\bin\llama\llama-cli.exe（Qwen2.5-3B 日→中）
- CTranslate2 + Python：resources\opus（Opus-MT 英→中 / 日→中）
缺失或损坏时界面标注“未检测到引擎”，自动回退并在任务中心写明回退原因；
也可用环境变量 QINGJIAN_WHISPER / QINGJIAN_LLAMA_CLI / QINGJIAN_OPUS_RUNNER 指定外部路径。

五、校验、删除与重建
- manifest：%APPDATA%\qingjian\models\manifest.json 记录体积、SHA-256 与来源（source=builtin）。
- 删除：设置页「本地模型」→ 删除，只删模型目录文件，不影响项目与字幕。
- 重建：点“恢复内置”从安装包重新复制并校验；已播种过的模型不会在重启时静默还原
  （标记记录在 models\builtin-seeded.json），因此删除是“真删除”。
- 校验失败（体积/哈希不符）时不写入 manifest，并在设置页标记为损坏。
