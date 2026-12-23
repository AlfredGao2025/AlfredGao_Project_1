import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, app, dialog, type OpenDialogOptions } from 'electron';
import {
  BUILTIN_MODELS,
  BUILTIN_MODEL_NOTICE,
  DEFAULT_ASR_TIER,
  MODEL_CATALOG,
  MODEL_EXCLUDED_NOTICE,
  MODEL_LOCAL_NOTICE,
  MODEL_TOTAL_HINT,
  assessModelDisk,
  builtinModelSpecById,
  modelSpecById,
  resolveModelState,
  type BuiltinModelSpec,
  type LocalModelSpec,
} from '../../shared/models';
import type {
  BuiltinModelState,
  LocalModelInfo,
  ModelOverview,
  ModelProgressEvent,
} from '../../shared/ipc';
import { claimTask, releaseTask } from './task-gate';

/**
 * 本地模型仓库（ASR-02）
 *
 * 口径：
 * - 模型统一放用户数据目录 models/，不进入项目目录。
 * - ASR small 与 Opus-MT int8 随安装包内置（resources/models），首启按内置 SHA-256
 *   校验后复制到 models/；删除后不再自动补齐，可用“恢复内置”重建。
 * - 其余档位按需下载：保留 `.part` 可续传；完成写 models/manifest.json 记录体积与校验。
 * - 当前环境可能无法访问模型源：未配置 QINGJIAN_MODEL_BASE_URL 时明确提示，
 *   并提供“导入本地模型”与“演示引擎”两条可验证路径。
 * - 真实引擎检测：whisper.cpp（QINGJIAN_WHISPER 或 PATH 中的 whisper-cli）、
 *   Opus-MT 运行时（QINGJIAN_OPUS_RUNNER）；检测不到时由 UI 明确标注使用演示引擎。
 */

/** 模型目录 */
export function modelsRoot(): string {
  return join(app.getPath('userData'), 'models');
}

/** 打包资源根目录：安装包内为 resources，开发时为仓库 resources/ */
function resourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
}

/** 安装包内置模型目录（resources/models） */
export function builtinModelsRoot(): string {
  return join(resourcesRoot(), 'models');
}

function modelPath(spec: LocalModelSpec): string {
  return join(modelsRoot(), spec.fileName);
}

/** 模型文件绝对路径（真实引擎启动参数使用；未知模型返回 null） */
export function modelFilePath(id: string): string | null {
  const spec = modelSpecById(id);
  return spec ? modelPath(spec) : null;
}

function partPathOf(spec: LocalModelSpec): string {
  return `${modelPath(spec)}.part`;
}

function manifestPath(): string {
  return join(modelsRoot(), 'manifest.json');
}

interface ManifestEntry {
  sizeBytes: number;
  sha256?: string;
  /** true=按下载源校验；false=本地导入未与官方 manifest 比对 */
  verified: boolean;
  updatedAt: string;
  source?: string;
}

type ModelManifest = Record<string, ManifestEntry>;

