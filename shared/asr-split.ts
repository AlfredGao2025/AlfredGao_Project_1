/**
 * ASR 长段拆条（ASR-06 补充）
 *
 * 识别引擎常把两句话合成一条（例如「9 秒一条含两句」），直接导入会出现长时间大段字幕。
 * 这里只做纯函数切分：
 * - 单条目标上限：5000ms / 20 个字符（中日文按字符计），任一超限就拆；
 * - 切点优先级：句末标点（。！？!?…）→ 逗号/顿号（、，,）→ 按字符硬切；
 * - 时间按各段字符数比例分摊（四舍五入到毫秒），首条对齐原段起点、末条对齐原段终点，
 *   相邻条首尾相接不重叠不留空，每段不足 300ms 时并回相邻条，避免碎片。
 */

/** 单条字幕目标时长上限（ms） */
export const ASR_SPLIT_MAX_MS = 5000;

/** 单条字幕目标字符上限（中日文按字符计） */
export const ASR_SPLIT_MAX_CHARS = 20;

/** 单条字幕最短时长（ms）：不足则合并，避免碎片 */
export const ASR_SPLIT_MIN_MS = 300;

/** 递归深度上限：异常输入（超长且无标点）也不会无限拆分 */
const MAX_SPLIT_DEPTH = 24;

export interface SplitAsrSegment {
  startMs: number;
  endMs: number;
  text: string;
}

const SENTENCE_END = /[。！？!?…]/;
const CLAUSE_END = /[、，,]/;

/** 在 (0, limit] 内选切点：句末标点优先、其次逗号/顿号，都没有就硬切到 limit */
function pickCutIndex(text: string, target: number): number {
  // 必须给后半段留出至少 1 个字符，避免产生空串
  const limit = Math.max(1, Math.min(target, text.length - 1));
  for (const punctuation of [SENTENCE_END, CLAUSE_END]) {
    for (let i = limit - 1; i >= 0; i -= 1) {
      if (punctuation.test(text[i])) return i + 1;
    }
  }
  return limit;
}

/** 合并文本：英文/数字之间补空格，中日文直接拼接 */
function joinText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  return /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right) ? `${left} ${right}` : `${left}${right}`;
}

/** 递归切分：字符数与时长任一超限就拆，时间按字符数比例分摊 */
function splitRange(
  text: string,
  startMs: number,
  endMs: number,
  depth: number,
): SplitAsrSegment[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const duration = Math.max(0, endMs - startMs);

  if (trimmed.length <= ASR_SPLIT_MAX_CHARS && duration <= ASR_SPLIT_MAX_MS) {
    return [{ startMs, endMs, text: trimmed }];
  }
  if (trimmed.length < 2 || depth >= MAX_SPLIT_DEPTH) {
    return [{ startMs, endMs, text: trimmed }];
  }

  // 字符超限：在字符上限内切；只有时长超限：从中间切（尽量落在标点上）
  const target = trimmed.length > ASR_SPLIT_MAX_CHARS ? ASR_SPLIT_MAX_CHARS : Math.ceil(trimmed.length / 2);
  const cut = pickCutIndex(trimmed, target);
  const head = trimmed.slice(0, cut).trim();
  const tail = trimmed.slice(cut).trim();
  if (!head || !tail) return [{ startMs, endMs, text: trimmed }];

  const boundary = Math.min(
    endMs,
    Math.max(startMs, startMs + Math.round((duration * head.length) / (head.length + tail.length))),
  );

  return [
    ...splitRange(head, startMs, boundary, depth + 1),
    ...splitRange(tail, boundary, endMs, depth + 1),
  ];
}

/** 时长不足 300ms 的碎片并回相邻条（文本随之合并，时间保持连续） */
function mergeShortPieces(pieces: SplitAsrSegment[]): SplitAsrSegment[] {
  const merged: SplitAsrSegment[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    const tooShort = piece.endMs - piece.startMs < ASR_SPLIT_MIN_MS;
    if (last && (tooShort || last.endMs - last.startMs < ASR_SPLIT_MIN_MS)) {
      last.endMs = piece.endMs;
      last.text = joinText(last.text, piece.text);
      continue;
    }
    merged.push({ ...piece });
  }
  return merged;
}

/**
 * 把一条过长的 ASR 识别段拆成多条字幕级片段。
 * 空文本原样返回单条；不拆时返回的起止时间与原文完全一致。
 */
export function splitLongAsrSegment(segment: SplitAsrSegment): SplitAsrSegment[] {
  const raw = segment.text ?? '';
  if (!raw.trim()) return [{ ...segment, text: raw }];

  const startMs = Math.min(segment.startMs, segment.endMs);
  const endMs = Math.max(segment.startMs, segment.endMs);
  return mergeShortPieces(splitRange(raw, startMs, endMs, 0));
}
