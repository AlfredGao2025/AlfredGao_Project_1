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
  /** 一行里塞了多条（模型合并输出，已自动拆开） */
  merged: number;
  /** 尾部幻觉（模型自造下一段“输入/示例”后被忽略的条目数） */
  trailing: number;
  /** 解析到的有效行数 */
  parsed: number;
}

/**
 * 按“序号. 译文”顺序抽取（不是按行匹配）：模型把多条塞进同一行时自动拆开，
 * 输出完所需行数后继续自造下一段时直接截断（trailing），避免整批判失败。
 */
export function parseQwenOutput(raw: string, expected: number): { lines: string[]; issues: QwenFormatIssues } {
  const lines = new Array<string>(expected).fill('');
  const issues: QwenFormatIssues = {
    missing: [],
    empty: [],
    duplicated: [],
    merged: 0,
    trailing: 0,
    parsed: 0,
  };
  const marker = /(\d+)\s*[.．、)]\s*/g;
  const hits: { index: number; start: number; end: number }[] = [];
  for (let match = marker.exec(raw); match; match = marker.exec(raw)) {
    hits.push({ index: Number(match[1]), start: match.index, end: match.index + match[0].length });
  }

  let want = 1;
  for (let i = 0; i < hits.length && want <= expected; i += 1) {
    const hit = hits[i];
    const nextStart = i + 1 < hits.length ? hits[i + 1].start : raw.length;
    // 段文本：截到下一处编号前，并去掉模型自造的“输入/输出/示例”尾巴与空行后的内容
    const text = raw
      .slice(hit.end, nextStart)
      .split(/\n\s*\n/)[0]
      .split(/(?:^|\n)\s*(?:输入|输出|示例|译文)\s*[:：]/)[0]
      .trim();
    // 编号出现在行中间（上一行末尾没有换行）→ 模型把多条合并到一行，已按序号拆开
    if (hit.start > 0 && raw[hit.start - 1] !== '\n') issues.merged += 1;
    if (hit.index > want) {
      // 跳过缺失的序号，继续等后面的行
      while (want < hit.index && want <= expected) {
        issues.missing.push(want);
        want += 1;
      }
      if (hit.index !== want) continue;
    }
    if (hit.index < want) {
      // 重复序号（模型重启编号）：只计数，不覆盖
      issues.duplicated.push(hit.index);
      continue;
    }
    if (!text) {
      issues.empty.push(want);
    } else {
      lines[want - 1] = text;
      issues.parsed += 1;
    }
    want += 1;
  }
  while (want <= expected) {
    if (!lines[want - 1] && !issues.empty.includes(want)) issues.missing.push(want);
    want += 1;
  }
  // 已满足行数后仍有编号内容 → 尾部幻觉，计入 trailing 供日志观察
  const consumed = hits.findIndex((hit) => hit.index === 1 && hits.indexOf(hit) > 0);
  if (consumed >= 0) issues.trailing = hits.length - consumed;
  return { lines, issues };
}

/** 输出是否可直接采用：行数齐、无空行；合并行已自动拆开，尾部幻觉已截断 */
export function isQwenOutputClean(issues: QwenFormatIssues): boolean {
  return issues.missing.length === 0 && issues.empty.length === 0;
}

/** 问题摘要（写进任务中心/日志/错误提示） */
export function describeQwenIssues(issues: QwenFormatIssues, expected: number): string {
  const parts: string[] = [];
  if (issues.missing.length > 0) parts.push(`缺 ${issues.missing.length} 行`);
  if (issues.empty.length > 0) parts.push(`空译文 ${issues.empty.length} 行`);
  if (issues.merged > 0) parts.push(`合并行已拆分 ${issues.merged} 处`);
  if (issues.duplicated.length > 0) parts.push(`重复序号 ${issues.duplicated.length} 处（已忽略）`);
  if (issues.trailing > 0) parts.push(`尾部多余 ${issues.trailing} 条（已截断）`);
  return parts.length > 0 ? `${parts.join('、')}（期望 ${expected} 行，解析到 ${issues.parsed} 行）` : '格式正常';
}

/** 按降批档位给出下一次尝试的批大小；已到最小返回 null */
export function nextShrinkSize(current: number): number | null {
  return QWEN_SHRINK_STEPS.find((step) => step < current) ?? null;
}