async function readManifest(): Promise<ModelManifest> {
  try {
    const raw = await readFile(manifestPath(), 'utf8');
    const parsed = JSON.parse(raw) as ModelManifest;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(manifest: ModelManifest): Promise<void> {
  await mkdir(modelsRoot(), { recursive: true });
  const temp = `${manifestPath()}.tmp`;
  await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(temp, manifestPath());
}

async function sizeOf(path: string): Promise<number> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

/** 计算 SHA-256（模型下载/导入校验用，不做素材全量校验） */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

// ---------- 安装包内置模型：首启播种 / 删除后恢复 ----------

/** 已处理过内置播种的模型 id（写入 models/builtin-seeded.json，保证用户删除后不被静默还原） */
function seededMarkerPath(): string {
  return join(modelsRoot(), 'builtin-seeded.json');
}

async function readSeededIds(): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await readFile(seededMarkerPath(), 'utf8')) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

async function writeSeededIds(ids: Set<string>): Promise<void> {
  await mkdir(modelsRoot(), { recursive: true });
  const temp = `${seededMarkerPath()}.tmp`;
  await writeFile(temp, `${JSON.stringify([...ids], null, 2)}\n`, 'utf8');
  await rename(temp, seededMarkerPath());
}

/** 安装包内内置文件的实际体积（0 表示缺失或体积不符） */
async function builtinSourceSize(builtin: BuiltinModelSpec): Promise<number> {
  const size = await sizeOf(join(builtinModelsRoot(), builtin.fileName));
  return size === builtin.sizeBytes ? size : 0;
}

/**
 * 把单个内置模型复制到用户模型目录并校验
 *
 * - force=false：目标已存在（用户下载/导入过）或存在 .part 时不覆盖，仅补 manifest；
 * - force=true：用于“恢复内置”，覆盖现有文件；
 * - 体积或 SHA-256 与构建时记录不一致则丢弃临时文件并报错，不写入 manifest。
 */
async function seedBuiltinFile(builtin: BuiltinModelSpec, force: boolean): Promise<boolean> {
  const source = join(builtinModelsRoot(), builtin.fileName);
  if ((await builtinSourceSize(builtin)) === 0) return false;

  const target = join(modelsRoot(), builtin.fileName);
  await mkdir(modelsRoot(), { recursive: true });

  if (!force && existsSync(target)) {
    // 已有文件：哈希与内置一致才补写 manifest（不重复复制，避免每次启动多搬 260MB）
    const size = await sizeOf(target);
    if (size === builtin.sizeBytes && (await sha256File(target)) === builtin.sha256) {
      const manifest = await readManifest();
      manifest[builtin.id] = {
        sizeBytes: size,
        sha256: builtin.sha256,
        verified: true,
        updatedAt: new Date().toISOString(),
        source: 'builtin',
      };
      await writeManifest(manifest);
      return true;
    }
    return false;
  }
  if (!force && existsSync(`${target}.part`)) return false;

  const temp = `${target}.builtin`;
  await rm(temp, { force: true });
  await copyFile(source, temp);
  const size = await sizeOf(temp);
  const sha256 = size === builtin.sizeBytes ? await sha256File(temp) : '';
  if (size !== builtin.sizeBytes || sha256 !== builtin.sha256) {
    await rm(temp, { force: true });
    throw new Error(`内置模型校验失败：${builtin.fileName}（体积 ${size}，期望 ${builtin.sizeBytes}）`);
  }

  await rm(target, { force: true });
  await rename(temp, target);
  const manifest = await readManifest();
  manifest[builtin.id] = {
    sizeBytes: size,
    sha256,
    verified: true,
    updatedAt: new Date().toISOString(),
    source: 'builtin',
  };
  await writeManifest(manifest);
  // 不发进度事件：内置播种不是“下载任务”，否则任务中心会多出假的模型下载条目
  return true;
}

let seedPromise: Promise<void> | null = null;

/** 首启播种内置模型（幂等：已播种过的模型不再还原，用户删除后需点“恢复内置”） */
export function seedBuiltinModels(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      const seeded = await readSeededIds();
      for (const builtin of BUILTIN_MODELS) {
        if (seeded.has(builtin.id)) continue;
        try {
          if (await seedBuiltinFile(builtin, false)) {
            seeded.add(builtin.id);
          }
        } catch (error: unknown) {
          // 内置文件损坏/复制失败不阻塞启动：写日志、下次启动重试，状态仍按文件事实展示
          console.warn(
            `[builtin-model] ${builtin.fileName} 播种失败：`,
            error instanceof Error ? error.message : error,
          );
        }
      }
      await writeSeededIds(seeded);
    })();
  }
  return seedPromise;
}

