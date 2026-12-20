import { DEFAULT_SUBTITLE_STYLE, LIMITS } from './constants';
import { createId } from './project';
import { snapMsToFrame } from './time';
import { MIN_CLIP_MS, type EditResult } from './timeline';
import type { ProjectFile, Subtitle, SubtitlePosition, SubtitleStyle } from './types';

/**
 * 手动字幕（S1）纯函数（SUB-01 / SUB-02）
 *
 * 约束：
 * - 字幕互不重叠；最短 1 帧；边界按 1/30s 帧对齐。
 * - 新建默认 3 秒；空文本恢复由渲染层负责，纯函数直接拒绝空文本。
 * - 合并/拆分保留原文字段（M4 翻译复用），不做 undo（V1 无撤销）。
 */

export const DEFAULT_SUBTITLE_DURATION_MS = 3000;
/** 时间微调步长 0.1s */
export const SUBTITLE_NUDGE_MS = 100;

function ok(project: ProjectFile, message?: string) {
  return message === undefined ? { ok: true as const, project } : { ok: true as const, project, message };
}

function fail(error: string) {
  return { ok: false as const, error };
}

function snap(ms: number): number {
  return Math.max(0, snapMsToFrame(ms));
}

/** 按开始时间排序的字幕（不影响项目存储顺序） */
export function sortedSubtitles(project: ProjectFile): Subtitle[] {
  return [...project.subtitles].sort((a, b) => a.startMs - b.startMs);
}

/** 播放头所在字幕（不重叠，至多一条） */
export function subtitleAt(project: ProjectFile, timeMs: number): Subtitle | null {
  return project.subtitles.find((item) => timeMs >= item.startMs && timeMs < item.endMs) ?? null;
}

/** 候选区间是否与其他字幕重叠 */
function hasOverlap(project: ProjectFile, startMs: number, endMs: number, ignoreId?: string): boolean {
  return project.subtitles.some((item) => {
    if (item.id === ignoreId) return false;
    return startMs < item.endMs && item.startMs < endMs;
  });
}

/** 字幕末时间 */
export function subtitleTrackEndMs(project: ProjectFile): number {
  return project.subtitles.reduce((end, item) => Math.max(end, item.endMs), 0);
}

/** 新建 3 秒字幕：播放头被占用时顺延到空档，再不行追加到字幕轨尾 */
export function createSubtitle(project: ProjectFile, atMs: number, text = '新字幕'): EditResult {
  const duration = DEFAULT_SUBTITLE_DURATION_MS;
  let startMs = snap(atMs);

  if (hasOverlap(project, startMs, startMs + duration)) {
    const overlapping = project.subtitles
      .filter((item) => startMs < item.endMs && item.startMs < startMs + duration)
      .sort((a, b) => a.endMs - b.endMs);
    startMs = snap(overlapping[overlapping.length - 1].endMs);
  }
  if (hasOverlap(project, startMs, startMs + duration)) {
    startMs = snap(subtitleTrackEndMs(project));
  }
  if (startMs + duration > LIMITS.maxProjectMs) {
    return fail('项目总时长不能超过 180 分钟，无法新建字幕');
  }

  const subtitle: Subtitle = {
    id: createId('sub'),
    startMs,
    endMs: startMs + duration,
    text,
    lang: 'zh',
  };
  return ok(
    { ...project, subtitles: [...project.subtitles, subtitle] },
    `已在 ${formatTime(startMs)} 新建 3 秒字幕`,
  );
}

