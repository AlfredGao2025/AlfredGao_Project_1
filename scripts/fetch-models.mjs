#!/usr/bin/env node
/**
 * 下载安装包内置模型（可复现构建用）
 *
 * 用法：
 *   node scripts/fetch-models.mjs           # 下载自带的 small（必需），Opus 缺失时告警
 *   node scripts/fetch-models.mjs --strict  # 两个模型都必须就位，否则退出码 1
 *
 * 说明：
 * - 模型体积大（约 260MB），不入库；构建前执行本脚本把文件放进 resources/models。
 * - 文件按固定 SHA-256 校验，校验失败不落盘，避免把截断文件打进安装包。
 * - Opus-MT int8 没有公开的等价 CTranslate2 转换产物，所以支持：
 *   QINGJIAN_OPUS_MODEL_URL 指定下载地址，或本地已有文件直接校验（获取方式见脚本末尾说明）。
 * - 需要系统 curl（Linux/macOS 自带，Windows 10+ 自带）；分 8 段并发下载以适配慢速网络。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODELS_DIR = join(ROOT, 'resources', 'models');
const PARTS = 8;

/**
 * 内置模型固定信息（与 shared/models.ts 的 BUILTIN_MODELS 保持一致；
 * 改动任何一项都要同时更新两处与 resources/models/SHA256SUMS.txt）
 */
const MODELS = [
  {
    id: 'asr-small',
    fileName: 'ggml-small-q5_1.bin',
    sizeBytes: 190085487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
    url: 'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    urlEnv: 'QINGJIAN_WHISPER_MODEL_URL',
    required: true,
    upstream: 'ggerganov/whisper.cpp ggml-small-q5_1.bin（OpenAI Whisper small，MIT）',
    license: 'MIT',
  },
  {
    id: 'opus-mt-int8',
    fileName: 'opus-mt-int8.bin',
    sizeBytes: 79567635,
    sha256: '327584c20bb83c7e89d595bcfa30b6ef3771c10816f707e892c4bbb1f808a8fb',
    url: 'https://hf-mirror.com/guxiangzhuier/opus-mt-en-zh-ct2-int8/resolve/main/model.bin',
    urlEnv: 'QINGJIAN_OPUS_MODEL_URL',
    required: false,
    upstream: 'Helsinki-NLP/opus-mt-en-zh 的 CTranslate2 int8 转换版 model.bin（CC-BY-4.0）',
    license: 'CC-BY-4.0',
  },
  {
    id: 'opus-mt-ja-zh-int8',
    fileName: 'opus-mt-ja-zh-int8.bin',
    sizeBytes: 79568155,
    sha256: '7ab464d2b671fa1f1245e5565bf1fca90bbeefdcfb8b2fc88e80839bd31f746e',
    url: 'https://hf-mirror.com/guxiangzhuier/opus-mt-ja-zh-ct2-int8/resolve/main/model.bin',
    urlEnv: 'QINGJIAN_OPUS_JA_MODEL_URL',
    required: false,
    upstream: 'Helsinki-NLP/opus-mt-ja-zh 的 CTranslate2 int8 转换版 model.bin（CC-BY-4.0）',
    license: 'CC-BY-4.0',
  },
  {
    id: 'qwen-ja-zh-3b',
    fileName: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    sizeBytes: 2104932768,
    sha256: '626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d',
    url: 'https://modelscope.cn/models/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/master/qwen2.5-3b-instruct-q4_k_m.gguf',
    urlEnv: 'QINGJIAN_QWEN_3B_URL',
    required: false,
    upstream: 'Qwen/Qwen2.5-3B-Instruct-GGUF 的 q4_k_m 量化版（阿里云 Qwen Team，Apache-2.0）',
    license: 'Apache-2.0',
  },
];

const strict = process.argv.includes('--strict');

function sha256Of(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

function runCurl(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl', ['-sS', '-L', '--retry', '4', '--retry-all-errors', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`curl 退出码 ${code}：${stderr.trim().slice(0, 300)}`));
    });
  });
}