/** 恢复内置模型（删除或损坏后重建；安装包内没有该文件时给出可读错误） */
export async function restoreBuiltinModel(id: string): Promise<LocalModelInfo | null> {
  const builtin = builtinModelSpecById(id);
  if (!builtin) throw new Error('该模型不随安装包内置，请使用“下载”或“导入”');
  if (downloads.has(id)) throw new Error('该模型正在下载，请先取消再恢复内置');
  if ((await builtinSourceSize(builtin)) === 0) {
    throw new Error(`安装包内未找到可用的内置模型文件（${builtin.fileName}），请改用下载或导入`);
  }
  await seedBuiltinFile(builtin, true);
  const seeded = await readSeededIds();
  seeded.add(id);
  await writeSeededIds(seeded);
  return modelInfo(id);
}

/** 内置模型在安装包内的可用性（设置页据此展示“恢复内置”与体积） */
export async function builtinModelStates(): Promise<BuiltinModelState[]> {
  const states: BuiltinModelState[] = [];
  for (const builtin of BUILTIN_MODELS) {
    states.push({
      id: builtin.id,
      fileName: builtin.fileName,
      sizeBytes: await builtinSourceSize(builtin),
      sha256: builtin.sha256,
      upstream: builtin.upstream,
      license: builtin.license,
    });
  }
  return states;
}

/** 可用空间（字节） */
async function freeBytesOf(dir: string): Promise<number> {
  try {
    const info = await statfs(dir);
    const bsize = Number(info.bsize);
    const bavail = Number(info.bavail);
    return Number.isFinite(bsize) && Number.isFinite(bavail) ? bsize * bavail : 0;
  } catch {
    return 0;
  }
}

/** 单个模型状态（供列表与 ASR/翻译启动前判断） */
export async function modelInfo(id: string): Promise<LocalModelInfo | null> {
  const spec = modelSpecById(id);
  if (!spec) return null;
  // 首启播种内置模型；等待完成后状态才是最终值（避免列表里出现“未下载”误导）
  await seedBuiltinModels();
  await mkdir(modelsRoot(), { recursive: true });
  const manifest = await readManifest();
  const builtin = builtinModelSpecById(id);
  const status = resolveModelState(spec, {
    exists: existsSync(modelPath(spec)),
    sizeBytes: await sizeOf(modelPath(spec)),
    partialBytes: await sizeOf(partPathOf(spec)),
    manifest: manifest[id],
  });

  return {
    id: spec.id,
    kind: spec.kind,
    tier: spec.tier,
    label: spec.label,
    version: spec.version,
    fileName: spec.fileName,
    approxLabel: spec.approxLabel,
    approxBytes: spec.approxBytes,
    required: spec.required,
    defaultSelected:
      spec.tier === 'small' || spec.id === 'opus-mt-int8' || spec.id === 'opus-mt-ja-zh-int8',
    state: status.state,
    sizeBytes: status.sizeBytes,
    partialBytes: status.partialBytes,
    message: status.message,
    builtinAvailable: builtin ? (await builtinSourceSize(builtin)) > 0 : false,
  };
}

export async function listModelInfos(): Promise<LocalModelInfo[]> {
  const infos: LocalModelInfo[] = [];
  for (const spec of MODEL_CATALOG) {
    const info = await modelInfo(spec.id);
    if (info) infos.push(info);
  }
  return infos;
}

/** 模型是否可立即用于真实引擎 */
export async function isModelReady(id: string): Promise<boolean> {
  return (await modelInfo(id))?.state === 'ready';
}

/** 检测可执行文件是否存在（ENOENT 才算不存在，其他错误说明命令存在） */
function commandAvailable(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(bin, ['-h'], { timeout: 4000, windowsHide: true }, (error) => {
      if (!error) {
        resolve(true);
        return;
      }
      const code = (error as NodeJS.ErrnoException).code;
      // ENOEXEC：二进制不属于当前平台（例如 Linux 上放了 Windows 的 whisper-cli.exe），视为不可用
      resolve(code !== 'ENOENT' && code !== 'ENOEXEC');
    });
  });
}

let whisperAvailable: Promise<boolean> | null = null;
let opusAvailable: Promise<boolean> | null = null;

