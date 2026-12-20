import { AUDIO, LIMITS } from './constants';
import { clipDurationMs, createId, projectDurationMs, videoTrackDurationMs } from './project';
import { frameToMs, msToTimecode, snapMsToFrame } from './time';
import type { AudioClip, MediaAsset, ProjectFile, VideoClip } from './types';

/**
 * 时间线编辑纯函数（TL-02 / AUD-01）
 *
 * 约束（02 §1、03 §3.5）：
 * - V1 顺序紧凑、无空隙：数组顺序即时间线顺序，片段时长变化自动带动后续片段。
 * - A1 自由起点、不重叠、不循环；起点前静音。
 * - 最短 1 帧；所有边界按 1/30s 帧对齐；项目总时长 ≤180 分钟。
 * - 所有函数是纯函数：入参项目不变，返回新项目或中文错误信息。
 */

/** 最短片段时长：1 帧（33ms） */
export const MIN_CLIP_MS = frameToMs(1);

export interface EditOk {
  ok: true;
  project: ProjectFile;
  /** 操作成功后的提示（Toast 用） */
  message?: string;
  /** 音频落点（A1 入轨用） */
  placedStartMs?: number;
}

export interface EditError {
  ok: false;
  error: string;
}

export type EditResult = EditOk | EditError;

export type ClipKind = 'video' | 'audio';

export interface Selection {
  kind: ClipKind;
  id: string;
}

export interface ClipSpan<T> {
  clip: T;
  index: number;
  startMs: number;
  endMs: number;
}

function ok(project: ProjectFile, message?: string): EditOk {
  return message === undefined ? { ok: true, project } : { ok: true, project, message };
}

function fail(error: string): EditError {
  return { ok: false, error };
}

/** 帧对齐并夹紧为非负整数毫秒 */
function snap(ms: number): number {
  return Math.max(0, snapMsToFrame(ms));
}

/** 统一裁决：任何编辑都不得让项目超过 180 分钟 */
function commit(project: ProjectFile, limitMessage = '项目总时长不能超过 180 分钟，已阻止本次操作'): EditResult {
  if (projectDurationMs(project) > LIMITS.maxProjectMs) return fail(limitMessage);
  return ok(project);
}

/** V1 每个片段的起止时间（紧凑排列，累加时长） */
export function videoClipSpans(project: ProjectFile): ClipSpan<VideoClip>[] {
  let cursor = 0;
  return project.videoClips.map((clip, index) => {
    const startMs = cursor;
    const endMs = startMs + clipDurationMs(clip);
    cursor = endMs;
    return { clip, index, startMs, endMs };
  });
}

/** 播放头所在的 V1 片段（左闭右开） */
export function findVideoClipAt(project: ProjectFile, timeMs: number): ClipSpan<VideoClip> | null {
  return videoClipSpans(project).find((span) => timeMs >= span.startMs && timeMs < span.endMs) ?? null;
}

/** A1 每个片段的起止时间（按起点换算，不保证有序） */
export function audioClipSpans(project: ProjectFile): ClipSpan<AudioClip>[] {
  return project.audioClips.map((clip, index) => ({
    clip,
    index,
    startMs: clip.startMs,
    endMs: clip.startMs + clipDurationMs(clip),
  }));
}

/** 播放头所在的 A1 片段（不重叠，至多一个） */
export function findAudioClipAt(project: ProjectFile, timeMs: number): ClipSpan<AudioClip> | null {
  return audioClipSpans(project).find((span) => timeMs >= span.startMs && timeMs < span.endMs) ?? null;
}

/** A1 轨尾时间（追加落点） */
export function audioTrackEndMs(project: ProjectFile): number {
  return project.audioClips.reduce(
    (end, clip) => Math.max(end, clip.startMs + clipDurationMs(clip)),
    0,
  );
}

/** 候选音频区间是否与其他音频片段重叠（忽略 ignoreId） */
function hasAudioOverlap(
  project: ProjectFile,
  startMs: number,
  endMs: number,
  ignoreId?: string,
): boolean {
  return project.audioClips.some((clip) => {
    if (clip.id === ignoreId) return false;
    const clipStart = clip.startMs;
    const clipEnd = clip.startMs + clipDurationMs(clip);
    return startMs < clipEnd && clipStart < endMs;
  });
}

