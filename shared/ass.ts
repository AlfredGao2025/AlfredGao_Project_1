import type { Subtitle, SubtitleStyle } from './types';

/**
 * ASS 字幕生成（SUB-05 / SUB-06）
 *
 * 同一套项目级样式按导出分辨率生成两套 ASS：4K 为 1080p 的 2×
 * （字号、描边、边距按比例），位置比例保持一致；预览仍按固定 1080p 画布渲染。
 */

/** #RRGGBB → ASS 颜色 &HAABBGGRR（不透明） */
export function colorToAss(hex: string, alpha = '00'): string {
  const normalized = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'FFFFFF';
  const r = normalized.slice(0, 2);
  const g = normalized.slice(2, 4);
  const b = normalized.slice(4, 6);
  return `&H${alpha}${b}${g}${r}`.toUpperCase();
}

/** ASS 时间：H:MM:SS.cc（厘秒） */
export function assTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 10));
  const hours = Math.floor(total / 360_000);
  const minutes = Math.floor((total % 360_000) / 6000);
  const seconds = Math.floor((total % 6000) / 100);
  const centiseconds = total % 100;
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${hours}:${pad(minutes)}:${pad(seconds)}.${pad(centiseconds)}`;
}

/** ASS 文本转义：换行用 \N，花括号与反斜杠转义避免被当成覆盖标签 */
export function escapeAssText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/{/g, '\\{')
    .replace(/}/g, '\\}')
    .replace(/\n/g, '\\N');
}

/** 位置 → ASS Alignment（2 底部居中 / 8 顶部居中 / 5 画面正中） */
export function alignmentOf(position: SubtitleStyle['position']): number {
  if (position === 'top') return 8;
  if (position === 'center') return 5;
  return 2;
}

/** 生成 ASS 文件内容；width/height 决定 1× 或 2× 比例，fontName 由主进程字体检测决定 */
export function buildAss(
  subtitles: Subtitle[],
  style: SubtitleStyle,
  width: number,
  height: number,
  fontName = 'Noto Sans SC',
): string {
  const scale = height / 1080;
  const fontSize = Math.round(style.fontSize * scale);
  const outline = Math.max(0, style.outlineWidth * scale);
  const outlineText = Number.isInteger(outline) ? String(outline) : outline.toFixed(1);
  const marginV = Math.round(60 * scale);
  const marginH = Math.round(40 * scale);
  const alignment = alignmentOf(style.position);
  const safeFont = fontName.replace(/[,\r\n]/g, ' ').trim() || 'Noto Sans SC';
  const borderStyle = style.backgroundBar ? 3 : 1;
  const backColour = style.backgroundBar ? '&H80000000' : '&H00000000';

  const header = [
    '[Script Info]',
    '; 轻剪（QingJian）字幕',
    'ScriptType: v4.00+',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${safeFont},${fontSize},${colorToAss(style.color)},${colorToAss(style.color)},${colorToAss(style.outlineColor)},${backColour},0,0,0,0,100,100,0,0,${borderStyle},${outlineText},0,${alignment},${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = [...subtitles]
    .filter((item) => item.text.trim().length > 0 && item.endMs > item.startMs)
    .sort((a, b) => a.startMs - b.startMs)
    .map(
      (item) =>
        `Dialogue: 0,${assTime(item.startMs)},${assTime(item.endMs)},Default,,0,0,0,,${escapeAssText(item.text.trim())}`,
    );

  return `${header.concat(events).join('\n')}\n`;
}
