import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import {
  estimateAsrTimeMs,
  mergeChunkSegments,
  planAsrChunks,
  splitLongAsrSegment,
  type AsrChunkPlan,
  type AsrLanguage,
  type AsrSegment,
} from '../../shared/asr';
import { asrSpecByTier, type AsrTier } from '../../shared/models';
import { createId, videoTrackDurationMs } from '../../shared/project';
import type {
  AsrEngineId,
  AsrProgressEvent,
  AsrResult,
  AsrRuntimeStatus,
  AsrStartRequest,
  AsrStartResult,
} from '../../shared/ipc';
import type { MediaAsset, ProjectFile } from '../../shared/types';
import { ffmpegPath } from './media';
import { isModelReady, isWhisperAvailable, modelFilePath, whisperBinary } from './models';
import { claimTask, releaseTask } from './task-gate';
import { killProcessTree, longTaskSpawnOptions } from './process-tree';

/**
 * 本地语音识别任务（ASR-03 / ASR-05）
 *
 * 实现要点：
 * - 只处理 V1 视频轨原声：按片段顺序提取 16kHz 单声道 WAV，A1 不参与。
 * - 单片段 >10 分钟切块、相邻块 5 秒重叠；每块完成即写 asr-job.json，重启从第一个未完成块继续。
 * - 重叠区按时间窗口 + 文本归一化去重（shared/asr.ts）。
 * - 取消/失败保留检查点并删除当前块 WAV；取消不修改项目字幕。
 * - 真实引擎为 whisper.cpp CLI（QINGJIAN_WHISPER + 已就绪模型）；不可用时由调用方显式允许的演示引擎替代。
 */

interface CheckpointChunk extends AsrChunkPlan {
  status: 'pending' | 'done' | 'failed';
  segments?: AsrSegment[];
  error?: string;
}

interface AsrCheckpointFile {
  schemaVersion: 1;
  jobId: string;
  projectId: string;
  signature: string;
  tier: AsrTier;
  language: AsrLanguage;
  engine: AsrEngineId;
  createdAt: string;
  updatedAt: string;
  durationMs: number;
  status: 'running' | 'done' | 'canceled' | 'failed';
  detectedLanguage: string;
  chunks: CheckpointChunk[];
  error?: string;
}

interface ActiveAsrJob {
  id: string;
  projectId: string;
  engine: AsrEngineId;
  checkpoint: AsrCheckpointFile;
  canceled: boolean;
  child: ChildProcess | null;
  currentWav: string | null;
  startedAt: number;
  slowHintSent: boolean;
  /** 本次请求的项目素材快照（用于提取音频；检查点不保存路径） */
  assets: MediaAsset[];
}

const listeners = new Set<(event: AsrProgressEvent) => void>();
let activeJob: ActiveAsrJob | null = null;
let lastEvent: AsrProgressEvent | null = null;

