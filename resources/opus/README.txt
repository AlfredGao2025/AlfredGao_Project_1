内置 Opus-MT 翻译 runner 说明（resources/opus）
================================================

打包后本目录位于 <安装目录>\resources\opus，主进程自动定位，不需要设置
QINGJIAN_OPUS_RUNNER。拉起方式：
  python\python.exe runner.py --model <userData>\models\opus-mt-int8.bin \
      --input <in.json> --output <out.json> --target zh [--source en]

一、目录结构
1. runner.py：翻译入口（Python），CLI/JSON 契约与主进程 translate.ts 一致。
2. python\：Python 3.10.11 embeddable amd64 + Lib\site-packages 预装：
   - CTranslate2 4.9.4（cp310 win_amd64）
   - SentencePiece 0.2.3（cp310 win_amd64）
   - NumPy 2.2.6（cp310 win_amd64）
   - PyYAML 6.0.5（cp310 win_amd64）
   - python310._pth 已加入 Lib\site-packages；msvcp140/vcruntime140(_1).dll 一并放在
     python\ 下，保证干净系统也能加载 Python 与 CTranslate2。
3. spm\source.spm、spm\target.spm：Helsinki-NLP/opus-mt-en-zh 官方分词模型
   （SHA-256：5775ddc9…a8 / 81dc94ef…52；CC-BY-4.0）。
4. ct2\config.json、ct2\shared_vocabulary.json：CTranslate2 转换版的配置与共享词表，
   行序必须与模型权重一致（**不能用 spm 的 piece 顺序现生成**，否则会输出乱码）。

二、版本、来源与许可

| 组件 | 版本 / 来源 | 许可 | 归档 SHA-256 |
| --- | --- | --- | --- |
| Python | 3.10.11 embeddable amd64，python.org | PSF License 2.0 | 608619f8619075629c9c69f361352a0da6ed7e62f83a0e19c63e0ea32eb7629d |
| CTranslate2 | 4.9.4，PyPI win_amd64 cp310 | MIT | 963aa1d24c3dab3838bfdc11fac0f2336b974db7d927507891a8d024a07f13f8 |
| SentencePiece | 0.2.3，PyPI win_amd64 cp310 | Apache-2.0 | 901f38530a93e14505bfa3279c8a4705158f30af406bc2721cf3ffd7175170c2 |
| NumPy | 2.2.6，PyPI win_amd64 cp310 | BSD-3-Clause | f0fd6321b839904e15c46e0d257fdd101dd7f530fe03fd6359c1ea63738703f3 |
| PyYAML | 6.0.5，PyPI win_amd64 cp310 | MIT | 062fea43a552b0ffbf93d8da953736ec9968bae79439e54aefb697e13fd5d954 |
| 词表/配置 | gaudi/opus-mt-en-zh-ctranslate2（HuggingFace） | CC-BY-4.0 | 见下 |
| Opus-MT 模型 | Helsinki-NLP/opus-mt-en-zh（CTranslate2 int8 转换版） | CC-BY-4.0 | 见 resources/models/README.txt |

CC-BY-4.0 署名：Opus-MT 模型由 University of Helsinki 的 Helsinki-NLP 发布；CTranslate2 词表/配置
来自社区转换仓库 gaudi/opus-mt-en-zh-ctranslate2（仅做格式转换，未改权重语义）。
模型主页：https://huggingface.co/Helsinki-NLP/opus-mt-en-zh

三、获取与重建
- 一键准备（下载 python-embed 与 4 个 wheel、校验 SHA-256、解包、写 ._pth）：
    node scripts/fetch-opus-runner.mjs
- 已就绪检查：
    node scripts/fetch-opus-runner.mjs --verify
- 手动获取：按上表 URL 下载归档，核对 SHA-256 后把 python-embed 解到 python\，
  四个 wheel 解到 python\Lib\site-packages，再写 python310._pth（见第一节）。
- spm 与 ct2 词表随仓库提交，不需要下载。

四、运行与质量
- 内置模型只支持 en→zh；runner 收到 --source ja 会以退出码 4 明确报错（需另配 ja→zh 模型）。
- opus-mt-en-zh 的 CT2 配置为 add_source_eos=false，runner 会手动补源端 </s>，
  否则会出现“你好,你好,你好…”式重复幻觉（M4 验收结论）。
- 模型仓库里是单个 opus-mt-int8.bin；runner 首次运行时在模型同目录建
  .opus-mt-int8-ct2\（硬链接 model.bin + 词表/配置），不复制 80MB。
- 本机（Linux）已用同一 runner.py + 同一 int8 模型 + 同一 spm/词表验证：
  “Hello, this is a short test.” → “你好,这是个短试”，质量属可读草稿，需人工校对。
- Windows 侧 Python 运行时本次未在本容器执行（wine 不可用），只做了文件与 SHA-256 核对。
