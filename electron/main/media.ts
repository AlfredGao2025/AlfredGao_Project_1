import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { ProbeInfo } from '../../shared/media';

/**
 * FFmpeg / ffprobe 封装（MED-01 / MED-02 / MED-06）
 *
 * 约定（评审报告 §3.2、02 §1）：
 * - 仓库不提交二进制；优先使用环境变量，其次打包后的 resources/bin，最后回退 PATH。
 * - 导入只做 ffprobe + 文件 size/mtime，不做全量 SHA-256。
 * - 缩略图 / 波形统一落在用户缓存目录，可清理，不影响原素材。
 */

const FFPROBE_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 60_000;

/** 解析可执行文件路径：环境变量 > 打包资源目录 > PATH */
function binaryPath(name: 'ffmpeg' | 'ffprobe'): string {
  const envKey = name === 'ffmpeg' ? 'QINGJIAN_FFMPEG' : 'QINGJIAN_FFPROBE';
  const fromEnv = process.env[envKey];
  if (fromEnv) return fromEnv;

  const exeName = process.platform === 'win32' ? `${name}.exe` : name;
  if (app.isPackaged) {
    const bundled = join(process.resourcesPath, 'bin', exeName);
    if (existsSync(bundled)) return bundled;
  }
  return exeName;
}

/** ffmpeg 可执行文件路径（预览副本生成等模块复用） */
export function ffmpegPath(): string {
  return binaryPath('ffmpeg');
}

/** ffprobe 可执行文件路径 */
export function ffprobePath(): string {
  return binaryPath('ffprobe');
}

interface RunResult {
  stdout: string;
  stderr: string;
}

/** 执行外部命令（不经过 shell，避免路径注入与引号问题） */
function run(bin: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`${bin} 执行失败：${String(stderr || error.message).trim().slice(0, 300)}`));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** ffprobe 是否可用（设置页展示；不可用时导入会给出可读提示） */
export async function isFfprobeAvailable(): Promise<boolean> {
  try {
    await run(binaryPath('ffprobe'), ['-version'], 5000);
    return true;
  } catch {
    return false;
  }
}

/** 解析 ffprobe 的帧率字符串，例如 `30000/1001` */
function parseRate(value?: string): number | undefined {
  if (!value) return undefined;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return undefined;
  return num / den;
}

/** 从 pix_fmt 推断位深（10bit / 12bit 会在 MED-07 被拒绝） */
function parseBitDepth(pixFmt?: string): number {
  if (!pixFmt) return 8;
  if (/p10|10le|10be|p010/.test(pixFmt)) return 10;
  if (/p12|12le|12be|p012/.test(pixFmt)) return 12;
  return 8;
}

/** HDR 判定：PQ / HLG 传输特性或 BT.2020 色域 */
function parseHdr(stream: Record<string, unknown>): boolean {
  const transfer = String(stream.color_transfer ?? '');
  const primaries = String(stream.color_primaries ?? '');
  return ['smpte2084', 'arib-std-b67'].includes(transfer) || primaries === 'bt2020';
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  pix_fmt?: string;
  color_transfer?: string;
  color_primaries?: string;
  duration?: string;
  bit_rate?: string;
  disposition?: { attached_pic?: number };
  [key: string]: unknown;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; bit_rate?: string };
}

/** ffprobe 探测单个文件，返回统一单位（ms / bps）的元信息 */
export async function probeMedia(filePath: string): Promise<ProbeInfo> {
  const { stdout } = await run(
    binaryPath('ffprobe'),
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    FFPROBE_TIMEOUT_MS,
  );

  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new Error('无法解析 ffprobe 输出');
  }

  const streams = parsed.streams ?? [];
  const video = streams.find(
    (stream) => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const format = parsed.format ?? {};

  const durationSec = Number(format.duration ?? video?.duration ?? audio?.duration ?? 0);
  const durationMs = Number.isFinite(durationSec) ? Math.max(0, Math.round(durationSec * 1000)) : 0;

  const kind = video ? 'video' : 'audio';
  const bitrateRaw = Number(format.bit_rate ?? video?.bit_rate ?? 0);
  const bitrateBps = Number.isFinite(bitrateRaw) && bitrateRaw > 0 ? bitrateRaw : undefined;

  return {
    kind,
    durationMs,
    width: video?.width,
    height: video?.height,
    fps: parseRate(video?.avg_frame_rate) ?? parseRate(video?.r_frame_rate),
    codec: video?.codec_name ?? audio?.codec_name,
    bitDepth: video ? parseBitDepth(video.pix_fmt) : undefined,
    hdr: video ? parseHdr(video) : undefined,
    bitrateBps,
    hasAudio: Boolean(audio),
  };
}

