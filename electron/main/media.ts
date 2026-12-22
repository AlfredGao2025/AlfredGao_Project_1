import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { ProbeInfo } from '../../shared/media';
import { parseFfprobeJson } from '../../shared/media';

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

let ffmpegVersionCache: Promise<{ major: number; minor: number } | null> | null = null;

/** 读取 ffmpeg 主/次版本（用于选择滤镜图传参方式；读取失败返回 null） */
export function ffmpegVersion(): Promise<{ major: number; minor: number } | null> {
  if (!ffmpegVersionCache) {
    ffmpegVersionCache = new Promise((resolve) => {
      execFile(
        ffmpegPath(),
        ['-hide_banner', '-version'],
        { timeout: FFPROBE_TIMEOUT_MS },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const match = /ffmpeg version (\d+)\.(\d+)/.exec(stdout);
          resolve(match ? { major: Number(match[1]), minor: Number(match[2]) } : null);
        },
      );
    });
  }
  return ffmpegVersionCache;
}

/**
 * 以文件方式传入 filter_complex 的参数（版本兼容）
 * - `-filter_complex_script <file>`：7.1 起弃用，8.1-dev/master 已移除；
 * - `-/filter_complex <file>`：7.1 起可用。
 * 取交集策略：≥7.1 用新语法，更老版本回退旧语法；版本未知时保持旧语法。
 */
export async function filterGraphFileArgs(path: string): Promise<string[]> {
  const version = await ffmpegVersion();
  const supportsNew = Boolean(
    version && (version.major > 7 || (version.major === 7 && version.minor >= 1)),
  );
  return supportsNew ? ['-/filter_complex', path] : ['-filter_complex_script', path];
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

/** ffprobe 探测单个文件，返回统一单位（ms / bps）的元信息 */
export async function probeMedia(filePath: string): Promise<ProbeInfo> {
  const { stdout } = await run(
    binaryPath('ffprobe'),
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    FFPROBE_TIMEOUT_MS,
  );
  // 解析逻辑放在 shared/media.ts，便于单元测试覆盖 4K/10bit/HDR/60fps 判定
  return parseFfprobeJson(stdout);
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