/** 取素材可用源时长（未探测到时长时沿用片段自身出点） */
function assetDurationMs(project: ProjectFile, assetId: string, fallbackMs: number): number {
  const asset = project.media.find((item) => item.id === assetId);
  return asset && asset.durationMs > 0 ? asset.durationMs : fallbackMs;
}

/** 音量夹紧到 0–200% */
export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(Math.max(volume, 0), AUDIO.maxVolume);
}

/** 单侧淡化夹紧：0–5s 且 ≤ 片段时长一半 */
export function clampFadeMs(fadeMs: number, durationMs: number): number {
  if (!Number.isFinite(fadeMs) || fadeMs <= 0) return 0;
  const halfDuration = Math.max(0, Math.floor(durationMs / 2));
  return Math.min(snapMsToFrame(fadeMs), AUDIO.maxFadeMs, halfDuration);
}

/** 片段音量/淡化修正（入轨、分割、裁剪后统一调用，保证不越界） */
function normalizeClipAudio<T extends VideoClip | AudioClip>(clip: T): T {
  const duration = clipDurationMs(clip);
  return {
    ...clip,
    volume: clampVolume(clip.volume),
    fadeInMs: clampFadeMs(clip.fadeInMs, duration),
    fadeOutMs: clampFadeMs(clip.fadeOutMs, duration),
  };
}

/**
 * V1 入轨：始终紧凑追加到轨尾（绝不产生空隙）。
 * 单文件/项目上限在导入与入轨两处都校验。
 */
export function appendVideoClip(
  project: ProjectFile,
  asset: MediaAsset,
  range?: { sourceInMs?: number; sourceOutMs?: number },
): EditResult {
  if (asset.kind !== 'video') return fail('音频素材只能添加到 A1 音频轨');

  const sourceInMs = snap(range?.sourceInMs ?? 0);
  const sourceOutMs = snap(range?.sourceOutMs ?? asset.durationMs);
  if (sourceOutMs - sourceInMs < MIN_CLIP_MS) return fail('片段时长不足 1 帧，无法加入 V1');

  const clip: VideoClip = {
    id: createId('vclip'),
    assetId: asset.id,
    sourceInMs,
    sourceOutMs,
    volume: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
  };

  const next: ProjectFile = {
    ...project,
    videoClips: [...project.videoClips, clip],
  };
  if (projectDurationMs(next) > LIMITS.maxProjectMs) {
    return fail('项目总时长不能超过 180 分钟，已阻止添加');
  }
  return ok(next, '已紧凑追加到 V1 末尾');
}

/**
 * A1 入轨：优先放在播放头；若该位置被占用则追加到轨尾。
 * A1 不循环、不重叠，起点前静音。
 */
export function addAudioClip(project: ProjectFile, asset: MediaAsset, preferredStartMs: number): EditResult {
  if (asset.kind !== 'audio') return fail('视频素材只能添加到 V1 视频轨');

  const duration = snap(asset.durationMs);
  if (duration < MIN_CLIP_MS) return fail('片段时长不足 1 帧，无法加入 A1');

  let startMs = snap(preferredStartMs);
  if (hasAudioOverlap(project, startMs, startMs + duration)) {
    startMs = audioTrackEndMs(project);
  }
  if (hasAudioOverlap(project, startMs, startMs + duration)) {
    return fail('A1 该位置已有音频，且轨尾追加仍会重叠');
  }
  if (startMs + duration > LIMITS.maxProjectMs) {
    return fail('项目总时长不能超过 180 分钟，已阻止添加');
  }

  const clip: AudioClip = {
    id: createId('aclip'),
    assetId: asset.id,
    startMs,
    sourceInMs: 0,
    sourceOutMs: duration,
    volume: 1,
    fadeInMs: 0,
    fadeOutMs: 0,
  };
  const next: ProjectFile = { ...project, audioClips: [...project.audioClips, clip] };
  const result = commit(next, '项目总时长不能超过 180 分钟，已阻止添加');
  if (result.ok) result.placedStartMs = startMs;
  return result;
}

/**
 * V1 波纹裁剪：deltaMs 为向内收缩量（正数收缩、负数扩张）。
 * 片段时长变化后，后续片段自动前移/后移，始终保持无空隙。
 */
