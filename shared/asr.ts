import { LIMITS } from './constants';
import { createId, projectDurationMs } from './project';
import { MIN_CLIP_MS, type EditResult } from './timeline';
import { snapMsToFrame } from './time';
import type { AsrTier } from './models';
import type { MediaAsset, ProjectFile, Subtitle, VideoClip } from './types';

/**
 * 本地语音识别（ASR-03 / ASR-05 / ASR-06）纯函数
 *
 * 口径：
 * - 只识别 V1 视频轨原声：裁剪后的片段按时间线顺序拼接，A1 背景音乐不参与。
 * - 单片段超过 10 分钟切块，相邻块 5 秒重叠，按片段顺序处理。
 * - 识别结果按重叠时间窗口去重，再映射回项目时间线，30fps 帧对齐、最短 1 帧、裁到项目时长。
 * - 导入模式：替换现有字幕 / 追加（重叠跳过并计数）。
 */

/** 单块时长：10 分钟（文档口径 10–15 分钟，取 10 分钟保证长片可续跑） */
export const ASR_CHUNK_MS = 10 * 60 * 1000;

/** 相邻块重叠：5 秒 */
export const ASR_CHUNK_OVERLAP_MS = 5000;

export type AsrLanguage = 'auto' | 'zh' | 'en' | 'ja';

/** 语言选项（中/英/日 + 自动检测） */
export const ASR_LANGUAGES: { id: AsrLanguage; label: string }[] = [
  { id: 'auto', label: '自动检测' },
  { id: 'zh', label: '中文' },
  { id: 'en', label: '英语' },
  { id: 'ja', label: '日语' },
];

export function asrLanguageLabel(language: AsrLanguage): string {
  return ASR_LANGUAGES.find((item) => item.id === language)?.label ?? language;
}

export type AsrImportMode = 'replace' | 'append';

/** 识别片段时间以“块内相对时间”存储，映射到时间线时才加块起点 */
export interface AsrSegment {
  startMs: number;
  endMs: number;
  text: string;
}

/** 长段拆条：按标点/字符/时长把一条识别段拆成多条字幕级片段（实现见 shared/asr-split.ts） */
export {
  ASR_SPLIT_MAX_MS,
  ASR_SPLIT_MAX_CHARS,
  ASR_SPLIT_MIN_MS,
  splitLongAsrSegment,
  type SplitAsrSegment,
} from './asr-split';

/** 一个待处理的音频块（含时间线映射信息） */
export interface AsrChunkPlan {
  /** 全项目内递增的块序号 */
  index: number;
  clipId: string;
  clipIndex: number;
  assetId: string;
  /** 源文件内起止（ms） */
  sourceStartMs: number;
  sourceEndMs: number;
  /** 时间线起止（ms） */
  timelineStartMs: number;
  timelineEndMs: number;
  /** 与上一块的重叠时长（首块为 0） */
  overlapMs: number;
  /** 源片段是否含音频；无音轨时直接跳过，不调用识别 */
  hasAudio: boolean;
}

/**
 * 生成 ASR 分块计划：
 * - 片段时长 ≤ 10 分钟：整段一块。
 * - 超过 10 分钟：从片段入点开始按 10 分钟切，下一块回退 5 秒形成重叠。
 * - 时间线起点按 V1 顺序紧凑累加，保证结果能映射回项目时间。
 */
