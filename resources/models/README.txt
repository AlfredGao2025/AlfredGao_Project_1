安装包内置模型说明（resources/models）
======================================

本目录随 Windows 安装包分发（打包后位于 <安装目录>\resources\models），
首次启动时由主进程复制到用户模型目录（%APPDATA%\qingjian\models），
复制过程按下方固定 SHA-256 校验，全程不联网。

一、内置清单（V1 只内置默认组合）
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
   - 用途：字幕翻译（英→中）的真实引擎模型

合计约 257MB（安装包压缩后体积小于该值，另含 Electron 运行时与前端资源）。

二、为什么 .bin 不入库
模型体积大且受上游许可约束，仓库只保留本说明、SHA256SUMS.txt 与获取脚本；
CI 与本地构建前执行 `node scripts/fetch-models.mjs` 按固定 SHA-256 下载，
校验通过才会被打进安装包。

三、获取方式
- whisper small（脚本内置地址，必需）：
  node scripts/fetch-models.mjs
- Opus-MT int8（无公开等价转换产物，二选一）：
  a) 设置 QINGJIAN_OPUS_MODEL_URL 指向可下载的 model.bin，再执行上面的脚本；
  b) 本地转换：
     pip install ctranslate2 transformers sentencepiece
     ct2-transformers-converter --model Helsinki-NLP/opus-mt-en-zh \
       --output_dir opus-en-zh-ct2 --quantization int8 --force
     cp opus-en-zh-ct2/model.bin resources/models/opus-mt-int8.bin
     自行转换的文件 SHA-256 可能与上面的记录不同，需要同步更新
     shared/models.ts 的 BUILTIN_MODELS、scripts/fetch-models.mjs 与本说明。

四、运行时说明
本安装包只内置“模型文件”，不内置 whisper.cpp 与 CTranslate2 运行时：
- whisper.cpp：把 whisper-cli.exe（及其依赖 DLL）放入安装目录 resources\bin 后重启应用，
  或用环境变量 QINGJIAN_WHISPER 指定路径；
- Opus-MT：用环境变量 QINGJIAN_OPUS_RUNNER 指定外部 runner（CLI/JSON 契约见 README）。
两者都缺失时界面标注“未检测到引擎”，可勾选演示引擎跑通流程。

五、校验、删除与重建
- manifest：%APPDATA%\qingjian\models\manifest.json 记录体积、SHA-256 与来源（source=builtin）。
- 删除：设置页「本地模型」→ 删除，只删模型目录文件，不影响项目与字幕。
- 重建：点“恢复内置”从安装包重新复制并校验；已播种过的模型不会在重启时静默还原
  （标记记录在 models\builtin-seeded.json），因此删除是“真删除”。
- 校验失败（体积/哈希不符）时不写入 manifest，并在设置页标记为损坏。
