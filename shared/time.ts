import { CANVAS } from './constants';

/**
 * 时间工具（M0 骨架）
 *
 * 时间基准：整数毫秒；片段边界按 1/30s 帧对齐。
 * 说明：1/30s = 33.333…ms，无法用整数毫秒精确表示，
 * 因此对齐后单次误差 ≤0.5ms，SRT/预览/导出均使用同一函数，不累积漂移。
 */

/** 单帧毫秒数（1000/30） */
export const MS_PER_FRAME = 1000 / CANVAS.fps;

/** 把毫秒换算为帧序号（四舍五入到最近一帧） */
export function msToFrame(ms: number): number {
  return Math.max(0, Math.round(ms / MS_PER_FRAME));
}

/** 把毫秒对齐到最近的帧边界（返回整数毫秒） */
export function snapMsToFrame(ms: number): number {
  return Math.round(msToFrame(ms) * MS_PER_FRAME);
}

/** 把帧序号换算为毫秒（整数毫秒） */
export function frameToMs(frame: number): number {
  return Math.round(frame * MS_PER_FRAME);
}

/** 夹紧到 [min, max] 区间 */
export function clampMs(ms: number, min: number, max: number): number {
  if (Number.isNaN(ms)) return min;
  return Math.min(Math.max(ms, min), max);
}

const pad2 = (n: number): string => String(Math.floor(n)).padStart(2, '0');

/** 毫秒 → `HH:MM:SS:FF` 帧时间码（播放头/检查器展示用） */
export function msToTimecode(ms: number): string {
  const totalFrames = msToFrame(ms);
  const frames = totalFrames % CANVAS.fps;
  const totalSeconds = Math.floor(totalFrames / CANVAS.fps);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}:${pad2(frames)}`;
}

/** 毫秒 → 可读时长（`mm:ss` / `h:mm:ss`，用于列表与摘要） */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}