export function trimVideoClip(
  project: ProjectFile,
  clipId: string,
  edge: 'start' | 'end',
  deltaMs: number,
): EditResult {
  const span = videoClipSpans(project).find((item) => item.clip.id === clipId);
  if (!span) return fail('未找到要裁剪的视频片段');

  const { clip } = span;
  const duration = clipDurationMs(clip);
  if (!Number.isFinite(deltaMs) || deltaMs === 0) return ok(project);

  let sourceInMs = clip.sourceInMs;
  let sourceOutMs = clip.sourceOutMs;

  if (edge === 'start') {
    // 左裁剪：正数表示裁掉开头，源入点后移；负数可向素材起点扩张
    sourceInMs = snap(
      Math.min(Math.max(clip.sourceInMs + deltaMs, 0), clip.sourceOutMs - MIN_CLIP_MS),
    );
  } else {
    const maxOut = assetDurationMs(project, clip.assetId, clip.sourceOutMs);
    sourceOutMs = snap(Math.min(Math.max(clip.sourceOutMs - deltaMs, clip.sourceInMs + MIN_CLIP_MS), maxOut));
  }

  if (sourceInMs === clip.sourceInMs && sourceOutMs === clip.sourceOutMs) {
    return ok(project, '已到素材或最短时长的边界');
  }

  const nextClip = normalizeClipAudio({ ...clip, sourceInMs, sourceOutMs });
  const next: ProjectFile = {
    ...project,
    videoClips: project.videoClips.map((item) => (item.id === clipId ? nextClip : item)),
  };
  if (clipDurationMs(nextClip) === duration) return ok(project);

  return commit(next);
}

/** A1 裁剪：保持自由起点；左裁剪时起点跟随源入点移动，右裁剪只改出点 */
export function trimAudioClip(
  project: ProjectFile,
  clipId: string,
  edge: 'start' | 'end',
  deltaMs: number,
): EditResult {
  const span = audioClipSpans(project).find((item) => item.clip.id === clipId);
  if (!span) return fail('未找到要裁剪的音频片段');

  const { clip } = span;
  let nextClip: AudioClip = { ...clip };

  if (edge === 'start') {
    // 左边最多回到素材起点（0），同时不能把起点推到 0 之前
    const minIn = Math.max(0, clip.sourceInMs - clip.startMs);
    const nextIn = snap(
      Math.min(Math.max(clip.sourceInMs + deltaMs, minIn), clip.sourceOutMs - MIN_CLIP_MS),
    );
    const shift = nextIn - clip.sourceInMs;
    nextClip = { ...clip, sourceInMs: nextIn, startMs: Math.max(0, clip.startMs + shift) };
  } else {
    const maxOut = assetDurationMs(project, clip.assetId, clip.sourceOutMs);
    const nextOut = snap(
      Math.min(Math.max(clip.sourceOutMs - deltaMs, clip.sourceInMs + MIN_CLIP_MS), maxOut),
    );
    nextClip = { ...clip, sourceOutMs: nextOut };
  }

  if (
    nextClip.sourceInMs === clip.sourceInMs &&
    nextClip.sourceOutMs === clip.sourceOutMs &&
    nextClip.startMs === clip.startMs
  ) {
    return ok(project, '已到素材或最短时长的边界');
  }

  nextClip = normalizeClipAudio(nextClip);
  const nextEnd = nextClip.startMs + clipDurationMs(nextClip);
  if (hasAudioOverlap(project, nextClip.startMs, nextEnd, clipId)) {
    return fail('裁剪后与其他音频片段重叠，已阻止');
  }

  const next: ProjectFile = {
    ...project,
    audioClips: project.audioClips.map((item) => (item.id === clipId ? nextClip : item)),
  };
  return commit(next);
}

