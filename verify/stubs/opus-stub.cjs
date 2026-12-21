#!/usr/bin/env node
/**
 * 验收用 Opus-MT runner 替身（不是真实翻译引擎）
 *
 * 契约与 README 约定一致：--model <file> --input <json> --output <json> --target zh [--source en|ja]
 * 输入 { lines: string[] }，输出等长 JSON 字符串数组。
 *
 * 控制项（环境变量）：
 * - QJ_STUB_LOG：调用日志（每批一行）
 * - QJ_STUB_DELAY_MS：每批模拟耗时（默认 300ms）
 * - QJ_STUB_SLOW_BATCH：指定批次编号（如 0002）变慢，用于验证取消
 * - QJ_STUB_FAIL_BATCH：指定批次编号退出码 1，用于验证批次失败与重试
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const get = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

const input = get('--input');
const output = get('--output');
if (!input || !output) {
  console.error('opus-stub: 缺少 --input / --output');
  process.exit(2);
}

const base = path.basename(input);
const batch = /batch-(\d+)/.exec(base)?.[1] ?? '????';
const log = process.env.QJ_STUB_LOG;
if (log) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, `batch=${batch} at=${Date.now()}\n`);
}

const sleepMs = (ms) => {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
};

const delay =
  String(process.env.QJ_STUB_SLOW_BATCH ?? '') === batch
    ? Number(process.env.QJ_STUB_SLOW_MS ?? 60_000)
    : Number(process.env.QJ_STUB_DELAY_MS ?? 300);
sleepMs(delay);

if (String(process.env.QJ_STUB_FAIL_BATCH ?? '') === batch) {
  console.error(`opus-stub: 模拟第 ${batch} 批翻译失败`);
  process.exit(1);
}

const payload = JSON.parse(fs.readFileSync(input, 'utf8'));
const lines = Array.isArray(payload.lines) ? payload.lines : [];
fs.writeFileSync(output, JSON.stringify({ lines: lines.map((text) => `[译] ${text}`) }), 'utf8');
