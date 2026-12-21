#!/usr/bin/env node
/**
 * 验收用 whisper.cpp 替身（不是真实识别引擎）
 *
 * 目的：在无真实模型的环境里，真实驱动应用的“分块 → 检查点 → 取消 → 失败 → 续跑”流程。
 * 契约与真实 whisper-cli 一致：-m <model> -f <wav> -l <lang> -oj -of <prefix> [-np]，
 * 成功时写 `<prefix>.json`（offsets 为毫秒），失败时退出码非 0。
 *
 * 控制项（环境变量）：
 * - QJ_STUB_LOG：调用日志（每块一行）
 * - QJ_STUB_DELAY_MS：每块模拟耗时（默认 300ms）
 * - QJ_STUB_SLOW_CHUNK / QJ_STUB_SLOW_MS：指定块故意变慢，用于验证取消
 * - QJ_STUB_FAIL_CHUNK：指定块退出码 1，用于验证失败恢复
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const get = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

const wav = get('-f');
const prefix = get('-of');
const lang = get('-l') ?? 'auto';
if (!wav || !prefix) {
  console.error('whisper-stub: 缺少 -f / -of 参数');
  process.exit(2);
}

const index = Number(/chunk-(\d+)/.exec(path.basename(wav))?.[1] ?? 0);
const log = process.env.QJ_STUB_LOG;
if (log) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, `chunk=${index} lang=${lang} at=${Date.now()}\n`);
}

const sleepMs = (ms) => {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
};

const slowIndex = Number(process.env.QJ_STUB_SLOW_CHUNK ?? -1);
const delay =
  index === slowIndex
    ? Number(process.env.QJ_STUB_SLOW_MS ?? 60_000)
    : Number(process.env.QJ_STUB_DELAY_MS ?? 300);
sleepMs(delay);

if (String(process.env.QJ_STUB_FAIL_CHUNK ?? '') === String(index)) {
  console.error(`whisper-stub: 模拟第 ${index} 块识别失败`);
  process.exit(1);
}

// 段落在块内中段，避开块首 5 秒重叠区（真实识别也不会把整段都落在重叠窗口里）
const transcription = [
  { offsets: { from: 5000, to: 7000 }, text: `第 ${index + 1} 块第一句` },
  { offsets: { from: 10000, to: 12000 }, text: `第 ${index + 1} 块第二句` },
];
fs.writeFileSync(
  `${prefix}.json`,
  JSON.stringify({ transcription, result: { language: lang === 'auto' ? 'zh' : lang } }),
  'utf8',
);
