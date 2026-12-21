import { LIMITS } from './constants';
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
}

interface FfprobeJson {
  streams?: FfprobeStream[];
  format?: { duration?: string; bit_rate?: string };
}

/** 解析 ffprobe 帧率字符串，例如 `30000/1001` */
function parseFfprobeRate(value?: string): number | undefined {
  if (!value) return undefined;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return undefined;
  return num / den;
}

/** 从 pix_fmt 推断位深（10bit / 12bit 会在兼容性判定中被拒绝） */
function parseFfprobeBitDepth(pixFmt?: string): number {
  if (!pixFmt) return 8;
  if (/p10|10le|10be|p010/.test(pixFmt)) return 10;
  if (/p12|12le|12be|p012/.test(pixFmt)) return 12;
  return 8;
}

/** HDR 判定：PQ / HLG 传输特性或 BT.2020 色域 */
function parseFfprobeHdr(stream: FfprobeStream): boolean {
  const transfer = String(stream.color_transfer ?? '');
  const primaries = String(stream.color_primaries ?? '');
  return ['smpte2084', 'arib-std-b67'].includes(transfer) || primaries === 'bt2020';
}

/**
 * 解析 ffprobe `-print_format json -show_format -show_streams` 输出。
 * 真实媒体探测统一以 ffprobe 结果为准；文件名/扩展名只用于展示与前置提示。
 */
export function parseFfprobeJson(raw: string): ProbeInfo {
  let parsed: FfprobeJson;
  try {
    parsed = JSON.parse(raw) as FfprobeJson;
  } catch {
    throw new Error('无法解析 ffprobe 输出');
  }

  const streams = parsed.streams ?? [];
  // 封面图（attached_pic）不是视频轨，避免误判为视频素材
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
    fps: parseFfprobeRate(video?.avg_frame_rate) ?? parseFfprobeRate(video?.r_frame_rate),
    codec: video?.codec_name ?? audio?.codec_name,
    bitDepth: video ? parseFfprobeBitDepth(video.pix_fmt) : undefined,
    hdr: video ? parseFfprobeHdr(video) : undefined,
    bitrateBps,
    hasAudio: Boolean(audio),
  };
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