function formatTime(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** 更新时间（开始 + 时长），自动校验最短 1 帧、不重叠与上限 */
export function setSubtitleTiming(
  project: ProjectFile,
  id: string,
  patch: { startMs?: number; durationMs?: number },
): EditResult {
  const current = project.subtitles.find((item) => item.id === id);
  if (!current) return fail('未找到要修改的字幕');

  const startMs = snap(patch.startMs ?? current.startMs);
  const durationMs = snap(patch.durationMs ?? current.endMs - current.startMs);
  if (durationMs < MIN_CLIP_MS) return fail('字幕时长不能短于 1 帧');
  const endMs = startMs + durationMs;
  if (endMs > LIMITS.maxProjectMs) return fail('项目总时长不能超过 180 分钟');
  if (hasOverlap(project, startMs, endMs, id)) return fail('字幕不能与其他字幕重叠，已回退');

  return ok({
    ...project,
    subtitles: project.subtitles.map((item) => (item.id === id ? { ...item, startMs, endMs } : item)),
  });
}

/** 时间微调：前移/后移 0.1s（整体平移）与缩短/延长 0.1s（只改结束时间） */
export function nudgeSubtitle(
  project: ProjectFile,
  id: string,
  action: 'left' | 'right' | 'shorter' | 'longer',
  stepMs = SUBTITLE_NUDGE_MS,
): EditResult {
  const current = project.subtitles.find((item) => item.id === id);
  if (!current) return fail('未找到要调整的字幕');
  const durationMs = current.endMs - current.startMs;

  if (action === 'left') return setSubtitleTiming(project, id, { startMs: current.startMs - stepMs });
  if (action === 'right') return setSubtitleTiming(project, id, { startMs: current.startMs + stepMs });
  if (action === 'shorter') return setSubtitleTiming(project, id, { durationMs: durationMs - stepMs });
  return setSubtitleTiming(project, id, { durationMs: durationMs + stepMs });
}

/** 文本编辑：空白内容拒绝（渲染层失焦时恢复上一个有效值）；译文编辑保留原文与源语言 */
export function updateSubtitleText(project: ProjectFile, id: string, text: string): EditResult {
  if (!project.subtitles.some((item) => item.id === id)) return fail('未找到要修改的字幕');
  if (text.trim().length === 0) return fail('字幕内容不能为空');
  return ok({
    ...project,
    subtitles: project.subtitles.map((item) => {
      if (item.id !== id) return item;
      if (!item.sourceText) return { ...item, text };
      // 有原文时编辑的是译文：与原文相同视为未翻译，否则视为已人工校对
      const translated = text.trim() !== item.sourceText.trim();
      return {
        ...item,
        text,
        translated,
        translationFailed: false,
        sourceLang: item.sourceLang ?? (item.lang === 'zh' ? undefined : item.lang),
      };
    }),
  });
}

export function deleteSubtitle(project: ProjectFile, id: string): EditResult {
  if (!project.subtitles.some((item) => item.id === id)) return fail('未找到要删除的字幕');
  return ok(
    { ...project, subtitles: project.subtitles.filter((item) => item.id !== id) },
    '字幕已删除',
  );
}

/** 文本拼接：英文单词间补空格，中文直接拼接 */
export function joinSubtitleText(left: string, right: string): string {
  const a = left.trimEnd();
  const b = right.trimStart();
  if (!a) return b;
  if (!b) return a;
  const needsSpace = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b);
  return needsSpace ? `${a} ${b}` : `${a}${b}`;
}

/** 合并下一条：时间取并集，文本按中英文规则拼接；已翻译字幕同时拼接原文 */
export function mergeSubtitleWithNext(project: ProjectFile, id: string): EditResult {
  const ordered = sortedSubtitles(project);
  const index = ordered.findIndex((item) => item.id === id);
  if (index < 0) return fail('未找到要合并的字幕');
  const current = ordered[index];
  const next = ordered[index + 1];
  if (!next) return fail('当前字幕已是最后一条，无法合并下一条');

  const translated = Boolean(current.translated && next.translated);
  const mixedTranslation = Boolean(current.translated) !== Boolean(next.translated);
  const merged: Subtitle = {
    ...current,
    endMs: Math.max(current.endMs, next.endMs),
    text: joinSubtitleText(current.text, next.text),
    translated,
    translationFailed: Boolean(current.translationFailed || next.translationFailed || mixedTranslation),
  };
  if (current.sourceText || next.sourceText) {
    merged.sourceText = joinSubtitleText(
      current.sourceText ?? current.text,
      next.sourceText ?? next.text,
    );
    merged.sourceLang = current.sourceLang ?? next.sourceLang;
  }

  return ok(
    {
      ...project,
      subtitles: project.subtitles
        .filter((item) => item.id !== current.id && item.id !== next.id)
        .concat(merged),
    },
    '已合并下一条字幕',
  );
}

