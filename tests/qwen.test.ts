import { describe, expect, it } from 'vitest';
import {
  QWEN_BATCH_SIZE,
  QWEN_CONTEXT_LINES,
  buildQwenPrompt,
  describeQwenIssues,
  isQwenOutputClean,
  nextShrinkSize,
  parseQwenOutput,
} from '../shared/qwen-translate';

describe('Qwen 提示词', () => {
  it('包含 few-shot 与逐行约束，并带序号', () => {
    const prompt = buildQwenPrompt(['おはよう。', '今日は寒いね。']);
    expect(prompt).toContain('示例：');
    expect(prompt).toContain('1. おはよう。');
    expect(prompt).toContain('2. 今日は寒いね。');
    expect(prompt).toContain('序号');
    expect(prompt).toContain('输出：');
  });

  it('带上下文时不重复翻译，只作提示', () => {
    const prompt = buildQwenPrompt(['三行目。'], {
      source: ['一行目。', '二行目。'],
      target: ['第一行。', ''],
    });
    expect(prompt).toContain('【上文】');
    expect(prompt).toContain('一行目。\n→ 第一行。');
    expect(prompt).toContain('二行目。\n\n');
    expect(prompt).toContain('1. 三行目。');
    expect(QWEN_CONTEXT_LINES).toBe(2);
    expect(QWEN_BATCH_SIZE).toBe(16);
  });
});

describe('Qwen 输出解析与校验', () => {
  it('正常输出直接通过', () => {
    const { lines, issues } = parseQwenOutput('1. 早上好。\n2. 今天真冷啊。\n', 2);
    expect(lines).toEqual(['早上好。', '今天真冷啊。']);
    expect(isQwenOutputClean(issues)).toBe(true);
  });

  it('合并成一行时自动拆分还原', () => {
    const { lines, issues } = parseQwenOutput('1. 早上好。 2. 今天真冷啊。\n', 2);
    expect(lines).toEqual(['早上好。', '今天真冷啊。']);
    expect(issues.merged).toBe(1);
    expect(isQwenOutputClean(issues)).toBe(true);
    expect(describeQwenIssues(issues, 2)).toContain('合并行已拆分');
  });

  it('漏行、空译文能识别；重复与尾部幻觉被忽略/截断', () => {
    const missing = parseQwenOutput('1. 早上好。\n', 2);
    expect(missing.issues.missing).toEqual([2]);
    expect(isQwenOutputClean(missing.issues)).toBe(false);

    const empty = parseQwenOutput('1. \n2. 今天真冷啊。\n', 2);
    expect(empty.issues.empty).toEqual([1]);

    // 输出完两行后又自造一段（重复编号 + 额外内容）：只取前两行
    const trailing = parseQwenOutput(
      '1. 早上好。\n2. 今天真冷啊。\n\n输入：\n1. おはよう。\n2. 寒いね。\n',
      2,
    );
    expect(trailing.lines).toEqual(['早上好。', '今天真冷啊。']);
    expect(trailing.issues.trailing).toBeGreaterThan(1);
    expect(isQwenOutputClean(trailing.issues)).toBe(true);
  });

  it('忽略超范围序号与无序号文本', () => {
    const { lines, issues } = parseQwenOutput('好的，以下是译文：\n1. 早上好。\n9. 越界。\n', 1);
    expect(lines).toEqual(['早上好。']);
    expect(isQwenOutputClean(issues)).toBe(true);
  });

  it('降批档位按 16→8→4→1 收敛', () => {
    expect(nextShrinkSize(16)).toBe(8);
    expect(nextShrinkSize(8)).toBe(4);
    expect(nextShrinkSize(4)).toBe(1);
    expect(nextShrinkSize(1)).toBeNull();
  });
});