/** 缓存子目录（缩略图 / 波形），随缓存目录一起可清理 */
export function mediaCacheDir(kind: 'thumbs' | 'waveforms'): string {
  return join(app.getPath('userData'), 'cache', kind);
}

/** 缩略图路径（按素材 id 固定，重开项目无需再写入项目文件） */
export function thumbnailPathOf(assetId: string): string {
  return join(mediaCacheDir('thumbs'), `${assetId}.jpg`);
}

/** 波形图路径 */
export function waveformPathOf(assetId: string): string {
  return join(mediaCacheDir('waveforms'), `${assetId}.png`);
}

/** 生成视频缩略图（取 1 秒处或 1/4 时长的首帧，缩放到 480 宽） */
export async function generateThumbnail(
  assetId: string,
  filePath: string,
  durationMs: number,
): Promise<string | null> {
  const out = thumbnailPathOf(assetId);
  const seekSec = Math.min(1, Math.max(0, durationMs / 4000));
  try {
    await mkdir(mediaCacheDir('thumbs'), { recursive: true });
    await run(
      binaryPath('ffmpeg'),
      [
        '-hide_banner',
        '-v',
        'error',
        '-ss',
        seekSec.toFixed(3),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=480:-2',
        '-q:v',
        '4',
        '-y',
        out,
      ],
      FFMPEG_TIMEOUT_MS,
    );
    return existsSync(out) ? out : null;
  } catch {
    // 缩略图失败不阻塞导入（预览/导出仍可工作）
    return null;
  }
}

/** 生成音频波形图（showwavespic），用于素材卡片与 A1 片段占位 */
export async function generateWaveform(assetId: string, filePath: string): Promise<string | null> {
  const out = waveformPathOf(assetId);
  try {
    await mkdir(mediaCacheDir('waveforms'), { recursive: true });
    await run(
      binaryPath('ffmpeg'),
      [
        '-hide_banner',
        '-v',
        'error',
        '-i',
        filePath,
        // 只解码前 5 分钟，避免 10GB 长音频生成波形时长时间占用 CPU
        '-t',
        '300',
        '-filter_complex',
        'showwavespic=s=640x140:colors=0x5b8dff',
        '-frames:v',
        '1',
        '-y',
        out,
      ],
      FFMPEG_TIMEOUT_MS,
    );
    return existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

/** 首帧 poster 缓存目录（长 GOP seek 占位，MED-06） */
export function posterDir(): string {
  return join(app.getPath('userData'), 'cache', 'posters');
}

/** poster 路径：按素材 id + 秒级时间缓存，避免拖动时重复抽帧 */
export function posterPathOf(assetId: string, timeMs: number): string {
  const second = Math.max(0, Math.floor(timeMs / 1000));
  return join(posterDir(), `${assetId}_${second}.jpg`);
}

/** 单个素材最多保留的 poster 数量（超出按 mtime 清理最旧） */
const MAX_POSTERS_PER_ASSET = 60;

async function prunePosters(assetId: string): Promise<void> {
  try {
    const files = (await readdir(posterDir())).filter((file) => file.startsWith(`${assetId}_`));
    if (files.length <= MAX_POSTERS_PER_ASSET) return;
    const items = await Promise.all(
      files.map(async (file) => {
        const path = join(posterDir(), file);
        const info = await stat(path);
        return { path, mtimeMs: info.mtimeMs };
      }),
    );
    items.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of items.slice(0, items.length - MAX_POSTERS_PER_ASSET)) {
      await rm(item.path, { force: true });
    }
  } catch {
    // 清理失败不影响 poster 返回
  }
}

/**
 * 生成（或复用）指定源时间的首帧 poster。
 * 长 GOP 文件 seek 期间先用 poster 占位，seek 完成后再覆盖为解码帧。
 */
export async function generatePoster(
  assetId: string,
  sourcePath: string,
  timeMs: number,
): Promise<{ path: string; cacheHit: boolean; generatedMs: number }> {
  const out = posterPathOf(assetId, timeMs);
  if (existsSync(out)) return { path: out, cacheHit: true, generatedMs: 0 };

  const started = Date.now();
  await mkdir(posterDir(), { recursive: true });
  await run(
    ffmpegPath(),
    [
      '-hide_banner',
      '-v',
      'error',
      // 输入前 seek：直接定位到目标关键帧，长 GOP 也能数百毫秒内出图
      '-ss',
      String(Math.max(0, Math.floor(timeMs / 1000))),
      '-i',
      sourcePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=480:-2',
      '-q:v',
      '4',
      '-y',
      out,
    ],
    FFMPEG_TIMEOUT_MS,
  );
  await prunePosters(assetId);
  return { path: out, cacheHit: false, generatedMs: Date.now() - started };
}