/** 按字符中点或空格拆分文本 */
function splitText(text: string): [string, string] {
  const trimmed = text.trim();
  if (trimmed.length < 2) return [trimmed, ''];
  const middle = Math.floor(trimmed.length / 2);
  let splitIndex = middle;
  const space = trimmed.lastIndexOf(' ', middle);
  if (space > 0 && space >= middle - 8) splitIndex = space;
  const left = trimmed.slice(0, splitIndex).trim();
  const right = trimmed.slice(splitIndex).trim();
  return [left, right];
}

/** 拆分：播放头在字幕内部时按播放头，否则按中点；两段均 ≥1 帧且不重叠 */
export function splitSubtitle(project: ProjectFile, id: string, playheadMs: number): EditResult {
  const current = project.subtitles.find((item) => item.id === id);
  if (!current) return fail('未找到要拆分的字幕');
  const durationMs = current.endMs - current.startMs;

  const inside = playheadMs > current.startMs && playheadMs < current.endMs;
  let cutMs = snap(inside ? playheadMs : current.startMs + durationMs / 2);
  cutMs = Math.min(Math.max(cutMs, current.startMs + MIN_CLIP_MS), current.endMs - MIN_CLIP_MS);
  if (cutMs - current.startMs < MIN_CLIP_MS || current.endMs - cutMs < MIN_CLIP_MS) {
    return fail('字幕太短，无法拆分（两段均需 ≥1 帧）');
  }

  const [leftText, rightText] = splitText(current.text);
  if (!leftText || !rightText) return fail('字幕文本太短，无法拆分');

  // 已翻译字幕：译文与原文分别拆分，避免校对后丢失 sourceText
  const sourceParts = current.sourceText ? splitText(current.sourceText) : null;
  const left: Subtitle = { ...current, endMs: cutMs, text: leftText };
  const right: Subtitle = {
    ...current,
    id: createId('sub'),
    startMs: cutMs,
    text: rightText,
  };
  if (sourceParts) {
    left.sourceText = sourceParts[0] || current.sourceText;
    right.sourceText = sourceParts[1] || current.sourceText;
  }

  return ok(
    {
      ...project,
      subtitles: project.subtitles
        .filter((item) => item.id !== current.id)
        .concat(left, right),
    },
    '已拆分为两条字幕',
  );
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const POSITIONS: SubtitlePosition[] = ['bottom', 'top', 'center'];

/** 项目级字幕样式：范围夹紧 + 颜色校验；无效值保持原值 */
export function updateSubtitleStyle(project: ProjectFile, patch: Partial<SubtitleStyle>): EditResult {
  const current = project.subtitleStyle;
  const fontSize = Math.round(
    Math.min(
      Math.max(patch.fontSize ?? current.fontSize, LIMITS.subtitleFontSizeMin),
      LIMITS.subtitleFontSizeMax,
    ),
  );
  const outlineWidth = Math.min(
    Math.max(patch.outlineWidth ?? current.outlineWidth, 0),
    LIMITS.subtitleOutlineMax,
  );
  const style: SubtitleStyle = {
    fontSize,
    color: patch.color && COLOR_PATTERN.test(patch.color) ? patch.color.toUpperCase() : current.color,
    outlineColor:
      patch.outlineColor && COLOR_PATTERN.test(patch.outlineColor)
        ? patch.outlineColor.toUpperCase()
        : current.outlineColor,
    outlineWidth,
    position: patch.position && POSITIONS.includes(patch.position) ? patch.position : current.position,
    backgroundBar: patch.backgroundBar ?? current.backgroundBar,
  };
  return ok({ ...project, subtitleStyle: style }, '字幕样式已更新（项目级）');
}

/** 恢复默认字幕样式 */
export function resetSubtitleStyle(project: ProjectFile): EditResult {
  return ok({ ...project, subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE } }, '已恢复默认字幕样式');
}
