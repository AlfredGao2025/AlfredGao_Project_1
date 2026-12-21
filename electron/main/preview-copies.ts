import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { toAppMediaUrl } from '../../shared/ipc';
import type {
  GeneratePreviewInput,
  PreviewCopyEntry,
  PreviewCopyStatus,
  PreviewProgressEvent,
} from '../../shared/ipc';
import { allowMediaPaths } from './app-media';
import { ffmpegPath } from './media';
import { killProcessTree, longTaskSpawnOptions } from './process-tree';

/**
 * H.265 4K 8bit 源的 1080p H.264 预览副本（MED-08 / PRV-02）
 *
 * 规则：
 * - 仅服务预览；导出始终读原片，删除副本不影响项目与导出。
 * - 缓存独立于项目（userData/cache/previews），可删除/重建。
 * - 生成写 .part，完成后原子重命名；取消/失败清理 .part。
 * - 状态：missing / generating / ready / failed，进度经 preview:event 推给渲染进程。
 * - 启动时清理残留 .part（崩溃恢复）。
 */

interface ManifestEntry {
  assetId: string;
  sourcePath: string;
  fileName: string;
  durationMs: number;
  createdAt: string;
  lastError?: string;
}

interface Job {
  child: ChildProcess;
  progress: number;
  cancelled: boolean;
}

const jobs = new Map<string, Job>();
const listeners = new Set<(event: PreviewProgressEvent) => void>();

export function previewsDir(): string {
  return join(app.getPath('userData'), 'cache', 'previews');
}

function copyPath(assetId: string): string {
  return join(previewsDir(), `${assetId}.mp4`);
}

function partPath(assetId: string): string {
  return `${copyPath(assetId)}.part`;
}

function manifestPath(): string {
  return join(previewsDir(), 'index.json');
}

/** 订阅状态事件（主进程内部），返回取消订阅函数 */
export function subscribePreviewEvents(callback: (event: PreviewProgressEvent) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function emit(event: PreviewProgressEvent): void {
  for (const listener of listeners) listener(event);
}

async function readManifest(): Promise<Record<string, ManifestEntry>> {
  try {
    const raw = await readFile(manifestPath(), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, ManifestEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(manifest: Record<string, ManifestEntry>): Promise<void> {
  await mkdir(previewsDir(), { recursive: true });
  const temp = `${manifestPath()}.tmp`;
  await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(temp, manifestPath());
}

async function fileReady(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0 ? info.size : null;
  } catch {
    return null;
  }
}

/** 查询单个素材的预览副本状态 */
export async function getPreviewStatus(assetId: string): Promise<PreviewCopyStatus> {
  const job = jobs.get(assetId);
  if (job) return { assetId, state: 'generating', progress: job.progress };

  const path = copyPath(assetId);
  const size = await fileReady(path);
  if (size !== null) {
    allowMediaPaths([path]);
    return { assetId, state: 'ready', progress: 100, url: toAppMediaUrl(path), sizeBytes: size };
  }

  const manifest = await readManifest();
  const entry = manifest[assetId];
  if (entry?.lastError) {
    return { assetId, state: 'failed', progress: 0, error: entry.lastError };
  }
  return { assetId, state: 'missing', progress: 0 };
}

export async function getPreviewStatuses(assetIds: string[]): Promise<PreviewCopyStatus[]> {
  const result: PreviewCopyStatus[] = [];
  for (const assetId of assetIds) result.push(await getPreviewStatus(assetId));
  return result;
}

/** 开始生成（或重建）预览副本；同一素材重复调用返回当前状态 */
export async function generatePreview(input: GeneratePreviewInput): Promise<PreviewCopyStatus> {
  if (jobs.has(input.assetId)) {
    return { assetId: input.assetId, state: 'generating', progress: jobs.get(input.assetId)!.progress };
  }

  await mkdir(previewsDir(), { recursive: true });
  await rm(partPath(input.assetId), { force: true });
  // 旧副本保留到新副本生成成功，重建失败时不丢失已可用的预览

  const target = partPath(input.assetId);
  const args = [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-i',
    input.sourcePath,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    // 固定 1080p 画布：只缩不放（源为 4K 时才生效；本任务只对 4K H.265 触发）
    '-vf',
    'scale=-2:1080:flags=bicubic',
    '-r',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    '-f',
    'mp4',
    target,
  ];

  let child: ChildProcess;
  try {
    child = spawn(ffmpegPath(), args, longTaskSpawnOptions());
  } catch (error: unknown) {
    return { assetId: input.assetId, state: 'failed', progress: 0, error: String(error) };
  }

  const job: Job = { child, progress: 0, cancelled: false };
  jobs.set(input.assetId, job);
  emit({ assetId: input.assetId, state: 'generating', progress: 0 });

  let buffer = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const [key, value] = line.trim().split('=');
      if (key !== 'out_time_us' && key !== 'out_time_ms') continue;
      const microseconds = Number(value);
      if (!Number.isFinite(microseconds) || input.durationMs <= 0) continue;
      const progress = Math.min(99, Math.max(0, Math.round((microseconds / 1000 / input.durationMs) * 100)));
      if (progress > job.progress) {
        job.progress = progress;
        emit({ assetId: input.assetId, state: 'generating', progress });
      }
    }
  });

  child.on('error', (error) => {
    jobs.delete(input.assetId);
    void rm(partPath(input.assetId), { force: true });
    emit({ assetId: input.assetId, state: 'failed', progress: 0, error: String(error) });
  });

  child.on('close', (code) => {
    jobs.delete(input.assetId);
    void (async () => {
      if (job.cancelled) {
        await rm(partPath(input.assetId), { force: true });
        emit({ assetId: input.assetId, state: 'missing', progress: 0 });
        return;
      }

      const manifest = await readManifest();
      const size = await fileReady(partPath(input.assetId));
      if (code === 0 && size !== null) {
        const path = copyPath(input.assetId);
        // Windows 上 rename 不能覆盖已有文件，先删旧副本再原子替换
        await rm(path, { force: true });
        await rename(partPath(input.assetId), path);
        manifest[input.assetId] = {
          assetId: input.assetId,
          sourcePath: input.sourcePath,
          fileName: input.fileName,
          durationMs: input.durationMs,
          createdAt: new Date().toISOString(),
        };
        await writeManifest(manifest);
        allowMediaPaths([path]);
        emit({
          assetId: input.assetId,
          state: 'ready',
          progress: 100,
          sizeBytes: size,
          url: toAppMediaUrl(path),
        });
        return;
      }

      await rm(partPath(input.assetId), { force: true });
      const error = `ffmpeg 退出码 ${code ?? 'null'}`;
      manifest[input.assetId] = {
        assetId: input.assetId,
        sourcePath: input.sourcePath,
        fileName: input.fileName,
        durationMs: input.durationMs,
        createdAt: manifest[input.assetId]?.createdAt ?? new Date().toISOString(),
        lastError: error,
      };
      await writeManifest(manifest);
      emit({ assetId: input.assetId, state: 'failed', progress: 0, error });
    })();
  });

  return { assetId: input.assetId, state: 'generating', progress: 0 };
}