export function subscribeAsrEvents(callback: (event: AsrProgressEvent) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function emit(event: AsrProgressEvent): void {
  lastEvent = event;
  for (const listener of listeners) listener(event);
}

function safeSegment(value: string): string {
  return value.replace(/[^\w.-]/g, '_').slice(0, 80) || 'project';
}

function jobDirOf(projectId: string): string {
  return join(app.getPath('userData'), 'cache', 'asr', safeSegment(projectId));
}

function checkpointPathOf(projectId: string): string {
  return join(jobDirOf(projectId), 'asr-job.json');
}

async function readCheckpoint(projectId: string): Promise<AsrCheckpointFile | null> {
  try {
    const raw = await readFile(checkpointPathOf(projectId), 'utf8');
    const parsed = JSON.parse(raw) as AsrCheckpointFile;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.chunks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function saveCheckpoint(checkpoint: AsrCheckpointFile): Promise<void> {
  checkpoint.updatedAt = new Date().toISOString();
  await mkdir(jobDirOf(checkpoint.projectId), { recursive: true });
  const target = checkpointPathOf(checkpoint.projectId);
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
  await rename(temp, target);
}

/** 同步清洗：删除当前块 WAV（取消/失败/完成后都不保留） */
async function removeCurrentWav(job: ActiveAsrJob): Promise<void> {
  if (!job.currentWav) return;
  const path = job.currentWav;
  job.currentWav = null;
  await rm(path, { force: true });
}

function signatureOf(project: ProjectFile, tier: AsrTier, language: AsrLanguage, engine: AsrEngineId): string {
  const clips = project.videoClips
    .map((clip) => {
      const asset = project.media.find((item) => item.id === clip.assetId);
      return `${clip.assetId}:${clip.sourceInMs}-${clip.sourceOutMs}:${asset?.path ?? ''}`;
    })
    .join('|');
  return `${tier}|${language}|${engine}|${clips}`;
}

/**
 * 识别结果 → 字幕级片段：引擎常把两句话合成一条（例如 9 秒一条含两句），
 * 入检查点前统一按标点/字符/时长拆开，导入字幕时即为短条，且时间轴与原段落总时长对齐。
 */
function toSubtitleSegments(segments: AsrSegment[]): AsrSegment[] {
  return segments.flatMap((segment) => splitLongAsrSegment(segment));
}

/** 检查点 → 对外结果（完成块按 5 秒重叠去重后返回） */
function toAsrResult(checkpoint: AsrCheckpointFile): AsrResult {
  const results: Record<number, AsrSegment[]> = {};
  for (const chunk of checkpoint.chunks) {
    if (chunk.status === 'done') results[chunk.index] = chunk.segments ?? [];
  }
  return {
    jobId: checkpoint.jobId,
    projectId: checkpoint.projectId,
    engine: checkpoint.engine,
    tier: checkpoint.tier,
    language: checkpoint.language,
    detectedLanguage: checkpoint.detectedLanguage,
    segments: mergeChunkSegments(checkpoint.chunks, results),
    chunkCount: checkpoint.chunks.length,
    completedChunks: checkpoint.chunks.filter((chunk) => chunk.status === 'done').length,
    status: checkpoint.status,
    updatedAt: checkpoint.updatedAt,
    error: checkpoint.error,
  };
}

/** 当前项目识别状态（重新打开应用后可续跑/查看结果） */
export async function getAsrStatus(projectId: string): Promise<AsrRuntimeStatus> {
  const checkpoint = await readCheckpoint(projectId);
  const active = activeJob?.projectId === projectId;
  const result = checkpoint ? toAsrResult(checkpoint) : null;
  return {
    active,
    lastEvent: lastEvent && (active || lastEvent.jobId === checkpoint?.jobId) ? lastEvent : null,
    checkpoint: result,
  };
}

export async function getAsrResult(projectId: string): Promise<AsrResult | null> {
  const checkpoint = await readCheckpoint(projectId);
  return checkpoint ? toAsrResult(checkpoint) : null;
}

/** 清除检查点（识别中禁止清除，避免破坏运行中的任务） */
export async function clearAsrCheckpoint(projectId: string): Promise<void> {
  if (activeJob?.projectId === projectId) {
    throw new Error('识别任务正在运行，请先取消或等待完成');
  }
  await rm(jobDirOf(projectId), { recursive: true, force: true });
}

// ---------- 音频提取与引擎调用 ----------

function extractChunk(
  job: ActiveAsrJob,
  sourcePath: string,
  startMs: number,
  endMs: number,
  outPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const durationSec = Math.max(0.001, (endMs - startMs) / 1000);
    const args = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-ss',
      (startMs / 1000).toFixed(3),
      '-i',
      sourcePath,
      '-t',
      durationSec.toFixed(3),
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      'wav',
      outPath,
    ];
    const child = spawn(ffmpegPath(), args, longTaskSpawnOptions());
    job.child = child;
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-600);
    });
    child.on('error', (error) => {
      job.child = null;
      reject(new Error(`无法启动 FFmpeg：${String(error)}`));
    });
    child.on('close', (code) => {
      job.child = null;
      if (job.canceled) {
        resolve();
        return;
      }
      if (code !== 0) {
        reject(new Error(`音频提取失败（FFmpeg 退出码 ${code ?? 'null'}）：${stderr.trim().slice(-300)}`));
        return;
      }
      if (!existsSync(outPath)) {
        reject(new Error('音频提取失败：未生成 WAV 文件'));
        return;
      }
      resolve();
    });
  });
}