/**
 * whisper.cpp 可执行文件路径
 *
 * 优先级：QINGJIAN_WHISPER → 安装包 resources/bin（用户可自行放入 whisper-cli.exe）→ PATH。
 */
export function whisperBinary(): string {
  if (process.env.QINGJIAN_WHISPER) return process.env.QINGJIAN_WHISPER;
  const bundled = join(resourcesRoot(), 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
  return existsSync(bundled) ? bundled : 'whisper-cli';
}

export function isWhisperAvailable(): Promise<boolean> {
  if (!whisperAvailable) {
    const configured = process.env.QINGJIAN_WHISPER;
    whisperAvailable = configured
      ? Promise.resolve(existsSync(configured))
      : commandAvailable(whisperBinary()).then((ok) => (ok ? true : commandAvailable('whisper')));
  }
  return whisperAvailable;
}

/** Opus-MT runner 启动方式：command + 固定前置参数（内置 Python runner 需要脚本路径） */
export interface OpusRunnerCommand {
  command: string;
  prefixArgs: string[];
  /** 来源：内置 Python runner / resources/bin 独立 runner / 环境变量覆盖 */
  source: 'bundled' | 'bin' | 'env';
}

/**
 * 内置 Opus-MT runner：resources/opus/runner.py + 随包 Python 运行时
 *
 * 安装包内为 Windows embeddable Python（python/python.exe）+ 预装 site-packages；
 * 开发态（Linux/macOS）回退系统 python3，便于用本机 ctranslate2 联调。
 */
function bundledOpusRunner(): OpusRunnerCommand | null {
  const dir = join(resourcesRoot(), 'opus');
  const script = join(dir, 'runner.py');
  if (!existsSync(script)) return null;
  if (process.platform === 'win32') {
    const python = join(dir, 'python', 'python.exe');
    return existsSync(python) ? { command: python, prefixArgs: [script], source: 'bundled' } : null;
  }
  return { command: 'python3', prefixArgs: [script], source: 'bundled' };
}

/** 兼容外部独立 runner：把 opus-runner.exe 放进 resources/bin 也能用 */
function binOpusRunner(): OpusRunnerCommand | null {
  const candidate = join(resourcesRoot(), 'bin', process.platform === 'win32' ? 'opus-runner.exe' : 'opus-runner');
  return existsSync(candidate) ? { command: candidate, prefixArgs: [], source: 'bin' } : null;
}

/**
 * Opus-MT runner 自动定位（不再强依赖 QINGJIAN_OPUS_RUNNER）
 *
 * 优先级：环境变量覆盖 → 内置 Python runner → resources/bin 独立 runner → 不可用。
 */
export function opusRunnerCommand(): OpusRunnerCommand | null {
  const override = process.env.QINGJIAN_OPUS_RUNNER;
  if (override && existsSync(override)) {
    return { command: override, prefixArgs: [], source: 'env' };
  }
  return bundledOpusRunner() ?? binOpusRunner();
}

/** 兼容旧调用：只返回可执行文件路径（内置 Python runner 返回 python.exe） */
export function opusRunnerBinary(): string | null {
  return opusRunnerCommand()?.command ?? null;
}

/** 探测内置 Python 能否 import 翻译依赖（避免界面误报“Opus-MT 可用”） */
function pythonHasTranslateDeps(python: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(python, ['-c', 'import ctranslate2, sentencepiece'], { timeout: 15000, windowsHide: true }, (error) => {
      resolve(!error);
    });
  });
}

export function isOpusAvailable(): Promise<boolean> {
  if (!opusAvailable) {
    const command = opusRunnerCommand();
    if (!command) {
      opusAvailable = Promise.resolve(false);
    } else if (command.source === 'bundled') {
      opusAvailable = pythonHasTranslateDeps(command.command);
    } else {
      opusAvailable = Promise.resolve(true);
    }
  }
  return opusAvailable;
}

/**
 * Qwen 日→中 推理运行时（llama.cpp 的 llama-cli）
 * 查找顺序：环境变量 QINGJIAN_LLAMA_CLI → resources/bin/llama/llama-cli(.exe) → PATH
 */
