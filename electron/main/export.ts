import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { buildAss } from '../../shared/ass';
import { EXPORT_SPECS, assessExportSpace, estimateExportTimeMs, requiredSpaceBytes } from '../../shared/export';
import { projectDurationMs, createId } from '../../shared/project';
import type {
  ExportPrecheckInput,
  ExportPrecheckResult,
  ExportProgressEvent,
  ExportStage,
  ExportStartRequest,
  ExportStartResult,
} from '../../shared/ipc';
import type { ProjectFile } from '../../shared/types';
import { ffmpegPath, probeMedia } from './media';

/**
 * 导出管线（EXP-01/02/03/04/05/06）
 *
 * 口径：
 * - 单次 filter_complex 直写 `<目标>.part`，成功后原子重命名；不逐片段落盘。
 * - 1080p 默认 / 4K30 可选，固定 H.264 8bit + AAC 192kbps MP4，30fps，默认不加 faststart。
 * - 默认烧录 ASS 字幕（按导出分辨率生成 1×/2× 两套），可关闭。
 * - 取消/失败清理 `.part` 与 ASS；启动扫描残留。
 */

interface ExportJob {
  id: string;
  child: ChildProcess;
  canceled: boolean;
  durationMs: number;
  outputPath: string;
  partPath: string;
  assPath?: string;
  stage: ExportStage;
  progress: number;
  stderr: string;
  /** 是否已发出终态事件，避免 error 与 close 重复上报 */
  settled: boolean;
}

interface LedgerEntry {
  jobId: string;
  partPath: string;
  assPath?: string;
  outputPath: string;
  startedAt: string;
}

const listeners = new Set<(event: ExportProgressEvent) => void>();
let activeJob: ExportJob | null = null;

