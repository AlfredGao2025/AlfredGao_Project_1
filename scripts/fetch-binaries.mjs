#!/usr/bin/env node
/**
 * 准备 Windows sidecar 二进制（resources/bin）
 *
 * 用法：
 *   node scripts/fetch-binaries.mjs           # 下载缺失文件（已有且校验通过则跳过）
 *   node scripts/fetch-binaries.mjs --verify  # 只校验，不下载
 *
 * 内容：FFmpeg 9.1 static（gyan.dev，GPLv3）、whisper.cpp v1.8.2 官方 Windows x64（MIT）、
 *       VC++ 2015-2022 运行库 app-local（Microsoft 可再分发）。
 * 每个最终文件都按固定 SHA-256 校验，校验失败不落盘；不放占位文件。
 *
 * 依赖：curl（下载）与 7-Zip（解压 gyan 的 zip、vc_redist 的 CAB）。
 * 7z 查找顺序：SEVEN_ZIP 环境变量 → 仓库 node_modules → electron-builder 缓存 → PATH 中的 7z/7zz/7za。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN_DIR = join(ROOT, 'resources', 'bin');
const TMP = join(ROOT, 'node_modules', '.cache', 'qj-binaries');
const verifyOnly = process.argv.includes('--verify');

/** 最终需要的文件与固定 SHA-256（同时写入 resources/bin/SHA256SUMS.txt） */
const TARGETS = {
  'ffmpeg.exe': '1fcb0cb525085cc5be3ad4be16799d60786b65cc36951622a018d00f78c0fb5d',
  'ffprobe.exe': 'dd315ae1b6575220f9a503343d68e55983b5bf966a43c63874f3c646dc83742f',
  'whisper-cli.exe': 'dc1648751878e91acb5cfaa69bd85cff64ede44497a108844ad9d4f106cb14e8',
  'whisper.dll': '4155edb6868810b56423cb0089fee85f4e8739fb86053b269f4e7c6350ec61ff',
  'ggml.dll': '4f681cca3014879e623b9b44f69b0864a9ddd530c32ce05c106105f4eec0897a',
  'ggml-base.dll': '3eefa9a256a7ef4774ec07d553ccecb771498a92000d0db7ab3443d79b795e86',
  'ggml-cpu.dll': '91240f9a352783312430e3b5d816621675afd2dfb9df28161bea235c4b7f1ce3',
  'msvcp140.dll': '0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9',
  'vcruntime140.dll': 'd5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066',
  'vcruntime140_1.dll': '1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f',
};

/** 固定 FFmpeg 8.0 稳定版：master(8.1-dev) 已移除 -filter_complex_script，且行为不可复现 */
const FFMPEG = {
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/8.0/ffmpeg-8.0-essentials_build.zip',
  size: 105748282,
  sha: '647e467caf82b9fa200a562769b5ff4d736aaf725804ed2c64ea9752106fa569',
  name: 'ffmpeg-8.0-essentials_build.zip',
};

const WHISPER = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip',
  size: 3832432,
  sha: 'b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732',
  name: 'whisper-bin-x64.zip',
};

const VCREDIST = {
  url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe',
  size: 25635768,
  sha: 'cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b',
  name: 'vc_redist.x64.exe',
};

function log(message) {
  console.log(message);
}