interface WhisperJson {
  transcription?: { offsets?: { from?: number; to?: number }; text?: string }[];
  result?: { language?: string };
  params?: { language?: string };
}

const SKIP_ASR_TEXT = /^\[(blank_audio|music|silence| applause|笑声|音乐)\]$/i;

async function runWhisperChunk(
  job: ActiveAsrJob,
  wavPath: string,
  modelPath: string,
  language: AsrLanguage,
): Promise<{ segments: AsrSegment[]; language?: string }> {
  const prefix = wavPath.replace(/\.wav$/i, '');
  const jsonPath = `${prefix}.json`;
  await rm(jsonPath, { force: true });

  const args = [
    '-m',
    modelPath,
    '-f',
    wavPath,
    '-l',
    language === 'auto' ? 'auto' : language,
    '-oj',
    '-of',
    prefix,
    '-np',
  ];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(whisperBinary(), args, longTaskSpawnOptions());
    job.child = child;
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-800);
    });
    child.on('error', (error) => {
      job.child = null;
      reject(new Error(`无法启动 whisper.cpp（${whisperBinary()}）：${String(error)}`));
    });
    child.on('close', (code) => {
      job.child = null;
      if (job.canceled) {
        resolve();
        return;
      }
      if (code !== 0) {
        reject(new Error(`whisper.cpp 识别失败（退出码 ${code ?? 'null'}）：${stderr.trim().slice(-400)}`));
        return;
      }
      resolve();
    });
  });

  if (job.canceled) return { segments: [] };
  if (!existsSync(jsonPath)) {
    throw new Error('whisper.cpp 未生成 JSON 结果（请确认版本支持 -oj 参数）');
  }
  const raw = await readFile(jsonPath, 'utf8');
  await rm(jsonPath, { force: true });

  let parsed: WhisperJson;
  try {
    parsed = JSON.parse(raw) as WhisperJson;
  } catch {
    throw new Error('无法解析 whisper.cpp JSON 输出');
  }

  const segments: AsrSegment[] = [];
  for (const item of parsed.transcription ?? []) {
    const text = (item.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text || SKIP_ASR_TEXT.test(text)) continue;
    const from = Number(item.offsets?.from ?? 0);
    const to = Number(item.offsets?.to ?? 0);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    segments.push({ startMs: from, endMs: to, text });
  }

  return { segments, language: parsed.result?.language ?? parsed.params?.language };
}

const DEMO_PHRASES: Record<'zh' | 'en' | 'ja', string[]> = {
  zh: [
    '这是本地语音识别的演示结果。',
    '真实模型就绪后会替换为识别文本。',
    '长音频会按五秒重叠分块并自动去重。',
  ],
  en: [
    'This is a demo speech recognition result.',
    'Real transcription replaces this text once the model is ready.',
    'Long audio is split into overlapping chunks with automatic de-duplication.',
  ],
  ja: [
    'これは音声認識のデモ結果です。',
    '実際のモデルを読み込むと認識テキストに置き換わります。',
    '長い音声は重複区間付きのチャンクに分割されます。',
  ],
};

function demoLanguage(language: AsrLanguage): 'zh' | 'en' | 'ja' {
  return language === 'auto' ? 'zh' : language;
}