export function llamaBinary(): string {
  const env = process.env.QINGJIAN_LLAMA_CLI;
  if (env && env.trim().length > 0) return env.trim();
  const name = process.platform === 'win32' ? 'llama-cli.exe' : 'llama-cli';
  const bundled = join(resourcesRoot(), 'bin', 'llama', name);
  if (existsSync(bundled)) return bundled;
  const legacy = join(resourcesRoot(), 'bin', name);
  if (existsSync(legacy)) return legacy;
  return name;
}

let llamaAvailable: Promise<boolean> | null = null;

/** llama-cli 是否可执行（用 --version 探测，失败即视为不可用 → 日→中回退 Opus-MT） */
export function isLlamaAvailable(): Promise<boolean> {
  if (!llamaAvailable) {
    const command = llamaBinary();
    llamaAvailable = new Promise<boolean>((resolve) => {
      execFile(command, ['--version'], { timeout: 15000, windowsHide: true }, (error) => {
        resolve(!error);
      });
    });
  }
  return llamaAvailable;
}

/** 模型仓库总览（设置页/智能字幕弹窗共用） */
export async function modelOverview(): Promise<ModelOverview> {
  await mkdir(modelsRoot(), { recursive: true });
  const models = await listModelInfos();
  const freeBytes = await freeBytesOf(modelsRoot());
  const disk = assessModelDisk(
    freeBytes,
    MODEL_CATALOG,
    models.filter((item) => item.state === 'ready').map((item) => item.id),
  );
  const [whisper, opus, builtinModels] = await Promise.all([
    isWhisperAvailable(),
    isOpusAvailable(),
    builtinModelStates(),
  ]);
  const base = process.env.QINGJIAN_MODEL_BASE_URL;
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  // V1 默认组合 small（约 0.5GB）+ Opus（约 0.3GB）常驻串行，预留约 1GB
  const memoryAdequate = freeMem >= 1024 * 1024 * 1024;

  return {
    modelsPath: modelsRoot(),
    models,
    defaultAsrTier: DEFAULT_ASR_TIER,
    totalHint: MODEL_TOTAL_HINT,
    localNotice: MODEL_LOCAL_NOTICE,
    excludedNotice: MODEL_EXCLUDED_NOTICE,
    asrEngineAvailable: whisper,
    translateEngineAvailable: opus,
    demoEngineNote:
      '真实引擎不可用时可勾选“使用演示引擎”：内置演示识别/翻译只用于跑通分块、检查点、续跑与入轨流程，结果会明确标注“演示”，不代表真实识别或翻译质量。',
    disk,
    memory: {
      totalBytes: totalMem,
      freeBytes: freeMem,
      adequate: memoryAdequate,
      message: memoryAdequate
        ? `内存可用：small（约 0.5GB）与 Opus（约 0.3GB）常驻串行；V1 不支持 large-v3（V1.1 评估）。`
        : `当前空闲内存偏低（${Math.round(freeMem / (1024 * 1024))}MB），small + Opus 约需 0.8GB；内存不足时请关闭其他应用，或改用 ASR base 档。`,
    },
    downloadSourceConfigured: Boolean(base),
    downloadSourceNote: base
      ? `下载源：${base}`
      : '未配置模型下载源（QINGJIAN_MODEL_BASE_URL），当前环境无法联网下载模型；可“导入本地模型”离线安装，或使用演示引擎验证流程。',
    builtinDir: builtinModelsRoot(),
    builtinTotalBytes: builtinModels.reduce((sum, item) => sum + item.sizeBytes, 0),
    builtinNotice: BUILTIN_MODEL_NOTICE,
    builtinModels,
  };
}

// ---------- 模型下载（保留 .part 可续传） ----------

interface DownloadState {
  canceled: boolean;
  request?: http.ClientRequest;
}

const downloads = new Map<string, DownloadState>();
const listeners = new Set<(event: ModelProgressEvent) => void>();