/** 在播放头处分割；传入选中片段时只切该片段 */
export function splitClipsAt(project: ProjectFile, timeMs: number, selection?: Selection | null): EditResult {
  const at = snap(timeMs);
  const cutVideo = selection ? selection.kind === 'video' : true;
  const cutAudio = selection ? selection.kind === 'audio' : true;
  let count = 0;

  const videoClips: VideoClip[] = [];
  for (const span of videoClipSpans(project)) {
    const { clip, startMs, endMs } = span;
    const target = cutVideo && (!selection || selection.id === clip.id);
    const leftDuration = at - startMs;
    const rightDuration = endMs - at;
    if (target && leftDuration >= MIN_CLIP_MS && rightDuration >= MIN_CLIP_MS) {
      const cutSource = snap(clip.sourceInMs + leftDuration);
      const left = normalizeClipAudio({ ...clip, sourceOutMs: cutSource });
      const right = normalizeClipAudio({
        ...clip,
        id: createId('vclip'),
        sourceInMs: cutSource,
        fadeInMs: 0,
      });
      if (clipDurationMs(left) >= MIN_CLIP_MS && clipDurationMs(right) >= MIN_CLIP_MS) {
        videoClips.push(left, right);
        count += 1;
        continue;
      }
    }
    videoClips.push(clip);
  }

  const audioClips: AudioClip[] = [];
  for (const span of audioClipSpans(project)) {
    const { clip, startMs, endMs } = span;
    const target = cutAudio && (!selection || selection.id === clip.id);
    const leftDuration = at - startMs;
    const rightDuration = endMs - at;
    if (target && leftDuration >= MIN_CLIP_MS && rightDuration >= MIN_CLIP_MS) {
      const cutSource = snap(clip.sourceInMs + leftDuration);
      const left = normalizeClipAudio({ ...clip, sourceOutMs: cutSource });
      const right = normalizeClipAudio({
        ...clip,
        id: createId('aclip'),
        startMs: at,
        sourceInMs: cutSource,
        fadeInMs: 0,
      });
      if (clipDurationMs(left) >= MIN_CLIP_MS && clipDurationMs(right) >= MIN_CLIP_MS) {
        audioClips.push(left, right);
        count += 1;
        continue;
      }
    }
    audioClips.push(clip);
  }

  if (count === 0) {
    return fail(`播放头需位于片段内部且距两端至少 1 帧（当前 ${msToTimecode(at)}）`);
  }

  const next: ProjectFile = { ...project, videoClips, audioClips };
  return ok(next, `已在 ${msToTimecode(at)} 分割 ${count} 个片段`);
}

/**
 * 波纹删除：删除片段后，同轨后续片段整体前移该片段时长。
 * V1 数组顺序本身无空隙，A1 需要显式前移。
 */
export function rippleDeleteClip(project: ProjectFile, selection: Selection): EditResult {
  if (selection.kind === 'video') {
    const span = videoClipSpans(project).find((item) => item.clip.id === selection.id);
    if (!span) return fail('未找到要删除的视频片段');
    const next: ProjectFile = {
      ...project,
      videoClips: project.videoClips.filter((clip) => clip.id !== selection.id),
    };
    return ok(next, '已删除视频片段，V1 后续片段已前移（无空隙）');
  }

  const span = audioClipSpans(project).find((item) => item.clip.id === selection.id);
  if (!span) return fail('未找到要删除的音频片段');
  const removedDuration = clipDurationMs(span.clip);

  const rest = project.audioClips
    .filter((clip) => clip.id !== selection.id)
    .map((clip) => (clip.startMs >= span.endMs ? { ...clip, startMs: Math.max(0, clip.startMs - removedDuration) } : clip))
    .sort((a, b) => a.startMs - b.startMs);

  // 前移后再做一次重叠修正，确保 A1 始终不重叠
  const audioClips: AudioClip[] = [];
  let cursor = 0;
  for (const clip of rest) {
    const startMs = Math.max(clip.startMs, cursor);
    audioClips.push({ ...clip, startMs });
    cursor = startMs + clipDurationMs(clip);
  }

  const next: ProjectFile = { ...project, audioClips };
  return ok(next, '已删除音频片段，A1 后续片段已前移');
}

/** 视频片段前移/后移：与相邻片段交换顺序并紧凑重排（V1 无空隙） */
export function moveVideoClip(project: ProjectFile, clipId: string, direction: -1 | 1): EditResult {
  const index = project.videoClips.findIndex((clip) => clip.id === clipId);
  if (index < 0) return fail('未找到要移动的视频片段');
  const target = index + direction;
  if (target < 0 || target >= project.videoClips.length) {
    return fail(direction < 0 ? '已是 V1 第一个片段' : '已是 V1 最后一个片段');
  }
  const clips = [...project.videoClips];
  [clips[index], clips[target]] = [clips[target], clips[index]];
  return ok({ ...project, videoClips: clips }, '已重排 V1，片段保持紧凑无空隙');
}

/** 拖拽重排：把视频片段移动到指定数组下标（V1 依旧紧凑无空隙） */
export function moveVideoClipToIndex(project: ProjectFile, clipId: string, targetIndex: number): EditResult {
  const from = project.videoClips.findIndex((clip) => clip.id === clipId);
  if (from < 0) return fail('未找到要移动的视频片段');
  const target = Math.min(Math.max(targetIndex, 0), project.videoClips.length - 1);
  if (from === target) return ok(project);
  const clips = [...project.videoClips];
  const [moved] = clips.splice(from, 1);
  clips.splice(target, 0, moved);
  return ok({ ...project, videoClips: clips }, '已重排 V1，片段保持紧凑无空隙');
}

