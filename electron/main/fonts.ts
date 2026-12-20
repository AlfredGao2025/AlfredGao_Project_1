import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SubtitleFontStatus } from '../../shared/ipc';

/**
 * 字幕字体检测（SUB-05/06）
 *
 * ASS 固定优先使用 Noto Sans SC；系统缺失时：
 * - Linux：用 fontconfig 找支持 zh-cn 的字体作为回退；
 * - Windows：检查 Noto 字体文件，回退微软雅黑/黑体/宋体；
 * - macOS：检查 Noto 字体文件，回退苹方/冬青黑体。
 * 检测结果写入 ASS 的 Fontname，并在设置页/导出预检中提示。
 */

export const SUBTITLE_FONT = 'Noto Sans SC';
let cached: SubtitleFontStatus | null = null;

function run(command: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5000 }, (error, stdout) => {
      resolve(error ? undefined : String(stdout));
    });
  });
}

/** 解析 `fc-match -f '%{family}|%{lang}'`；lang 本身也含 `|`，只按第一个分隔 */
export function parseFcMatch(stdout: string | undefined): { family?: string; lang?: string } {
  if (!stdout) return {};
  const trimmed = stdout.trim();
  const index = trimmed.indexOf('|');
  const family = index >= 0 ? trimmed.slice(0, index) : trimmed;
  const lang = index >= 0 ? trimmed.slice(index + 1) : '';
  const firstFamily = family.split(',')[0]?.trim();
  return { family: firstFamily || undefined, lang };
}

function listFontFiles(dir: string): string[] {
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}

function hasFontFile(files: string[], pattern: RegExp): boolean {
  return files.some((name) => pattern.test(name));
}

function status(
  resolved: string,
  available: boolean,
  fallback: boolean,
  cjkSupported: boolean,
  message: string,
): SubtitleFontStatus {
  return { requested: SUBTITLE_FONT, resolved, available, fallback, cjkSupported, message };
}

async function detectLinux(): Promise<SubtitleFontStatus> {
  const exact = parseFcMatch(await run('fc-match', ['-f', '%{family}|%{lang}\n', SUBTITLE_FONT]));
  if (exact.family && /noto sans sc/i.test(exact.family)) {
    return status(exact.family, true, false, true, `${SUBTITLE_FONT} 可用`);
  }

  const fallback = parseFcMatch(await run('fc-match', ['-f', '%{family}|%{lang}\n', 'sans-serif:lang=zh-cn']));
  if (fallback.family) {
    const cjk = /zh/i.test(fallback.lang ?? '');
    return cjk
      ? status(
          fallback.family,
          false,
          true,
          true,
          `未检测到 ${SUBTITLE_FONT}，已回退到「${fallback.family}」（fontconfig 中文匹配）`,
        )
      : status(
          fallback.family,
          false,
          true,
          false,
          `未检测到 ${SUBTITLE_FONT} 或中文字体（回退字体：${fallback.family}），烧录中文字幕可能缺字`,
        );
  }

  return status(SUBTITLE_FONT, false, false, false, `未检测到 ${SUBTITLE_FONT}，且 fontconfig 不可用，烧录中文字幕可能缺字`);
}

function detectWindows(): SubtitleFontStatus {
  const dirs = [join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts')];
  if (process.env.LOCALAPPDATA) {
    dirs.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
  }
  const files = dirs.flatMap(listFontFiles);
  if (hasFontFile(files, /^notosans(sc|cjk)/i)) {
    return status(SUBTITLE_FONT, true, false, true, `${SUBTITLE_FONT} 可用`);
  }

  const fallbacks: { pattern: RegExp; family: string }[] = [
    { pattern: /^msyh\.ttc$/i, family: 'Microsoft YaHei' },
    { pattern: /^msyhbd\.ttc$/i, family: 'Microsoft YaHei' },
    { pattern: /^simhei\.ttf$/i, family: 'SimHei' },
    { pattern: /^simsun\.ttc$/i, family: 'SimSun' },
  ];
  for (const item of fallbacks) {
    if (hasFontFile(files, item.pattern)) {
      return status(
        item.family,
        false,
        true,
        true,
        `未检测到 ${SUBTITLE_FONT}，已回退到「${item.family}」（系统中文回退字体）`,
      );
    }
  }
  return status(SUBTITLE_FONT, false, false, false, `未检测到 ${SUBTITLE_FONT} 或常见中文字体，烧录中文字幕可能缺字`);
}

function detectMac(): SubtitleFontStatus {
  const dirs = [
    join(homedir(), 'Library', 'Fonts'),
    '/Library/Fonts',
    '/System/Library/Fonts',
    '/System/Library/Fonts/Supplemental',
  ];
  const files = dirs.flatMap(listFontFiles);
  if (hasFontFile(files, /^notosans(sc|cjk)/i)) {
    return status(SUBTITLE_FONT, true, false, true, `${SUBTITLE_FONT} 可用`);
  }

  const fallbacks: { pattern: RegExp; family: string }[] = [
    { pattern: /^PingFang\.ttc$/i, family: 'PingFang SC' },
    { pattern: /^Hiragino Sans GB/i, family: 'Hiragino Sans GB' },
    { pattern: /^STHeiti/i, family: 'Heiti SC' },
  ];
  for (const item of fallbacks) {
    if (hasFontFile(files, item.pattern)) {
      return status(
        item.family,
        false,
        true,
        true,
        `未检测到 ${SUBTITLE_FONT}，已回退到「${item.family}」（系统中文回退字体）`,
      );
    }
  }
  return status(SUBTITLE_FONT, false, false, false, `未检测到 ${SUBTITLE_FONT} 或常见中文字体，烧录中文字幕可能缺字`);
}

/** 检测字幕字体；结果缓存，避免每次导出/设置页重复 spawn */
export async function detectSubtitleFont(force = false): Promise<SubtitleFontStatus> {
  if (cached && !force) return cached;
  if (process.platform === 'linux') cached = await detectLinux();
  else if (process.platform === 'win32') cached = detectWindows();
  else if (process.platform === 'darwin') cached = detectMac();
  else cached = status(SUBTITLE_FONT, false, false, false, `当前平台不支持字体检测，将直接使用 ${SUBTITLE_FONT}`);
  return cached;
}

/** 字幕文本是否包含中日韩字符（无中文字体时用于决定是否阻止烧录） */
export function hasCjkText(texts: string[]): boolean {
  return texts.some((text) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(text));
}