/** 取消生成：杀进程并清理 .part，状态回到 missing */
export async function cancelPreview(assetId: string): Promise<void> {
  const job = jobs.get(assetId);
  if (!job) return;
  job.cancelled = true;
  killProcessTree(job.child, 'SIGTERM');
  const timer = setTimeout(() => {
    if (jobs.has(assetId)) killProcessTree(job.child, 'SIGKILL');
  }, 2000);
  timer.unref?.();
  await rm(partPath(assetId), { force: true });
  emit({ assetId, state: 'missing', progress: 0 });
}

/** 删除预览副本（只删缓存，不动原片） */
export async function deletePreview(assetId: string): Promise<void> {
  const job = jobs.get(assetId);
  if (job) {
    job.cancelled = true;
    killProcessTree(job.child, 'SIGKILL');
    jobs.delete(assetId);
  }
  await rm(partPath(assetId), { force: true });
  await rm(copyPath(assetId), { force: true });

  const manifest = await readManifest();
  if (manifest[assetId]) {
    delete manifest[assetId];
    await writeManifest(manifest);
  }
  emit({ assetId, state: 'missing', progress: 0 });
}

/** 设置页：列出缓存中的预览副本（含失败/生成中条目） */
export async function listPreviewCopies(): Promise<PreviewCopyEntry[]> {
  const manifest = await readManifest();
  const entries: PreviewCopyEntry[] = [];

  for (const entry of Object.values(manifest)) {
    const status = await getPreviewStatus(entry.assetId);
    if (status.state === 'missing') continue;
    entries.push({
      assetId: entry.assetId,
      fileName: entry.fileName,
      sourcePath: entry.sourcePath,
      durationMs: entry.durationMs,
      sizeBytes: status.sizeBytes ?? 0,
      updatedAt: entry.createdAt,
      state: status.state,
      url: status.url,
    });
  }

  for (const assetId of jobs.keys()) {
    if (entries.some((entry) => entry.assetId === assetId)) continue;
    const source = manifest[assetId];
    entries.push({
      assetId,
      fileName: source?.fileName ?? assetId,
      sourcePath: source?.sourcePath ?? '',
      durationMs: source?.durationMs ?? 0,
      sizeBytes: 0,
      updatedAt: new Date().toISOString(),
      state: 'generating',
    });
  }

  return entries;
}

/** 启动清理：删除崩溃/取消遗留的 .part，并清理无文件且无错误的清单项 */
export async function cleanupPreviewCache(): Promise<void> {
  try {
    await mkdir(previewsDir(), { recursive: true });
    const files = await readdir(previewsDir());
    for (const file of files) {
      if (file.endsWith('.part') || file.endsWith('.part.mp4')) {
        await rm(join(previewsDir(), file), { force: true });
      }
    }

    const manifest = await readManifest();
    let changed = false;
    for (const [assetId, entry] of Object.entries(manifest)) {
      if (entry.lastError) continue;
      if ((await fileReady(copyPath(assetId))) === null) {
        delete manifest[assetId];
        changed = true;
      }
    }
    if (changed) await writeManifest(manifest);
  } catch {
    // 缓存清理失败不影响启动
  }
}

/** 应用退出前终止所有生成任务 */
export function cancelAllPreviews(): void {
  for (const job of jobs.values()) {
    job.cancelled = true;
    killProcessTree(job.child, 'SIGKILL');
  }
  jobs.clear();
}