/** 演示引擎：按块时长生成确定性分段，用于验证切块/续跑/入轨流程（不代表识别质量） */
async function runDemoChunk(job: ActiveAsrJob, chunk: CheckpointChunk): Promise<AsrSegment[]> {
  const delay = Math.max(0, Number(process.env.QINGJIAN_ASR_DEMO_DELAY_MS ?? 600));
  if (delay > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delay);
    });
  }
  if (job.canceled) return [];

  const phrases = DEMO_PHRASES[demoLanguage(job.checkpoint.language)];
  const duration = Math.max(0, chunk.timelineEndMs - chunk.timelineStartMs);
  const segments: AsrSegment[] = [];
  let index = 0;
  for (let offset = 0; offset < duration; offset += 4000) {
    const end = Math.min(offset + 4000, duration);
    segments.push({
      startMs: offset,
      endMs: end,
      text: phrases[index % phrases.length],
    });
    index += 1;
  }
  return segments;
}

// ---------- 任务主流程 ----------

function progressOf(job: ActiveAsrJob, stage: AsrProgressEvent['stage']): number {
  const total = job.checkpoint.chunks.length;
  const done = job.checkpoint.chunks.filter((item) => item.status === 'done').length;
  const partial = stage === 'extracting' || stage === 'recognizing' ? 0.5 : 0;
  return Math.min(99, Math.round(((done + partial) / Math.max(1, total)) * 100));
}

function emitProgress(
  job: ActiveAsrJob,
  stage: AsrProgressEvent['stage'],
  chunk: CheckpointChunk,
  message?: string,
): void {
  const elapsed = Date.now() - job.startedAt;
  const estimate = estimateAsrTimeMs(job.checkpoint.durationMs, job.checkpoint.tier);
  const slowHint = job.engine === 'whisper' && elapsed > estimate * 2;
  if (slowHint && !job.slowHintSent) job.slowHintSent = true;

  emit({
    jobId: job.id,
    stage,
    progress: progressOf(job, stage),
    chunkIndex: chunk.index,
    chunkCount: job.checkpoint.chunks.length,
    clipIndex: chunk.clipIndex + 1,
    clipCount: new Set(job.checkpoint.chunks.map((item) => item.clipIndex)).size,
    outTimeMs: stage === 'extracting' ? chunk.timelineStartMs : chunk.timelineEndMs,
    durationMs: job.checkpoint.durationMs,
    speed:
      job.engine === 'whisper' && elapsed > 0
        ? Math.round(((chunk.timelineEndMs / elapsed) * 1000) / 10) / 100
        : undefined,
    etaMs:
      job.engine === 'whisper'
        ? Math.max(0, estimate - elapsed)
        : null,
    engine: job.engine,
    message:
      message ??
      (slowHint && job.slowHintSent
        ? '识别耗时已超出预估，建议切换 base 档以加快速度（可继续等待或取消）'
        : undefined),
    slowHint: slowHint && job.slowHintSent,
  });
}

function settleJob(job: ActiveAsrJob): void {
  if (activeJob?.id === job.id) activeJob = null;
  releaseTask('asr', job.id);
}

