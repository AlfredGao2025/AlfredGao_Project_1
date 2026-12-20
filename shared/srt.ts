import type { Subtitle } from './types';

/**
 * SRT 导出（SUB-04）
 * UTF-8、按开始时间排序、`HH:MM:SS,mmm --> HH:MM:SS,mmm`，不写样式。
 */
export function formatSrtTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(millis, 3)}`;
}

export function toSrt(subtitles: Subtitle[]): string {
  const ordered = [...subtitles]
    .filter((item) => item.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  return ordered
    .map((item, index) => {
      const text = item.text.replace(/\r\n/g, '\n').trim();
      return `${index + 1}\n${formatSrtTime(item.startMs)} --> ${formatSrtTime(item.endMs)}\n${text}`;
    })
    .join('\n\n')
    .concat(ordered.length > 0 ? '\n' : '');
}
