#!/usr/bin/env node
/**
 * 准备内置 Opus-MT runner 的 Windows 运行时（resources/opus/python）
 *
 * 用法：
 *   node scripts/fetch-opus-runner.mjs           # 下载并解包（已就绪则跳过）
 *   node scripts/fetch-opus-runner.mjs --verify  # 只检查关键文件是否存在
 *
 * 内容（全部按固定 SHA-256 校验）：
 *   - Python 3.10.11 embeddable amd64（PSF License）
 *   - CTranslate2 4.9.4 cp310 win_amd64（MIT）
 *   - SentencePiece 0.2.3 cp310 win_amd64（Apache-2.0）
 *   - NumPy 2.2.6 cp310 win_amd64（BSD-3-Clause）
 *   - PyYAML 6.0.5 cp310 win_amd64（MIT）
 * 词表与分词模型（ct2/、spm/）随仓库提交，不需要下载。
 * 解压依赖 7-Zip（SEVEN_ZIP 环境变量 / electron-builder 缓存 / PATH 中的 7z）。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OPUS_DIR = join(ROOT, 'resources', 'opus');
const PY_DIR = join(OPUS_DIR, 'python');
const SITE = join(PY_DIR, 'Lib', 'site-packages');
const TMP = join(ROOT, 'node_modules', '.cache', 'qj-opus');
const verifyOnly = process.argv.includes('--verify');

const ARCHIVES = [
  {
    name: 'python-embed.zip',
    size: 8629277,
    sha: '608619f8619075629c9c69f361352a0da6ed7e62f83a0e19c63e0ea32eb7629d',
    url: 'https://www.python.org/ftp/python/3.10.11/python-3.10.11-embed-amd64.zip',
  },
  {
    name: 'ctranslate2.whl',
    size: 23571422,
    sha: '963aa1d24c3dab3838bfdc11fac0f2336b974db7d927507891a8d024a07f13f8',
    url: 'https://files.pythonhosted.org/packages/ff/d8/3a813d1e66cbf94fd3f5a4ed3243f8ffac81b91001ff6da49f8aa53aa307/ctranslate2-4.9.4-cp310-cp310-win_amd64.whl',
  },
  {
    name: 'sentencepiece.whl',
    size: 1652913,
    sha: '901f38530a93e14505bfa3279c8a4705158f30af406bc2721cf3ffd7175170c2',
    url: 'https://files.pythonhosted.org/packages/7a/bb/736b8a6f08294fded810483abfe649ccbf71c2e373548e29913945b7e864/sentencepiece-0.2.3-cp310-cp310-win_amd64.whl',
  },
  {
    name: 'numpy.whl',
    size: 12904620,
    sha: 'f0fd6321b839904e15c46e0d257fdd101dd7f530fe03fd6359c1ea63738703f3',
    url: 'https://files.pythonhosted.org/packages/a3/dd/4b822569d6b96c39d1215dbae0582fd99954dcbcf0c1a13c61783feaca3f/numpy-2.2.6-cp310-cp310-win_amd64.whl',
  },
  {
    name: 'pyyaml.whl',
    size: 162259,
    sha: '062fea43a552b0ffbf93d8da953736ec9968bae79439e54aefb697e13fd5d954',
    url: 'https://files.pythonhosted.org/packages/ef/41/e1924299536c6a0a9798a57ebc70cec08d028151d5f6d279997c76b90258/pyyaml-6.0.5-cp310-cp310-win_amd64.whl',
  },
];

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
    let err = '';
    child.stdout.resume();
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} 退出码 ${code}：${err.trim().slice(0, 300)}`));
    });
  });
}

async function find7z() {
  if (process.env.SEVEN_ZIP && existsSync(process.env.SEVEN_ZIP)) return process.env.SEVEN_ZIP;
  const ebCache = join(homedir(), '.cache', 'electron-builder');
  if (existsSync(ebCache)) {
    for (const entry of await readdir(ebCache)) {
      if (!entry.startsWith('7zip@')) continue;
      const dir = join(ebCache, entry);
      for (const sub of await readdir(dir)) {
        for (const candidate of [
          join(dir, sub, 'bin', '7zz'),
          join(dir, sub, 'bin', '7za'),
          join(dir, sub, '7zz'),
          join(dir, sub, '7za'),
        ]) {
          if (existsSync(candidate)) return candidate;
        }
      }
    }
  }
  for (const name of ['7z', '7zz', '7za']) {
    try {
      await run(name, ['i']);
      return name;
    } catch {
      // 继续
    }
  }
  for (const candidate of ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe']) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function download(spec, sevenZip) {
  const target = join(TMP, spec.name);
  if (existsSync(target) && (await sha256(target)) === spec.sha) {
    log(`[缓存] ${spec.name}`);
    return target;
  }
  log(`[下载] ${spec.name}`);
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
  const digest = await sha256(temp);
  const info = await stat(temp);
  if (info.size !== spec.size || digest !== spec.sha) {
    await rm(temp, { force: true });
    throw new Error(`${spec.name} 校验失败（体积 ${info.size}，SHA-256 ${digest}），请重试或检查网络`);
  }
  await import('node:fs/promises').then(({ rename }) => rename(temp, target));
  return target;
}

async function extract(sevenZip, archive, outDir) {
  await mkdir(outDir, { recursive: true });
  await run(sevenZip, ['x', '-y', `-o${outDir}`, archive]);
}

const REQUIRED = [
  join(PY_DIR, 'python.exe'),
  join(PY_DIR, 'python310.dll'),
  join(SITE, 'ctranslate2', '__init__.py'),
  join(SITE, 'sentencepiece', '__init__.py'),
  join(SITE, 'numpy', '__init__.py'),
  join(OPUS_DIR, 'runner.py'),
  join(OPUS_DIR, 'ct2', 'en-zh', 'shared_vocabulary.json'),
  join(OPUS_DIR, 'ct2', 'ja-zh', 'shared_vocabulary.json'),
  join(OPUS_DIR, 'spm', 'en-zh', 'source.spm'),
  join(OPUS_DIR, 'spm', 'en-zh', 'target.spm'),
  join(OPUS_DIR, 'spm', 'ja-zh', 'source.spm'),
  join(OPUS_DIR, 'spm', 'ja-zh', 'target.spm'),
];

async function verify() {
  const missing = REQUIRED.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    log(`[缺失] ${missing.map((item) => item.replace(ROOT, '.')).join(', ')}`);
  } else {
    log('[结果] resources/opus 运行时文件齐全。');
  }
  return missing;
}

async function main() {
  const missing = await verify();
  if (missing.length === 0) return;
  if (verifyOnly) process.exit(1);

  const sevenZip = await find7z();
  if (!sevenZip) {
    throw new Error('未找到 7-Zip：请设置 SEVEN_ZIP 或安装 7-Zip（Windows 自带 C:\\Program Files\\7-Zip\\7z.exe）');
  }
  log(`[7z] ${sevenZip}`);
  await mkdir(TMP, { recursive: true });
  await mkdir(SITE, { recursive: true });

  for (const spec of ARCHIVES) {
    const archive = await download(spec, sevenZip);
    if (spec.name === 'python-embed.zip') {
      await extract(sevenZip, archive, PY_DIR);
      // 嵌入式 Python 默认不加载 site-packages，这里显式写 ._pth
      await writeFile(
        join(PY_DIR, 'python310._pth'),
        ['python310.zip', '.', 'Lib\\site-packages', 'import site', ''].join('\n'),
        'utf8',
      );
    } else {
      await extract(sevenZip, archive, SITE);
    }
  }

  // Python / CTranslate2 依赖 VC 运行库：从 resources/bin 复制到 python 目录（app-local）
  for (const dll of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
    const source = join(ROOT, 'resources', 'bin', dll);
    if (existsSync(source)) await copyFile(source, join(PY_DIR, dll));
    else log(`[提示] resources/bin/${dll} 不存在，先执行 node scripts/fetch-binaries.mjs`);
  }

  const stillMissing = await verify();
  if (stillMissing.length > 0) throw new Error(`解包后仍缺文件：${stillMissing.join(', ')}`);
  log('[结果] resources/opus 运行时已就绪。');
}

main().catch((error) => {
  console.error(`[失败] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