/** 音频片段自由移动：不跨轨、不重叠、不超过 180 分钟 */
export function moveAudioClip(project: ProjectFile, clipId: string, deltaMs: number): EditResult {
  const span = audioClipSpans(project).find((item) => item.clip.id === clipId);
  if (!span) return fail('未找到要移动的音频片段');
  const duration = clipDurationMs(span.clip);
  const startMs = Math.max(0, snap(span.clip.startMs + deltaMs));
  if (startMs === span.clip.startMs) return ok(project);
  if (hasAudioOverlap(project, startMs, startMs + duration, clipId)) {
    return fail('该位置与其他音频片段重叠，已回退');
  }
  if (startMs + duration > LIMITS.maxProjectMs) {
    return fail('项目总时长不能超过 180 分钟，已阻止移动');
  }
  const next: ProjectFile = {
    ...project,
    audioClips: project.audioClips.map((clip) => (clip.id === clipId ? { ...clip, startMs } : clip)),
  };
  return commit(next);
}

/** 更新片段音量与淡入淡出（AUD-01：音量 0–200%，淡化 0–5s 且 ≤ 时长一半） */
export function updateClipAudio(
  project: ProjectFile,
  selection: Selection,
  patch: { volume?: number; fadeInMs?: number; fadeOutMs?: number },
): EditResult {
  const apply = <T extends VideoClip | AudioClip>(clip: T): T => {
    const merged: T = {
      ...clip,
      volume: patch.volume === undefined ? clip.volume : clampVolume(patch.volume),
      fadeInMs: patch.fadeInMs === undefined ? clip.fadeInMs : patch.fadeInMs,
      fadeOutMs: patch.fadeOutMs === undefined ? clip.fadeOutMs : patch.fadeOutMs,
    };
    return normalizeClipAudio(merged);
  };

  if (selection.kind === 'video') {
    if (!project.videoClips.some((clip) => clip.id === selection.id)) return fail('未找到选中的视频片段');
    return ok({
      ...project,
      videoClips: project.videoClips.map((clip) => (clip.id === selection.id ? apply(clip) : clip)),
    });
  }
  if (!project.audioClips.some((clip) => clip.id === selection.id)) return fail('未找到选中的音频片段');
  return ok({
    ...project,
    audioClips: project.audioClips.map((clip) => (clip.id === selection.id ? apply(clip) : clip)),
  });
}

/**
 * 移除素材：同时删除引用该素材的片段（素材缺失时“移除”用）。
 * 保持 V1 紧凑与 A1 不重叠。
 */
export function removeAsset(project: ProjectFile, assetId: string): EditResult {
  const videoClips = project.videoClips.filter((clip) => clip.assetId !== assetId);

  const rest = project.audioClips
    .filter((clip) => clip.assetId !== assetId)
    .sort((a, b) => a.startMs - b.startMs);
  const audioClips: AudioClip[] = [];
  let cursor = 0;
  for (const clip of rest) {
    const startMs = Math.max(clip.startMs, cursor);
    audioClips.push({ ...clip, startMs });
    cursor = startMs + clipDurationMs(clip);
  }

  return ok(
    {
      ...project,
      media: project.media.filter((asset) => asset.id !== assetId),
      videoClips,
      audioClips,
    },
    '已移除素材及引用它的片段',
  );
}

/** 追加素材到对应轨道（素材卡片“＋ / 双击”入口） */
export function appendAssetToTimeline(
  project: ProjectFile,
  asset: MediaAsset,
  playheadMs: number,
): EditResult {
  if (asset.kind === 'video') return appendVideoClip(project, asset);
  return addAudioClip(project, asset, playheadMs);
}

/** 项目是否还有素材引用（删除项目素材前的提示用） */
export function countAssetUsage(project: ProjectFile, assetId: string): number {
  return (
    project.videoClips.filter((clip) => clip.assetId === assetId).length +
    project.audioClips.filter((clip) => clip.assetId === assetId).length
  );
}

/** V1 轨总时长（供 UI 与导出复用） */
export { videoTrackDurationMs };
