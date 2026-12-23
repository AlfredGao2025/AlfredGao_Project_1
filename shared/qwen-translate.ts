/**
 * Qwen 日→中 翻译的提示词构造、输出解析与格式校验（纯函数，可单测）
 *
 * 设计依据（实测）：3B 在长批（200 行）下会合并行、漏行甚至重复循环，
 * 因此改为小批（16 行）+ 前 2 行上下文 + few-shot 锁格式，并对输出做
 * 行数/序号/空行/重复校验，失败时按 16→8→4→1 降批重试。
 */

/** 每批默认行数（16 行为实测稳定性与吞吐的折中） */
export const QWEN_BATCH_SIZE = 16;
/** 带入上下文的行数（上文原文 + 上文译文） */
export const QWEN_CONTEXT_LINES = 2;
/** 降批重试档位：校验失败时依次尝试更小的批 */
export const QWEN_SHRINK_STEPS = [16, 8, 4, 1] as const;

/** few-shot 示例：用两条极短句锁定“序号. 译文”的逐行格式 */
const FEW_SHOT = `示例：
输入：
1. おはよう。
2. 今日はいい天気ですね。
输出：
1. 早上好。
2. 今天天气真好啊。

`;

const RULES = `把下面的日语字幕逐行翻译成简体中文（中国大陆用语，全部简体字，不要繁体字）。
要求：
1) 保持口语自然，符合字幕语气；
2) 人名、地名、专有名词保留原名（田中さん→田中，山田課長→山田科长）；
3) 不增删信息、不解释、不加引号、不合并或拆分句子；
4) 使用中文标点；
5) 每条严格输出一行“序号. 译文”，序号与输入一一对应，行数必须与输入相同。

`;

/** 拼提示词：可选带上一批最后 N 句的原文与译文作为上下文（不重复翻译） */
export function buildQwenPrompt(
  lines: string[],
  context?: { source: string[]; target: string[] },
): string {
  const numbered = lines.map((text, index) => `${index + 1}. ${text}`).join('\n');
  let head = '';
  if (context && context.source.length > 0) {
    const pairs = context.source
      .map((source, index) => {
        const target = context.target[index];
        return target ? `${source}\n→ ${target}` : source;
      })
      .join('\n');
    head = `【上文】仅供理解上下文，不要重复翻译：\n${pairs}\n\n`;
  }
  return `${RULES}${FEW_SHOT}${head}输入：\n${numbered}\n输出：\n`;
}

export interface QwenFormatIssues {
  /** 缺失（未输出）的行号，1 起 */
  missing: number[];
  /** 输出为空的行号，1 起 */
  empty: number[];
  /** 重复出现的行号，1 起 */
  duplicated: number[];
  /** 一行里塞了多条（模型合并输出） */
  merged: number;
  /** 解析到的有效行数 */
  parsed: number;
}

const NUMBERED = /^\s*(\d+)\s*[.．、)]\s*(.*)$/;

/**
 * 解析模型输出：只认“序号. 译文”行；同时识别合并行（一行多个“序号.”）。
 * 返回与输入等长的数组（缺失位置为空串）与格式问题清单。
 */
export function parseQwenOutput(raw: string, expected: number): { lines: string[]; issues: QwenFormatIssues } {
  const lines = new Array<string>(expected).fill('');
  const issues: QwenFormatIssues = {
    missing: [],
    empty: [],
    duplicated: [],
    merged: 0,
    parsed: 0,
  };
  const seen = new Set<number>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const match = NUMBERED.exec(rawLine);
    if (!match) continue;
    // 一行里出现多个“数字.”说明模型把多条合并了
    const inline = rawLine.match(/(?:^|\s)\d+\s*[.．、)]\s*/g);
    if (inline && inline.length > 1) issues.merged += 1;
    const index = Number(match[1]) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= expected) continue;
    const text = match[2].trim();
    if (!text) {
      issues.empty.push(index + 1);
      continue;
    }
    if (seen.has(index)) {
      issues.duplicated.push(index + 1);
      continue;
    }
    seen.add(index);
    lines[index] = text;
  }
  issues.parsed = seen.size;
  for (let i = 0; i < expected; i += 1) {
    if (!lines[i]) {
      if (!issues.empty.includes(i + 1)) issues.missing.push(i + 1);
    }
  }
  return { lines, issues };
}

/** 输出是否可直接采用：无缺行、无空行、无重复、无合并 */
export function isQwenOutputClean(issues: QwenFormatIssues): boolean {
  return issues.missing.length === 0 && issues.empty.length === 0 && issues.duplicated.length === 0 && issues.merged === 0;
}

/** 问题摘要（写进任务中心/日志/错误提示） */
export function describeQwenIssues(issues: QwenFormatIssues, expected: number): string {
  const parts: string[] = [];
  if (issues.merged > 0) parts.push(`${issues.merged} 处合并输出`);
  if (issues.missing.length > 0) parts.push(`缺 ${issues.missing.length} 行`);
  if (issues.empty.length > 0) parts.push(`空译文 ${issues.empty.length} 行`);
  if (issues.duplicated.length > 0) parts.push(`重复 ${issues.duplicated.length} 行`);
  return parts.length > 0 ? `${parts.join('、')}（期望 ${expected} 行，解析到 ${issues.parsed} 行）` : '格式正常';
}

/** 按降批档位给出下一次尝试的批大小；已到最小返回 null */
export function nextShrinkSize(current: number): number | null {
  return QWEN_SHRINK_STEPS.find((step) => step < current) ?? null;
}