/** 分 8 段并发下载后顺序拼接（单连接在镜像上很慢） */
async function downloadParallel(url, target, sizeBytes) {
  const dir = `${target}.parts`;
  await mkdir(dir, { recursive: true });
  const chunk = Math.ceil(sizeBytes / PARTS);
  const jobs = [];
  for (let i = 0; i < PARTS; i += 1) {
    const start = i * chunk;
    const end = Math.min(sizeBytes - 1, start + chunk - 1);
    jobs.push(runCurl(['-r', `${start}-${end}`, '-o', join(dir, `part_${i}`), url]));
  }
  await Promise.all(jobs);

  const temp = `${target}.part`;
  await rm(temp, { force: true });
  const out = createWriteStream(temp);
  try {
    for (let i = 0; i < PARTS; i += 1) {
      const buffer = await readFile(join(dir, `part_${i}`));
      if (!out.write(buffer)) await new Promise((resolve) => out.once('drain', resolve));
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
  await rm(dir, { recursive: true, force: true });
  return temp;
}

async function ensureModel(model) {
  const target = join(MODELS_DIR, model.fileName);
  const url = process.env[model.urlEnv] || model.url;

  if (existsSync(target)) {
    const info = await stat(target);
    const sha256 = await sha256Of(target);
    if (info.size === model.sizeBytes && sha256 === model.sha256) {
      console.log(`[就绪] ${model.fileName}（${info.size} 字节，SHA-256 校验通过）`);
      return true;
    }
    console.log(`[跳过] ${model.fileName} 已存在但校验不一致（体积 ${info.size}，SHA-256 ${sha256}）`);
    return false;
  }

  if (!url) {
    console.log(`[缺失] ${model.fileName}：没有可用的下载地址（${model.urlEnv} 未设置）`);
    return false;
  }

  console.log(`[下载] ${model.fileName} ← ${url}`);
  const temp = await downloadParallel(url, target, model.sizeBytes);
  const info = await stat(temp);
  const sha256 = await sha256Of(temp);
  if (info.size !== model.sizeBytes || sha256 !== model.sha256) {
    await rm(temp, { force: true });
    console.error(
      `[失败] ${model.fileName} 校验不通过：体积 ${info.size}（期望 ${model.sizeBytes}），SHA-256 ${sha256}`,
    );
    return false;
  }
  await import('node:fs/promises').then(({ rename }) => rename(temp, target));
  console.log(`[完成] ${model.fileName}（${info.size} 字节，SHA-256 校验通过）`);
  return true;
}

async function writeSums() {
  const lines = [];
  for (const model of MODELS) {
    const target = join(MODELS_DIR, model.fileName);
    if (!existsSync(target)) continue;
    lines.push(`${await sha256Of(target)}  ${model.fileName}`);
  }
  await writeFile(join(MODELS_DIR, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
  console.log(`[清单] resources/models/SHA256SUMS.txt（${lines.length} 项）`);
}

async function main() {
  await mkdir(MODELS_DIR, { recursive: true });
  const results = [];
  for (const model of MODELS) {
    const ok = await ensureModel(model);
    results.push({ model, ok });
  }
  await writeSums();

  const missing = results.filter((item) => !item.ok);
  for (const { model } of missing) {
    console.log(`\n获取方式：${model.fileName} ← ${model.upstream}`);
    if (model.id === 'opus-mt-int8' || model.id === 'opus-mt-ja-zh-int8') {
      const source = model.id === 'opus-mt-int8' ? 'Helsinki-NLP/opus-mt-en-zh' : 'Helsinki-NLP/opus-mt-ja-zh';
      console.log(
        [
          '  直接下载转换版（已 UTC 校验 SHA-256）：',
          `    curl -L ${model.url} -o resources/models/${model.fileName}`,
          '  或自行转换：',
          '    pip install ctranslate2 transformers sentencepiece',
          `    ct2-transformers-converter --model ${source} \\`,
          `      --output_dir ${model.id}-ct2 --quantization int8 --force`,
          `    cp ${model.id}-ct2/model.bin resources/models/${model.fileName}`,
          `  或设置 ${model.urlEnv} 指向可下载的 model.bin。`,
          '  注意：自行转换的文件 SHA-256 与本脚本记录可能不同，需要同步更新',
          '  shared/models.ts 的 BUILTIN_MODELS 与 scripts/fetch-models.mjs。',
        ].join('\n'),
      );
    } else {
      console.log(`  设置 ${model.urlEnv} 指向可访问的下载地址后重试。`);
    }
  }

  if (missing.length > 0) {
    console.log(`\n[结果] ${MODELS.length - missing.length}/${MODELS.length} 个内置模型就位。`);
    if (strict) process.exit(1);
    console.log('未就位的模型不会打进安装包，应用仍可下载/导入；需要完整内置请用 --strict。');
    return;
  }
  console.log('\n[结果] 内置模型全部就位，可以执行 npm run pack:win。');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