export function subscribeModelEvents(callback: (event: ModelProgressEvent) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function emit(event: ModelProgressEvent): void {
  for (const listener of listeners) listener(event);
}

function expectedSha256(id: string): string | undefined {
  return process.env[`QINGJIAN_MODEL_SHA256_${id.toUpperCase().replace(/-/g, '_')}`];
}

/** 取消下载（保留 .part 可续传） */
export function cancelModelDownload(id: string): void {
  const state = downloads.get(id);
  if (!state) return;
  state.canceled = true;
  state.request?.destroy(new Error('下载已取消'));
}

/** 实际下载：支持 Range 续传、内容长度校验与可选 SHA-256 校验 */
async function runDownload(spec: LocalModelSpec, baseUrl: string, state: DownloadState): Promise<void> {
  const target = modelPath(spec);
  const part = partPathOf(spec);
  const existing = await sizeOf(part);
  const base = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${base}/${encodeURIComponent(spec.fileName)}`);
  const client = url.protocol === 'http:' ? http : https;

  let startAt = existing;
  let totalBytes: number | undefined;
  let received = existing;

  await new Promise<void>((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: 'GET',
        headers: existing > 0 ? { Range: `bytes=${existing}-` } : {},
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status === 416 && existing > 0) {
          response.resume();
          resolve();
          return;
        }
        if (status !== 200 && status !== 206) {
          response.resume();
          reject(new Error(`模型下载失败：HTTP ${status}（${url.toString()}）`));
          return;
        }

        const append = status === 206 && existing > 0;
        if (!append) {
          startAt = 0;
          received = 0;
        }
        const length = Number(response.headers['content-length'] ?? 0);
        if (Number.isFinite(length) && length > 0) totalBytes = length + startAt;

        const file = createWriteStream(part, { flags: append ? 'a' : 'w' });
        let lastEmit = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const now = Date.now();
          if (now - lastEmit < 200) return;
          lastEmit = now;
          emit({
            id: spec.id,
            state: 'downloading',
            progress: totalBytes ? Math.min(99, Math.round((received / totalBytes) * 100)) : 0,
            receivedBytes: received,
            totalBytes,
          });
        });
        response.on('error', reject);
        file.on('error', reject);
        file.on('finish', resolve);
        response.pipe(file);
      },
    );
    state.request = request;
    request.on('error', reject);
    request.end();
  });

  if (state.canceled) throw new Error('下载已取消');

  emit({
    id: spec.id,
    state: 'verifying',
    progress: 99,
    receivedBytes: received,
    totalBytes,
  });

  const sizeBytes = await sizeOf(part);
  if (totalBytes && sizeBytes < totalBytes) {
    throw new Error(`模型下载不完整（${sizeBytes}/${totalBytes} 字节），已保留 .part 可续传`);
  }
  if (sizeBytes < spec.approxBytes * 0.2) {
    throw new Error('模型文件过小，下载源可能返回了错误页面；已保留 .part 供排查');
  }

  const sha256 = await sha256File(part);
  const expected = expectedSha256(spec.id);
  if (expected && expected.toLowerCase() !== sha256.toLowerCase()) {
    throw new Error('模型 SHA-256 校验失败，请删除 .part 后重新下载');
  }

  await rm(target, { force: true });
  await rename(part, target);
  const manifest = await readManifest();
  manifest[spec.id] = {
    sizeBytes,
    sha256,
    verified: true,
    updatedAt: new Date().toISOString(),
    source: url.toString(),
  };
  await writeManifest(manifest);
  emit({ id: spec.id, state: 'ready', progress: 100, receivedBytes: sizeBytes, totalBytes: sizeBytes });
}

/** 下载模型；未配置下载源时给出可读错误（不静默失败） */
export async function downloadModel(id: string): Promise<void> {
  const spec = modelSpecById(id);
  if (!spec) throw new Error('未知模型');
  const base = process.env.QINGJIAN_MODEL_BASE_URL;
  if (!base) {
    throw new Error(
      '未配置模型下载源（QINGJIAN_MODEL_BASE_URL），当前环境无法联网下载模型。可在设置页“导入本地模型”离线安装，或勾选“使用演示引擎”验证流程。',
    );
  }
  if (downloads.has(id)) throw new Error('该模型正在下载');

  await mkdir(modelsRoot(), { recursive: true });
  const alreadyReady = await isModelReady(id);
  const disk = assessModelDisk(
    await freeBytesOf(modelsRoot()),
    alreadyReady ? [] : [spec],
    alreadyReady ? [id] : [],
  );
  if (!disk.ok) throw new Error(`磁盘空间不足：${disk.message}`);

  claimTask('model-download', id);
  const state: DownloadState = { canceled: false };
  downloads.set(id, state);
  emit({ id, state: 'downloading', progress: 0, receivedBytes: 0 });

  try {
    await runDownload(spec, base, state);
  } catch (error: unknown) {
    if (state.canceled) {
      emit({ id, state: 'canceled', progress: 0, receivedBytes: 0, error: '下载已取消（.part 已保留）' });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    emit({ id, state: 'failed', progress: 0, receivedBytes: 0, error: message });
    throw error;
  } finally {
    downloads.delete(id);
    releaseTask('model-download', id);
  }
}

/** 删除模型文件、未完成 .part 与 manifest 记录 */
export async function deleteModel(id: string): Promise<void> {
  const spec = modelSpecById(id);
  if (!spec) throw new Error('未知模型');
  if (downloads.has(id)) cancelModelDownload(id);
  await rm(modelPath(spec), { force: true });
  await rm(partPathOf(spec), { force: true });
  const manifest = await readManifest();
  if (manifest[id]) {
    delete manifest[id];
    await writeManifest(manifest);
  }
}

/** 导入本地模型文件（离线环境可验证模型可用性检测与真实引擎接入） */
export async function importLocalModel(id: string): Promise<LocalModelInfo | null> {
  const spec = modelSpecById(id);
  if (!spec) throw new Error('未知模型');
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
  const options: OpenDialogOptions = {
    title: `导入本地模型：${spec.label}`,
    properties: ['openFile'],
    filters: [
      { name: '模型文件', extensions: ['bin', 'gguf', 'onnx', 'zip'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  };
  const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  if (picked.canceled || picked.filePaths.length === 0) return null;
  const source = picked.filePaths[0];

  await mkdir(modelsRoot(), { recursive: true });
  const sizeBytes = await sizeOf(source);
  if (sizeBytes <= 0) throw new Error('所选模型文件为空');
  const freeBytes = await freeBytesOf(modelsRoot());
  if (freeBytes > 0 && freeBytes < sizeBytes + 64 * 1024 * 1024) {
    throw new Error('磁盘空间不足：导入模型需要复制文件，请先释放空间');
  }

  const target = modelPath(spec);
  const temp = `${target}.importing`;
  await rm(temp, { force: true });
  await copyFile(source, temp);
  const copied = await sizeOf(temp);
  if (copied !== sizeBytes) {
    await rm(temp, { force: true });
    throw new Error('模型复制不完整，请重试');
  }
  const sha256 = await sha256File(temp);
  await rm(target, { force: true });
  await rename(temp, target);

  const manifest = await readManifest();
  manifest[spec.id] = {
    sizeBytes: copied,
    sha256,
    verified: false,
    updatedAt: new Date().toISOString(),
    source,
  };
  await writeManifest(manifest);
  emit({ id: spec.id, state: 'ready', progress: 100, receivedBytes: copied, totalBytes: copied });
  return modelInfo(spec.id);
}

/** 清理导入残留（.importing）与临时 manifest，启动时调用 */
export async function cleanupModelResidue(): Promise<void> {
  for (const spec of MODEL_CATALOG) {
    await rm(`${modelPath(spec)}.importing`, { force: true });
  }
  await rm(join(modelsRoot(), 'manifest.json.tmp'), { force: true });
}
