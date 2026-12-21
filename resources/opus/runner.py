#!/usr/bin/env python3
"""
轻剪内置 Opus-MT int8 翻译 runner（随安装包分发，无需环境变量）

CLI 契约（与主进程 electron/main/translate.ts 一致）：
  runner --model <opus-mt-int8.bin> --input <in.json> --output <out.json> --target zh --source en|ja
  in.json : {"lines": string[]}
  out.json: string[]（与输入等长，按行对应）

实现要点：
- 内置两条语言对，按 --source 选择；各自带 spm 与 CT2 词表：
    en → spm/en-zh/*.spm、ct2/en-zh/{config.json,shared_vocabulary.json}
    ja → spm/ja-zh/*.spm、ct2/ja-zh/{config.json,shared_vocabulary.json}
- 模型为 Helsinki-NLP/opus-mt-en-zh、opus-mt-ja-zh 的 CTranslate2 int8 转换版（CC-BY-4.0）。
- 两个转换版 config.json 均为 add_source_eos=false：源端必须手动补 </s>，否则会输出
  “你好,你好,你好…” 这类重复幻觉（M4 验收结论）。
- 词表必须用转换版自带的 shared_vocabulary.json（行序与权重一致），
  不能用 spm 的 piece 顺序现生成，否则整段译文错位成乱码。
- 输出行数与输入不一致时非零退出，由主进程标记失败并保留原文。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

# 源语言 → 语言对目录（内置模型只有这两种）
PAIRS = {"en": "en-zh", "ja": "ja-zh"}


def load_deps():
    try:
        import ctranslate2  # noqa: F401
        import sentencepiece as spm  # noqa: F401
    except Exception as error:  # pragma: no cover - 运行时环境问题
        print(f"缺少翻译运行时（ctranslate2/sentencepiece）：{error}", file=sys.stderr)
        raise SystemExit(2)
    return ctranslate2, spm


def resolve_model_dir(path: str, pair: str) -> str:
    """
    CTranslate2 只接受“目录 + model.bin + 词表”。应用的模型仓库是单个
    opus-mt-*.bin，这里在模型同目录建 .<模型名>-ct2/ 缓存：
      - model.bin 优先硬链接（同卷瞬时）否则复制；
      - config.json / shared_vocabulary.json 用随包文件（与模型权重行序一致）。
    """
    if os.path.isdir(path):
        return path

    stem = os.path.splitext(os.path.basename(path))[0]
    cache_dir = os.path.join(os.path.dirname(os.path.abspath(path)), f".{stem}-ct2")
    os.makedirs(cache_dir, exist_ok=True)

    target = os.path.join(cache_dir, "model.bin")
    source_size = os.path.getsize(path)
    if not os.path.isfile(target) or os.path.getsize(target) != source_size:
        if os.path.exists(target):
            os.remove(target)
        try:
            os.link(path, target)
        except OSError:
            shutil.copyfile(path, target)

    for name in ("config.json", "shared_vocabulary.json"):
        source = os.path.join(HERE, "ct2", pair, name)
        if not os.path.isfile(source):
            raise FileNotFoundError(f"缺少随包 CT2 词表/配置：{source}")
        shutil.copyfile(source, os.path.join(cache_dir, name))
    return cache_dir


def main() -> int:
    parser = argparse.ArgumentParser(description="QingJian Opus-MT int8 runner")
    parser.add_argument("--model", required=True, help="CTranslate2 model.bin 路径")
    parser.add_argument("--input", required=True, help="输入 JSON（{lines: string[]}）")
    parser.add_argument("--output", required=True, help="输出 JSON（string[]）")
    parser.add_argument("--target", default="zh")
    parser.add_argument("--source", default="en", help="源语言：en 或 ja（auto 按 en 处理）")
    parser.add_argument("--source-spm", default=None)
    parser.add_argument("--target-spm", default=None)
    parser.add_argument("--beam-size", type=int, default=0, help="0 表示按语言对取默认（ja 用 3，en 用 4）")
    parser.add_argument("--max-decoding-length", type=int, default=256)
    parser.add_argument("--threads", type=int, default=0, help="intra_threads，0 表示由 CTranslate2 决定")
    args = parser.parse_args()

    source_lang = (args.source or "en").lower()
    if source_lang == "auto":
        source_lang = "en"
    pair = PAIRS.get(source_lang)
    if pair is None:
        # 内置只有 en→zh / ja→zh；其他语言需另配模型
        print(f"内置 Opus-MT 模型仅支持 en→zh 与 ja→zh，收到 source={source_lang}", file=sys.stderr)
        return 4

    source_spm = args.source_spm or os.path.join(HERE, "spm", pair, "source.spm")
    target_spm = args.target_spm or os.path.join(HERE, "spm", pair, "target.spm")
    for path in (args.model, source_spm, target_spm):
        if not os.path.isfile(path):
            print(f"缺少文件：{path}", file=sys.stderr)
            return 3

    with open(args.input, "r", encoding="utf-8") as handle:
        payload = json.load(handle)
    lines = payload.get("lines") or []
    if not isinstance(lines, list):
        print("输入格式错误：lines 必须是字符串数组", file=sys.stderr)
        return 5

    ctranslate2, spm = load_deps()
    src_sp = spm.SentencePieceProcessor(model_file=source_spm)
    tgt_sp = spm.SentencePieceProcessor(model_file=target_spm)
    model_path = resolve_model_dir(args.model, pair)

    translator = ctranslate2.Translator(
        model_path,
        device="cpu",
        inter_threads=1,
        intra_threads=args.threads or 0,
    )

    # 转换版不自动补源端 EOS，这里显式追加 </s>
    batch_tokens = [src_sp.encode(line, out_type=str) + ["</s>"] for line in lines]
    # ja→zh 在 beam=4 时偶尔把「こんにちは」解成英文 “Hello,”（beam=3 稳定出中文），故按语言对取默认
    beam_size = args.beam_size or (3 if pair == "ja-zh" else 4)
    results = translator.translate_batch(
        batch_tokens,
        beam_size=beam_size,
        max_decoding_length=args.max_decoding_length,
        replace_unknowns=True,
    )
    translations = []
    for item in results:
        pieces = [token for token in item.hypotheses[0] if token not in ("</s>", "<pad>")]
        translations.append(tgt_sp.decode(pieces).strip())

    if len(translations) != len(lines):
        print(f"输出行数不一致：输入 {len(lines)}，输出 {len(translations)}", file=sys.stderr)
        return 6

    with open(args.output, "w", encoding="utf-8") as handle:
        json.dump(translations, handle, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