export function subscribeExportEvents(callback: (event: ExportProgressEvent) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function emit(event: ExportProgressEvent): void {
  for (const listener of listeners) listener(event);
}

function ledgerPath(): string {
  return join(app.getPath('userData'), 'cache', 'export-jobs.json');
}

async function readLedger(): Promise<LedgerEntry[]> {
  try {
    const raw = await readFile(ledgerPath(), 'utf8');
    const parsed = JSON.parse(raw) as LedgerEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeLedger(entries: LedgerEntry[]): Promise<void> {
  await mkdir(dirname(ledgerPath()), { recursive: true });
  await writeFile(ledgerPath(), `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
}

async function addLedger(entry: LedgerEntry): Promise<void> {
  const entries = (await readLedger()).filter((item) => item.jobId !== entry.jobId);
  entries.push(entry);
  await writeLedger(entries);
}

async function removeLedger(jobId: string): Promise<void> {
  await writeLedger((await readLedger()).filter((item) => item.jobId !== jobId));
}

/** 可用空间（字节） */
async function freeBytesOf(dir: string): Promise<number> {
  const info = await statfs(dir);
  const bsize = Number(info.bsize);
  const bavail = Number(info.bavail);
  return Number.isFinite(bsize) && Number.isFinite(bavail) ? bsize * bavail : 0;
}

/** 文件系统类型（Linux 用 df -T；其他平台返回 undefined） */
function fsTypeOf(dir: string): Promise<string | undefined> {
  if (process.platform !== 'linux') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile('df', ['-T', '-P', dir], { timeout: 5000 }, (error, stdout) => {
      if (error) {
        resolve(undefined);
        return;
      }
      const lines = String(stdout).trim().split('\n');
      const fields = (lines[lines.length - 1] ?? '').trim().split(/\s+/);
      resolve(fields.length >= 2 ? fields[1] : undefined);
    });
  });
}

/** 导出前预检：成片/所需/可用、FAT32、同卷、耗时与放大提示 */
export async function precheckExport(input: ExportPrecheckInput): Promise<ExportPrecheckResult> {
  const targetDir = input.targetDir ?? app.getPath('downloads');
  let freeBytes = 0;
  let fsType: string | undefined;
  try {
    freeBytes = await freeBytesOf(targetDir);
    fsType = await fsTypeOf(targetDir);
  } catch {
    freeBytes = 0;
  }

  const assessment = assessExportSpace({
    durationMs: input.durationMs,
    presetId: input.presetId,
    freeBytes,
    fsType,
    // ASS 与 .part 都写在目标目录，天然同卷
    sameVolume: true,
  });

  return {
    ...assessment,
    targetDir,
    fsType,
    sameVolume: true,
    estimatedTimeMs: estimateExportTimeMs(input.durationMs, input.presetId),
    upscaleWarning: input.presetId === '4k30' && input.hasUpscaleSource === true,
  };
}

/** FFmpeg filter 路径转义（单引号包裹前的转义） */
function escapeFilterPath(path: string): string {
  return path.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,');
}

interface FfmpegPlan {
  inputs: string[];
  filter: string;
  args: string[];
  /** 音频来源数量（0 表示纯静音） */
  audioStreams: number;
}

/** 构建单次 filter_complex：V1 trim/concat + 原声与 A1 混音 + 可选 ASS 烧录 */
export function buildFfmpegPlan(
  project: ProjectFile,
  presetId: '1080p' | '4k30',
  burnSubtitles: boolean,
  assPath: string | undefined,
  partPath: string,
): FfmpegPlan {
  if (project.videoClips.length === 0) throw new Error('时间线没有视频片段，无法导出');
  const spec = EXPORT_SPECS[presetId];
  const durationMs = projectDurationMs(project);
  const durationSec = (durationMs / 1000).toFixed(3);

  const inputs: string[] = [];
  const filters: string[] = [];
  const videoLabels: string[] = [];
  const audioLabels: string[] = [];

  const assetOf = (assetId: string) => project.media.find((asset) => asset.id === assetId);
  const addInput = (path: string) => {
    inputs.push(path);
    return inputs.length - 1;
  };

  project.videoClips.forEach((clip, index) => {
    const asset = assetOf(clip.assetId);
    if (!asset) throw new Error(`缺少素材：${clip.assetId}`);
    const inputIndex = addInput(asset.path);
    const inSec = (clip.sourceInMs / 1000).toFixed(3);
    const outSec = (clip.sourceOutMs / 1000).toFixed(3);
    const clipDurationSec = (clip.sourceOutMs - clip.sourceInMs) / 1000;

    filters.push(
      `[${inputIndex}:v]trim=start=${inSec}:end=${outSec},setpts=PTS-STARTPTS,` +
        `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,` +
        `pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${spec.fps}[v${index}]`,
    );
    videoLabels.push(`[v${index}]`);

    if (asset.hasAudio) {
      const chain = [
        `[${inputIndex}:a]atrim=start=${inSec}:end=${outSec}`,
        'asetpts=PTS-STARTPTS',
        `volume=${clip.volume}`,
      ];
      if (clip.fadeInMs > 0) chain.push(`afade=t=in:st=0:d=${(clip.fadeInMs / 1000).toFixed(3)}`);
      if (clip.fadeOutMs > 0) {
        const fadeStart = Math.max(0, clipDurationSec - clip.fadeOutMs / 1000);
        chain.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=${(clip.fadeOutMs / 1000).toFixed(3)}`);
      }
      chain.push('aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo');
      filters.push(`${chain.join(',')}[av${index}]`);
    } else {
      // 无音轨的源补静音，保证每段都有音频流可混音
      filters.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=end=${clipDurationSec.toFixed(3)},` +
          `asetpts=PTS-STARTPTS[av${index}]`,
      );
    }
    audioLabels.push(`[av${index}]`);
  });

  project.audioClips.forEach((clip, index) => {
    const asset = assetOf(clip.assetId);
    if (!asset) throw new Error(`缺少素材：${clip.assetId}`);
    const inputIndex = addInput(asset.path);
    const inSec = (clip.sourceInMs / 1000).toFixed(3);
    const outSec = (clip.sourceOutMs / 1000).toFixed(3);
    const clipDurationSec = (clip.sourceOutMs - clip.sourceInMs) / 1000;
    const chain = [
      `[${inputIndex}:a]atrim=start=${inSec}:end=${outSec}`,
      'asetpts=PTS-STARTPTS',
      `volume=${clip.volume}`,
    ];
    if (clip.fadeInMs > 0) chain.push(`afade=t=in:st=0:d=${(clip.fadeInMs / 1000).toFixed(3)}`);
    if (clip.fadeOutMs > 0) {
      const fadeStart = Math.max(0, clipDurationSec - clip.fadeOutMs / 1000);
      chain.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=${(clip.fadeOutMs / 1000).toFixed(3)}`);
    }
    chain.push(`adelay=${Math.round(clip.startMs)}|${Math.round(clip.startMs)}`);
    chain.push('aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo');
    filters.push(`${chain.join(',')}[aa${index}]`);
    audioLabels.push(`[aa${index}]`);
  });

  filters.push(`${videoLabels.join('')}concat=n=${videoLabels.length}:v=1:a=0[vcat]`);

  if (audioLabels.length === 1) {
    filters.push(
      `${audioLabels[0]}apad,atrim=end=${durationSec},asetpts=PTS-STARTPTS[aout]`,
    );
  } else {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,` +
        `apad,atrim=end=${durationSec},asetpts=PTS-STARTPTS[aout]`,
    );
  }

  if (burnSubtitles && assPath) {
    filters.push(`[vcat]subtitles=filename='${escapeFilterPath(assPath)}'[vout]`);
  } else {
    filters.push('[vcat]null[vout]');
  }

  const videoBitrateK = Math.round(spec.videoBitrateBps / 1000);
  const args = ['-hide_banner', '-v', 'error', '-y'];
  for (const input of inputs) args.push('-i', input);
  args.push('-filter_complex', filters.join(';'));
  args.push('-map', '[vout]', '-map', '[aout]');
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-b:v',
    `${videoBitrateK}k`,
    '-maxrate',
    `${videoBitrateK}k`,
    '-bufsize',
    `${videoBitrateK * 2}k`,
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(spec.fps),
  );
  args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
  args.push('-t', durationSec);
  args.push('-progress', 'pipe:1', '-nostats', '-f', 'mp4', partPath);

  return { inputs, filter: filters.join(';'), args, audioStreams: audioLabels.length };
}

/** 开始导出；同一时间只允许一个任务 */
export async function startExport(request: ExportStartRequest): Promise<ExportStartResult> {
  if (activeJob) throw new Error('已有导出任务在运行，请先等待完成或取消');

  const durationMs = projectDurationMs(request.project);
  if (durationMs <= 0) throw new Error('项目时长为 0，无法导出');
  if (durationMs > 180 * 60 * 1000) throw new Error('项目总时长超过 180 分钟上限，无法导出');

  const dir = dirname(request.outputPath);
  await mkdir(dir, { recursive: true });

  const precheck = await precheckExport({
    durationMs,
    presetId: request.presetId,
    targetDir: dir,
    hasUpscaleSource: request.presetId === '4k30',
  });
  if (!precheck.allowed) throw new Error(precheck.reasons.join('；'));

  try {
    const exists = await stat(request.outputPath);
    if (exists.isFile()) throw new Error('目标文件已存在，请换一个文件名导出（不覆盖同名成片）');
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes('已存在')) throw error;
  }

  const jobId = createId('export');
  const partPath = `${request.outputPath}.part`;
  const assPath = request.burnSubtitles ? join(dir, `.qj-sub-${jobId}.ass`) : undefined;

  if (assPath) {
    const spec = EXPORT_SPECS[request.presetId];
    const content = buildAss(request.project.subtitles, request.project.subtitleStyle, spec.width, spec.height);
    await writeFile(assPath, content, 'utf8');
  }

  const plan = buildFfmpegPlan(
    request.project,
    request.presetId,
    request.burnSubtitles,
    assPath,
    partPath,
  );

  // 预估所需空间（与实际成片大小无关，仅预检口径）
  const spec = EXPORT_SPECS[request.presetId];
  const required = requiredSpaceBytes(
    Math.round(((durationMs / 1000) * (spec.videoBitrateBps + spec.audioBitrateBps)) / 8),
    request.presetId,
  );
  if (precheck.freeBytes < required) {
    if (assPath) await rm(assPath, { force: true });
    throw new Error(`可用空间不足（需要至少 ${Math.round(required / 1024 ** 3)}GB）`);
  }

  const child = spawn(ffmpegPath(), plan.args, { windowsHide: true });
  const job: ExportJob = {
    id: jobId,
    child,
    canceled: false,
    durationMs,
    outputPath: request.outputPath,
    partPath,
    assPath,
    stage: 'preparing',
    progress: 0,
    stderr: '',
    settled: false,
  };
  activeJob = job;

  await addLedger({
    jobId,
    partPath,
    assPath,
    outputPath: request.outputPath,
    startedAt: new Date().toISOString(),
  });

  emit({ jobId, stage: 'preparing', progress: 0, outTimeMs: 0, outputPath: request.outputPath });

  child.stdout?.setEncoding('utf8');
  let buffer = '';
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    let outTimeMs = 0;
    let speed: number | undefined;
    let ended = false;

    for (const line of lines) {
      const [key, value] = line.trim().split('=');
      if (key === 'out_time_us' || key === 'out_time_ms') {
        const microseconds = Number(value);
        if (Number.isFinite(microseconds)) outTimeMs = microseconds / 1000;
      }
      if (key === 'speed') {
        const parsed = Number(String(value).replace('x', ''));
        if (Number.isFinite(parsed) && parsed > 0) speed = parsed;
      }
      if (key === 'progress' && value === 'end') ended = true;
    }

    if (outTimeMs <= 0 && !ended) return;
    const progress = ended ? 100 : Math.min(99, Math.round((outTimeMs / durationMs) * 100));
    const stage: ExportStage = ended ? 'finalizing' : 'rendering';
    if (progress <= job.progress && stage === job.stage) return;
    job.progress = progress;
    job.stage = stage;
    emit({
      jobId,
      stage,
      progress,
      outTimeMs: Math.min(outTimeMs, durationMs),
      speed,
      etaMs: speed && !ended ? Math.max(0, Math.round((durationMs - outTimeMs) / speed)) : null,
      outputPath: request.outputPath,
    });
  });

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    job.stderr = `${job.stderr}${chunk}`.slice(-800);
  });

  child.on('error', (error) => {
    void finishWithFailure(job, `无法启动 FFmpeg：${String(error)}`);
  });

  child.on('close', (code) => {
    void (async () => {
      if (job.settled) return;
      job.settled = true;
      if (activeJob?.id === job.id) activeJob = null;
      await removeLedger(job.id);

      if (job.canceled) {
        await cleanupJobFiles(job);
        emit({
          jobId: job.id,
          stage: 'finalizing',
          progress: 0,
          outTimeMs: 0,
          outputPath: job.outputPath,
          done: true,
          canceled: true,
        });
        return;
      }

      if (code !== 0) {
        await cleanupJobFiles(job);
        const detail = job.stderr.trim().split('\n').slice(-2).join(' ');
        emit({
          jobId: job.id,
          stage: 'finalizing',
          progress: 0,
          outTimeMs: 0,
          outputPath: job.outputPath,
          done: true,
          error: `导出失败（FFmpeg 退出码 ${code ?? 'null'}）${detail ? `：${detail}` : ''}`,
        });
        return;
      }

      try {
        await rm(job.outputPath, { force: true });
        await rename(job.partPath, job.outputPath);
        const info = await stat(job.outputPath);
        let outputDurationMs: number | undefined;
        try {
          outputDurationMs = (await probeMedia(job.outputPath)).durationMs;
        } catch {
          outputDurationMs = undefined;
        }
        if (job.assPath) await rm(job.assPath, { force: true });
        emit({
          jobId: job.id,
          stage: 'finalizing',
          progress: 100,
          outTimeMs: job.durationMs,
          outputPath: job.outputPath,
          sizeBytes: info.size,
          durationMs: outputDurationMs,
          done: true,
        });
      } catch (error: unknown) {
        await cleanupJobFiles(job);
        emit({
          jobId: job.id,
          stage: 'finalizing',
          progress: 0,
          outTimeMs: 0,
          outputPath: job.outputPath,
          done: true,
          error: `封装失败：${String(error)}`,
        });
      }
    })();
  });

  return { jobId, outputPath: request.outputPath };
}

async function cleanupJobFiles(job: ExportJob): Promise<void> {
  await rm(job.partPath, { force: true });
  if (job.assPath) await rm(job.assPath, { force: true });
}

async function finishWithFailure(job: ExportJob, message: string): Promise<void> {
  if (job.settled) return;
  job.settled = true;
  if (activeJob?.id === job.id) activeJob = null;
  await removeLedger(job.id);
  await cleanupJobFiles(job);
  emit({
    jobId: job.id,
    stage: 'finalizing',
    progress: 0,
    outTimeMs: 0,
    outputPath: job.outputPath,
    done: true,
    error: message,
  });
}

/** 取消导出：杀进程、清理 `.part` 与 ASS */
export async function cancelExport(jobId: string): Promise<void> {
  const job = activeJob;
  if (!job || job.id !== jobId) return;
  job.canceled = true;
  job.child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (activeJob?.id === jobId) job.child.kill('SIGKILL');
  }, 2000);
  timer.unref?.();
}

/** 退出/启动清理：删除残留 `.part` 与 ASS，写入清理日志 */
export async function cleanupExportResidue(): Promise<void> {
  const entries = await readLedger();
  if (entries.length === 0) return;
  for (const entry of entries) {
    await rm(entry.partPath, { force: true });
    if (entry.assPath) await rm(entry.assPath, { force: true });
  }
  await writeLedger([]);
  // 清理日志（QA-06）
  try {
    const logPath = join(app.getPath('userData'), 'cache', 'export-cleanup.log');
    const line = `${new Date().toISOString()} 清理 ${entries.length} 个残留导出任务\n`;
    await writeFile(logPath, line, { flag: 'a' });
  } catch {
    // 日志失败不影响清理
  }
}

/** 应用退出前终止导出 */
export function cancelAllExports(): void {
  if (!activeJob) return;
  activeJob.canceled = true;
  activeJob.child.kill('SIGKILL');
  activeJob = null;
}

/** 当前是否有导出任务（UI 状态兜底） */
export function hasActiveExport(): boolean {
  return activeJob !== null;
}