export function planAsrChunks(
  clips: VideoClip[],
  assets: MediaAsset[],
  options: { chunkMs?: number; overlapMs?: number } = {},
): AsrChunkPlan[] {
  const chunkMs = Math.max(MIN_CLIP_MS, options.chunkMs ?? ASR_CHUNK_MS);
  const overlapMs = Math.max(0, Math.min(options.overlapMs ?? ASR_CHUNK_OVERLAP_MS, chunkMs - MIN_CLIP_MS));
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));

  const plans: AsrChunkPlan[] = [];
  let timelineCursor = 0;

  clips.forEach((clip, clipIndex) => {
    const duration = Math.max(0, clip.sourceOutMs - clip.sourceInMs);
    if (duration < MIN_CLIP_MS) return;

    const asset = assetById.get(clip.assetId);
    const clipTimelineStart = timelineCursor;
    timelineCursor += duration;

    let sourceStart = clip.sourceInMs;
    let previousEnd = -1;

    while (sourceStart < clip.sourceOutMs) {
      const sourceEnd = Math.min(sourceStart + chunkMs, clip.sourceOutMs);
      const overlap = previousEnd > sourceStart ? previousEnd - sourceStart : 0;
      const timelineStartMs = clipTimelineStart + (sourceStart - clip.sourceInMs);
      const timelineEndMs = clipTimelineStart + (sourceEnd - clip.sourceInMs);

      plans.push({
        index: plans.length,
        clipId: clip.id,
        clipIndex,
        assetId: clip.assetId,
        sourceStartMs: sourceStart,
        sourceEndMs: sourceEnd,
        timelineStartMs,
        timelineEndMs,
        overlapMs: overlap,
        hasAudio: asset?.hasAudio !== false,
      });

      if (sourceEnd >= clip.sourceOutMs) break;
      previousEnd = sourceEnd;
      sourceStart = sourceEnd - overlapMs;
    }
  });

  return plans;
}

/** 文本归一化：去空白与常见标点，用于重叠区文本去重 */
export function normalizeAsrText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:"'“”‘’()（）[\]【】]/g, '')
    .trim();
}

/**
 * 合并各块结果并去重：
 * - 块内相对时间 → 时间线绝对时间；
 * - 后一块完全落在上一块重叠区的段丢弃；
 * - 跨重叠区的段把起点裁到上一块结束；
 * - 重叠区内文本相同（归一化后）的段丢弃；
 * - 修正段内重叠，丢弃不足 1 帧的结果。
 */
export function mergeChunkSegments(
  plans: AsrChunkPlan[],
  results: Record<number, AsrSegment[]>,
): AsrSegment[] {
  const merged: AsrSegment[] = [];

  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i];
    const segments = results[plan.index] ?? [];
    const previousEnd = i > 0 ? plans[i - 1].timelineEndMs : 0;

    for (const raw of segments) {
      const text = raw.text.replace(/\s+/g, ' ').trim();
      if (!text) continue;

      const rawStartMs = plan.timelineStartMs + raw.startMs;
      const rawEndMs = plan.timelineStartMs + raw.endMs;
      let startMs = Math.max(plan.timelineStartMs, rawStartMs);
      let endMs = Math.min(plan.timelineEndMs, rawEndMs);

      if (i > 0 && endMs <= previousEnd) continue;
      if (i > 0 && startMs < previousEnd) {
        startMs = previousEnd;
        if (endMs - startMs < MIN_CLIP_MS) continue;
      }

      // 只对“落进上一块重叠窗口”的段做文本去重；块内正常重复语句必须保留
      const normalized = normalizeAsrText(text);
      const duplicated =
        i > 0 &&
        rawStartMs < previousEnd &&
        merged.some(
          (item) =>
            item.endMs > Math.max(plan.timelineStartMs, rawStartMs) &&
            item.startMs < Math.min(previousEnd, rawEndMs) &&
            normalizeAsrText(item.text) === normalized,
        );
      if (duplicated) continue;

      const last = merged[merged.length - 1];
      if (last && startMs < last.endMs) startMs = last.endMs;
      if (endMs - startMs < MIN_CLIP_MS) continue;

      merged.push({ startMs, endMs, text });
    }
  }

  return merged.sort((a, b) => a.startMs - b.startMs);
}

export interface AsrImportOutcome {
  ok: true;
  project: ProjectFile;
  imported: number;
  skipped: number;
  message: string;
}

export type AsrImportResult = AsrImportOutcome | Extract<EditResult, { ok: false }>;

