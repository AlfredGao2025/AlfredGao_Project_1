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

function cleanText(text: string | undefined): string {
  return (text ?? '').replace(/\r\n/g, '\n').trim();
}

/** 单语 SRT：只输出字幕当前文本（译文优先于原文） */
export function toSrt(subtitles: Subtitle[]): string {
  const ordered = [...subtitles]
    .filter((item) => item.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  return ordered
    .map((item, index) => {
      const text = cleanText(item.text);
      return `${index + 1}\n${formatSrtTime(item.startMs)} --> ${formatSrtTime(item.endMs)}\n${text}`;
    })
    .join('\n\n')
    .concat(ordered.length > 0 ? '\n' : '');
}

/** 双语 SRT：每条先原文、后译文（同一序号块内两行）；无译文时只输出原文 */
export function toSrtBilingual(subtitles: Subtitle[]): string {
  const blocks: string[] = [];

  for (const item of [...subtitles].sort((a, b) => a.startMs - b.startMs)) {
    const current = cleanText(item.text);
    const sourceText = item.translated ? cleanText(item.sourceText) : '';
    // 已翻译：text 是译文、sourceText 是原文；未翻译：text 即原文
    const original = sourceText || current;
    const translation = sourceText && sourceText !== current ? current : '';

    const lines = original ? [original] : [];
    if (translation) lines.push(translation);
    if (lines.length === 0) continue;

    blocks.push(
      `${blocks.length + 1}\n${formatSrtTime(item.startMs)} --> ${formatSrtTime(item.endMs)}\n${lines.join('\n')}`,
    );
  }

  return blocks.join('\n\n').concat(blocks.length > 0 ? '\n' : '');
}