function sha256(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} 退出码 ${code}：${err.trim().slice(0, 300)}`));
    });
  });
}

/** 查找 7-Zip（Windows 上 7z.exe 通常在 PATH 或 Program Files） */
async function find7z() {
  if (process.env.SEVEN_ZIP && existsSync(process.env.SEVEN_ZIP)) return process.env.SEVEN_ZIP;
  const candidates = [];
  const ebCache = join(homedir(), '.cache', 'electron-builder');
  if (existsSync(ebCache)) {
    for (const entry of await readdir(ebCache)) {
      if (!entry.startsWith('7zip@')) continue;
      const dir = join(ebCache, entry);
      for (const sub of await readdir(dir)) {
        for (const name of ['7zz', '7za', '7z.exe', '7za.exe']) {
          const candidate = join(dir, sub, 'bin', name);
          if (existsSync(candidate)) candidates.push(candidate);
          const flat = join(dir, sub, name);
          if (existsSync(flat)) candidates.push(flat);
        }
      }
    }
  }
  if (candidates.length > 0) return candidates[0];
  for (const name of ['7z', '7zz', '7za']) {
    try {
      await run(name, ['i']);
      return name;
    } catch {
      // 继续尝试下一个
    }
  }
  for (const candidate of ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe']) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** 8 段并发下载（大文件单连接在镜像上很慢），返回临时文件路径 */
async function download(spec) {
  const target = join(TMP, spec.name);
  if (existsSync(target) && (await sha256(target)) === spec.sha) {
    log(`[缓存] ${spec.name} 已下载且校验通过`);
    return target;
  }
  if (spec.url === null) throw new Error(`缺少下载地址：${spec.name}`);

  log(`[下载] ${spec.name} ← ${spec.url}`);
  const parts = 8;
  const chunk = Math.ceil(spec.size / parts);
  const partDir = join(TMP, `${spec.name}.parts`);
  await rm(partDir, { recursive: true, force: true });
  await mkdir(partDir, { recursive: true });

  const jobs = [];
  for (let i = 0; i < parts; i += 1) {
    const start = i * chunk;
    const end = Math.min(spec.size - 1, start + chunk - 1);
    jobs.push(
      run('curl', [
        '-sS',
        '-L',
        '--retry',
        '4',
        '--retry-all-errors',
        '-r',
        `${start}-${end}`,
        '-o',
        join(partDir, `p${i}`),
        spec.url,
      ]),
    );
  }
  await Promise.all(jobs);

  const temp = `${target}.part`;
  await rm(temp, { force: true });
  const out = createWriteStream(temp);
  try {
    for (let i = 0; i < parts; i += 1) {
      const buffer = await readFile(join(partDir, `p${i}`));
      if (!out.write(buffer)) await new Promise((resolve) => out.once('drain', resolve));
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
  await rm(partDir, { recursive: true, force: true });

  const info = await stat(temp);
  const digest = await sha256(temp);
  if (info.size !== spec.size || digest !== spec.sha) {
    await rm(temp, { force: true });
    throw new Error(
      `${spec.name} 校验失败：体积 ${info.size}（期望 ${spec.size}），SHA-256 ${digest}（期望 ${spec.sha}）`,
    );
  }
  await import('node:fs/promises').then(({ rename }) => rename(temp, target));
  return target;
}

async function extract(sevenZip, archive, outDir) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await run(sevenZip, ['x', '-y', `-o${outDir}`, archive]);
}

/** 在解压目录里按文件名递归查找 */
async function findFile(dir, name) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findFile(full, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full;
    }
  }
  return null;
}

async function installFile(source, name) {
  await copyFile(source, join(BIN_DIR, name));
  const digest = await sha256(join(BIN_DIR, name));
  if (digest !== TARGETS[name]) {
    await rm(join(BIN_DIR, name), { force: true });
    throw new Error(`${name} SHA-256 与预期不符：${digest}`);
  }
  log(`[就位] ${name}`);
}

async function fetchFfmpeg(sevenZip) {
  const archive = await download(FFMPEG);
  const dir = join(TMP, 'ffmpeg');
  await extract(sevenZip, archive, dir);
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    const source = await findFile(dir, name);
    if (!source) throw new Error(`压缩包内未找到 ${name}`);
    await installFile(source, name);
  }
}

async function fetchWhisper(sevenZip) {
  const archive = await download(WHISPER);
  const dir = join(TMP, 'whisper');
  await extract(sevenZip, archive, dir);
  for (const name of ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll']) {
    const source = await findFile(dir, name);
    if (!source) throw new Error(`压缩包内未找到 ${name}`);
    await installFile(source, name);
  }
}

/**
 * vc_redist 是 WiX Burn 自解压包：真正的 MSI 在文件末尾附加的 CAB 里。
 * 用 JS 从最后一个 MSCF 标记切出 CAB，再交给 7-Zip 解开，取 x64 运行库。
 */
async function fetchVcRuntime(sevenZip) {
  const exe = await download(VCREDIST);
  const buffer = await readFile(exe);
  const marker = Buffer.from('MSCF');
  let offset = -1;
  let from = 0;
  while (true) {
    const index = buffer.indexOf(marker, from);
    if (index < 0) break;
    offset = index;
    from = index + 1;
  }
  if (offset < 0) throw new Error('vc_redist 中未找到 CAB 负载');
  const cab = join(TMP, 'vc_payload.cab');
  await writeFile(cab, buffer.subarray(offset));

  const containerDir = join(TMP, 'vc-container');
  await extract(sevenZip, cab, containerDir);
  const entries = await readdir(containerDir);
  let msi = null;
  for (const entry of entries) {
    const full = join(containerDir, entry);
    try {
      const listing = await run(sevenZip, ['l', full]);
      if (/msvcp140\.dll_amd64/i.test(listing)) {
        msi = full;
        break;
      }
    } catch {
      // 非压缩包条目，跳过
    }
  }
  if (!msi) throw new Error('vc_redist 中未找到 x64 CRT 组件');

  const msiDir = join(TMP, 'vc-msi');
  await extract(sevenZip, msi, msiDir);
  for (const name of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
    const source = await findFile(msiDir, `${name}_amd64`);
    if (!source) throw new Error(`vc_redist 中未找到 ${name}_amd64`);
    await installFile(source, name);
  }
}

async function verifyAll() {
  const missing = [];
  const lines = [];
  for (const [name, expected] of Object.entries(TARGETS)) {
    const path = join(BIN_DIR, name);
    if (!existsSync(path)) {
      missing.push(name);
      continue;
    }
    const digest = await sha256(path);
    if (digest !== expected) {
      log(`[不符] ${name}：${digest}`);
      missing.push(name);
      continue;
    }
    lines.push(`${digest}  ${name}`);
  }
  if (lines.length > 0) {
    await writeFile(join(BIN_DIR, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
  }
  return missing;
}

async function main() {
  await mkdir(BIN_DIR, { recursive: true });
  await mkdir(TMP, { recursive: true });

  let missing = await verifyAll();
  if (missing.length === 0) {
    log('[结果] resources/bin 全部就位并校验通过。');
    return;
  }
  log(`[缺失] ${missing.join(', ')}`);
  if (verifyOnly) process.exit(1);

  const sevenZip = await find7z();
  if (!sevenZip) {
    throw new Error(
      '未找到 7-Zip：请安装 7-Zip（Windows）或把 7zz 放入 PATH，或用 SEVEN_ZIP 指向可执行文件；也可按 resources/bin/README.txt 手动放置。',
    );
  }
  log(`[7z] ${sevenZip}`);

  if (missing.some((name) => ['ffmpeg.exe', 'ffprobe.exe'].includes(name))) await fetchFfmpeg(sevenZip);
  if (missing.some((name) => name.startsWith('whisper') || name.startsWith('ggml'))) await fetchWhisper(sevenZip);
  if (missing.some((name) => /^(msvcp|vcruntime)/.test(name))) await fetchVcRuntime(sevenZip);

  missing = await verifyAll();
  if (missing.length > 0) throw new Error(`仍未就位：${missing.join(', ')}`);
  log('[结果] resources/bin 全部就位并校验通过。');
}

main().catch((error) => {
  console.error(`[失败] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
