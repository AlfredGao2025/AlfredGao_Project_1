import { LIMITS, SUPPORTED_MEDIA_EXTENSIONS } from './constants';
import type { MediaKind } from './types';

/**
 * 媒体兼容性判定（MED-07 / D13）
 *
 * 口径：H.264/H.265 **4K 8bit SDR** 可导入；H.265 10bit、HDR、H.264 10bit 拒绝，
 * 提示转 SDR 8bit；60fps 源按 30fps 时间线处理；H.265 4K 8bit 源需要 1080p H.264 预览副本。
 * 本文件只做纯判定，不读取文件，便于渲染层与主进程共用并单测。
 */

/** ffprobe 探测出的原始结果（单位已归一为 ms / bps） */
export interface ProbeInfo {
  kind: MediaKind;
  durationMs: number;
  width?: number;
  height?: number;
  /** 平均帧率（可能为非整数，如 29.97） */
  fps?: number;
  /** ffprobe codec_name：h264 / hevc / aac / mp3 … */
  codec?: string;
  /** 位深：8 / 10 / 12 */
  bitDepth?: number;
  /** HDR（PQ / HLG / BT.2020） */
  hdr?: boolean;
  bitrateBps?: number;
  hasAudio?: boolean;
}

export interface CompatibilityResult {
  ok: boolean;
  /** 拒绝原因（ok=false 时必有） */
  reason?: string;
  /** 导入后的提示文案（ok=true 时可能为空） */
  note?: string;
  /** 是否为 4K 源（宽或高 ≥ 3840/2160） */
  is4k: boolean;
  /** 是否需要 1080p H.264 预览副本（仅 H.265 4K 8bit） */
  needsPreviewCopy: boolean;
}

/** 4K 判定阈值：竖向 2160 或横向 3840 */
export function is4kResolution(width?: number, height?: number): boolean {
  if (!width || !height) return false;
  return Math.max(width, height) >= 3840 || Math.min(width, height) >= 2160;
}

/** 依据文件扩展名判断预期类型，用于选择 ffprobe 关注流 */
export function guessKindByExtension(fileName: string): MediaKind {
  const lower = fileName.toLowerCase();
  const audioOnly = ['.mp3', '.wav', '.m4a', '.aac'];
  return audioOnly.some((ext) => lower.endsWith(ext)) ? 'audio' : 'video';
}

/** 文件扩展名是否在支持列表内（仅做前置提示，最终以 ffprobe 结果为准） */
export function isSupportedExtension(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return SUPPORTED_MEDIA_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 人类可读文件体积 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${SIZE_UNITS[unit]}`;
}

/**
 * 10GB 上限对应的时长（按码率估算，MED-02 提示用）。
 * 10GB ≈ 80,000 Mbit，时长上限 ≈ 80,000 ÷ 码率(Mbps) 秒。
 * 码率未知时返回 null（不展示估算）。
 */
export function estimateMaxSecondsFor10GB(bitrateBps?: number): number | null {
  if (!bitrateBps || bitrateBps <= 0) return null;
  const mbps = bitrateBps / 1_000_000;
  return 80_000 / mbps;
}

/**
 * 核心兼容性判定。
 * 顺序很重要：先拒绝 10bit/HDR（不可用），再判断是否需要预览副本与 fps 映射。
 */
export function evaluateCompatibility(probe: ProbeInfo): CompatibilityResult {
  const is4k = is4kResolution(probe.width, probe.height);

  if (probe.kind === 'audio') {
    return { ok: true, is4k: false, needsPreviewCopy: false };
  }

  const codec = (probe.codec ?? '').toLowerCase();
  const bitDepth = probe.bitDepth ?? 8;

  if (bitDepth > 8) {
    return {
      ok: false,
      reason: `源码为 ${bitDepth}bit（${codec || '未知编码'}），不支持 10bit/HDR，请转码为 SDR 8bit H.264/H.265 后重新导入`,
      is4k,
      needsPreviewCopy: false,
    };
  }

  if (probe.hdr) {
    return {
      ok: false,
      reason: '源为 HDR 视频，V1 不支持 HDR，请转码为 SDR 8bit H.264/H.265 后重新导入',
      is4k,
      needsPreviewCopy: false,
    };
  }

  if (codec !== 'h264' && codec !== 'hevc') {
    return {
      ok: false,
      reason: `不支持的视频编码 ${codec || '未知'}，V1 仅支持 H.264 / H.265 8bit SDR`,
      is4k,
      needsPreviewCopy: false,
    };
  }

  const needsPreviewCopy = codec === 'hevc' && is4k;
  const notes: string[] = [];
  if (is4k && codec === 'h264') notes.push('4K H.264 源 · 固定 1080p 画布降采样预览');
  if (needsPreviewCopy) notes.push('4K H.265 源 · 需要 1080p H.264 预览副本（导出读原片）');
  if (probe.fps && probe.fps > 30.5) notes.push(`${Math.round(probe.fps)}fps 源按 30fps 时间线处理`);

  return {
    ok: true,
    note: notes.length > 0 ? notes.join('；') : undefined,
    is4k,
    needsPreviewCopy,
  };
}

/** 单文件 10GB 上限判定（MED-01：超出提示并阻止导入） */
export function exceedsFileLimit(sizeBytes: number): boolean {
  return sizeBytes > LIMITS.maxFileBytes;
}