async function runJob(job: ActiveAsrJob): Promise<void> {
  const { checkpoint } = job;

  try {
    for (const chunk of checkpoint.chunks) {
      if (job.canceled) break;
      if (chunk.status === 'done') continue;

      if (!chunk.hasAudio) {
        chunk.status = 'done';
        chunk.segments = [];
        await saveCheckpoint(checkpoint);
        continue;
      }

      const asset = checkpointAsset(job, chunk);
      if (!asset) {
        throw new Error(`缺少素材：${chunk.assetId}`);
      }

      const wavPath = join(jobDirOf(job.projectId), `chunk-${String(chunk.index).padStart(4, '0')}.wav`);
      job.currentWav = wavPath;
      await mkdir(jobDirOf(job.projectId), { recursive: true });

      emitProgress(job, 'extracting', chunk);
      await extractChunk(job, asset.path, chunk.sourceStartMs, chunk.sourceEndMs, wavPath);
      if (job.canceled) break;

      emitProgress(job, 'recognizing', chunk);
      let segments: AsrSegment[] = [];
      if (job.engine === 'whisper') {
        const modelPath = modelFilePath(asrSpecByTier(checkpoint.tier).id);
        if (!modelPath) throw new Error('未找到 ASR 模型文件');
        const result = await runWhisperChunk(job, wavPath, modelPath, checkpoint.language);
        segments = result.segments;
        if (result.language && checkpoint.language === 'auto') {
          checkpoint.detectedLanguage = result.language;
        }
      } else {
        segments = await runDemoChunk(job, chunk);
      }
      if (job.canceled) break;

      chunk.status = 'done';
      chunk.segments = toSubtitleSegments(segments);
      chunk.error = undefined;
      await saveCheckpoint(checkpoint);
      await removeCurrentWav(job);
      emitProgress(job, 'recognizing', chunk);
    }

    if (job.canceled) {
      checkpoint.status = 'canceled';
      await saveCheckpoint(checkpoint);
      settleJob(job);
      emit({
        jobId: job.id,
        stage: 'done',
        progress: progressOf(job, 'done'),
        chunkIndex: checkpoint.chunks.filter((item) => item.status === 'done').length,
        chunkCount: checkpoint.chunks.length,
        outTimeMs: 0,
        durationMs: checkpoint.durationMs,
        engine: job.engine,
        message: '识别已取消，检查点已保留，可继续识别',
        done: true,
        canceled: true,
      });
      return;
    }

    checkpoint.status = 'done';
    await saveCheckpoint(checkpoint);
    const result = toAsrResult(checkpoint);
    settleJob(job);
    emit({
      jobId: job.id,
      stage: 'done',
      progress: 100,
      chunkIndex: checkpoint.chunks.length,
      chunkCount: checkpoint.chunks.length,
      outTimeMs: checkpoint.durationMs,
      durationMs: checkpoint.durationMs,
      engine: job.engine,
      message: `识别完成：${result.segments.length} 段（${checkpoint.chunks.length} 块）`,
      done: true,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checkpoint.status = 'failed';
    checkpoint.error = message;
    try {
      await saveCheckpoint(checkpoint);
    } catch {
      // 检查点写入失败不覆盖原始错误
    }
    settleJob(job);
    emit({
      jobId: job.id,
      stage: 'done',
      progress: progressOf(job, 'done'),
      chunkIndex: checkpoint.chunks.filter((item) => item.status === 'done').length,
      chunkCount: checkpoint.chunks.length,
      outTimeMs: 0,
      durationMs: checkpoint.durationMs,
      engine: job.engine,
      error: message,
      done: true,
    });
  } finally {
    await removeCurrentWav(job);
    settleJob(job);
  }
}

function checkpointAsset(job: ActiveAsrJob, chunk: CheckpointChunk): MediaAsset | undefined {
  return job.assets.find((item) => item.id === chunk.assetId);
}

/** 开始（或继续）识别；真实引擎不可用时必须显式 allowDemo */
export async function startAsr(request: AsrStartRequest): Promise<AsrStartResult> {
  if (activeJob) throw new Error('已有语音识别任务在运行，请等待完成或取消');

  const project = request.project;
  if (project.videoClips.length === 0) {
    throw new Error('时间线没有视频片段，无法识别字幕');
  }
  const durationMs = videoTrackDurationMs(project);
  if (durationMs <= 0) throw new Error('视频轨时长为 0，无法识别字幕');

  const plans = planAsrChunks(project.videoClips, project.media);
  if (plans.length === 0) throw new Error('没有可识别的音频块');

  const modelId = asrSpecByTier(request.tier).id;
  const [modelReady, whisperAvailable] = await Promise.all([isModelReady(modelId), isWhisperAvailable()]);
  const engine: AsrEngineId = modelReady && whisperAvailable ? 'whisper' : 'demo';

  if (engine === 'demo' && !request.allowDemo) {
    const reason = !whisperAvailable
      ? '未检测到 whisper.cpp 可执行文件（可设置 QINGJIAN_WHISPER）'
      : `ASR ${request.tier} 模型未就绪（请先下载或导入模型）`;
    throw new Error(`${reason}，无法开始真实识别；如仅验证流程，请勾选“使用演示引擎”`);
  }

  const jobId = createId('asr');
  const signature = signatureOf(project, request.tier, request.language, engine);
  const previous = await readCheckpoint(project.id);
  let checkpoint: AsrCheckpointFile;
  let resumed = false;

  if (previous && previous.signature === signature) {
    if (previous.status === 'done') {
      throw new Error('已有完成的识别结果，请先导入字幕或清除检查点后再重新识别');
    }
    checkpoint = previous;
    checkpoint.jobId = jobId;
    checkpoint.engine = engine;
    checkpoint.status = 'running';
    checkpoint.error = undefined;
    resumed = previous.chunks.some((chunk) => chunk.status === 'done');
  } else {
    if (previous) await rm(jobDirOf(project.id), { recursive: true, force: true });
    const timestamp = new Date().toISOString();
    checkpoint = {
      schemaVersion: 1,
      jobId,
      projectId: project.id,
      signature,
      tier: request.tier,
      language: request.language,
      engine,
      createdAt: timestamp,
      updatedAt: timestamp,
      durationMs,
      status: 'running',
      detectedLanguage:
        request.language === 'auto' ? (engine === 'demo' ? 'zh' : 'auto') : request.language,
      chunks: plans.map((plan) => ({ ...plan, status: 'pending' })),
    };
  }

  claimTask('asr', jobId);
  const job: ActiveAsrJob = {
    id: jobId,
    projectId: project.id,
    engine,
    checkpoint,
    canceled: false,
    child: null,
    currentWav: null,
    startedAt: Date.now(),
    slowHintSent: false,
    assets: project.media,
  };

  try {
    await saveCheckpoint(checkpoint);
  } catch (error) {
    releaseTask('asr', jobId);
    throw error;
  }

  activeJob = job;
  emit({
    jobId,
    stage: 'preparing',
    progress: progressOf(job, 'preparing'),
    chunkIndex: 0,
    chunkCount: checkpoint.chunks.length,
    outTimeMs: 0,
    durationMs,
    engine,
    message: resumed
      ? `从检查点继续：已完成 ${checkpoint.chunks.filter((chunk) => chunk.status === 'done').length}/${checkpoint.chunks.length} 块`
      : engine === 'demo'
        ? '演示引擎：结果仅用于验证流程'
        : `开始识别：${checkpoint.chunks.length} 块`,
  });

  void runJob(job);

  return { jobId, engine, chunkCount: checkpoint.chunks.length, resumed };
}

/** 取消识别：杀子进程、删除当前块 WAV、保留检查点（不修改项目字幕） */
export function cancelAsr(jobId: string): void {
  const job = activeJob;
  if (!job || job.id !== jobId) return;
  job.canceled = true;
  killProcessTree(job.child, 'SIGTERM');
  const timer = setTimeout(() => {
    if (activeJob?.id === jobId) killProcessTree(job.child, 'SIGKILL');
  }, 1500);
  timer.unref?.();
}

/** 退出前终止识别（检查点保留，下次启动可续跑） */
export function cancelAllAsr(): void {
  if (!activeJob) return;
  activeJob.canceled = true;
  killProcessTree(activeJob.child, 'SIGKILL');
  activeJob = null;
}

export function hasActiveAsr(): boolean {
  return activeJob !== null;
}