/** 帧对齐并夹紧到项目时长；保证至少 1 帧 */
function toFrameRange(startMs: number, endMs: number, limitMs: number): { startMs: number; endMs: number } | null {
  if (limitMs < MIN_CLIP_MS) return null;
  let start = Math.max(0, Math.min(snapMsToFrame(startMs), limitMs));
  let end = Math.max(0, Math.min(snapMsToFrame(endMs), limitMs));

  if (end - start < MIN_CLIP_MS) {
    if (start + MIN_CLIP_MS <= limitMs) {
      end = start + MIN_CLIP_MS;
    } else {
      start = Math.max(0, limitMs - MIN_CLIP_MS);
      end = limitMs;
    }
  }
  if (end - start < MIN_CLIP_MS) return null;
  return { startMs: start, endMs: end };
}

function overlapsAny(items: Subtitle[], startMs: number, endMs: number): boolean {
  return items.some((item) => startMs < item.endMs && item.startMs < endMs);
}

/**
 * 识别结果对齐导入 S1（ASR-06）：
 * - 30fps 帧对齐、裁到项目时长、最短 1 帧、不重叠；
 * - replace：整体替换现有字幕（默认）；
 * - append：与现有字幕重叠的段跳过并计数；
 * - 不改变 V/A 时间线；不依赖翻译（M4 复用同一导入结构）。
 */
export function importAsrSegments(
  project: ProjectFile,
  segments: AsrSegment[],
  mode: AsrImportMode,
  language: string,
): AsrImportResult {
  if (segments.length === 0) return { ok: false, error: '识别结果为空，未导入字幕' };

  const limitMs = Math.min(projectDurationMs(project), LIMITS.maxProjectMs);
  if (limitMs < MIN_CLIP_MS) return { ok: false, error: '项目时长为 0，无法导入字幕' };

  const existing = mode === 'append' ? [...project.subtitles].sort((a, b) => a.startMs - b.startMs) : [];
  const accepted: Subtitle[] = [];
  let skipped = 0;
  let previousEnd = 0;

  for (const segment of [...segments].sort((a, b) => a.startMs - b.startMs)) {
    if (segment.text.trim().length === 0) {
      skipped += 1;
      continue;
    }
    const range = toFrameRange(segment.startMs, segment.endMs, limitMs);
    if (!range) {
      skipped += 1;
      continue;
    }

    let { startMs, endMs } = range;
    if (mode === 'replace') {
      // 替换模式下若上一段结束晚于本段起点，顺延起点，保持不重叠
      if (startMs < previousEnd) startMs = previousEnd;
      if (endMs - startMs < MIN_CLIP_MS) {
        skipped += 1;
        continue;
      }
    } else if (overlapsAny(existing, startMs, endMs) || overlapsAny(accepted, startMs, endMs)) {
      skipped += 1;
      continue;
    }

    const subtitle: Subtitle = {
      id: createId('sub'),
      startMs,
      endMs,
      text: segment.text.trim(),
      lang: language,
    };
    accepted.push(subtitle);
    previousEnd = endMs;
  }

  if (accepted.length === 0) {
    return { ok: false, error: '所有识别段都与现有字幕重叠或无效，未导入任何字幕' };
  }

  const subtitles =
    mode === 'replace'
      ? accepted
      : [...project.subtitles, ...accepted].sort((a, b) => a.startMs - b.startMs);

  const message =
    mode === 'replace'
      ? `已用识别结果替换字幕（${accepted.length} 条${skipped > 0 ? `，跳过 ${skipped} 条无效段` : ''}）`
      : `已追加 ${accepted.length} 条字幕${skipped > 0 ? `，${skipped} 条因重叠或无效跳过` : ''}`;

  return { ok: true, project: { ...project, subtitles }, imported: accepted.length, skipped, message };
}

/** 各档位的实时倍率估算（无 GPU，仅用于提示与“超出预估”提示） */
export const ASR_TIER_REALTIME_FACTOR: Record<AsrTier, number> = {
  base: 0.6,
  small: 1,
  medium: 1.8,
};

/** 粗略预计识别耗时（ms）：仅用于进度页提示，不作为硬超时 */
export function estimateAsrTimeMs(durationMs: number, tier: AsrTier): number {
  return Math.max(1000, Math.round(durationMs * ASR_TIER_REALTIME_FACTOR[tier]));
}
