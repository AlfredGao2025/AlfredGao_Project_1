import { describe, expect, it } from 'vitest';
import {
  TRANSLATE_BATCH_SIZE,
  applyTranslationResults,
  buildTranslationLines,
  createTranslationCheckpoint,
  demoTranslateText,
  estimateTranslationTimeMs,
  flattenTranslationResults,
  needsTranslation,
  normalizeLanguage,
  pendingLineIndexes,
  planTranslationBatches,
  resolveTranslationSource,
  resumeTranslation,
  translationSignature,
} from '../shared/translate';
import type { Subtitle } from '../shared/types';

function subtitles(count: number, lang = 'en'): Subtitle[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `sub-${index}`,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    text: `line ${index}`,
    lang,
  }));
}

describe('翻译批次（TR-02）', () => {
  it('每 200 行/批，最后一批可不足 200 行', () => {
    expect(TRANSLATE_BATCH_SIZE).toBe(200);
    expect(planTranslationBatches(450).map((batch) => [batch.startLine, batch.endLine])).toEqual([
      [0, 200],
      [200, 400],
      [400, 450],
    ]);
    expect(planTranslationBatches(0)).toEqual([]);
    expect(planTranslationBatches(200)).toHaveLength(1);
  });

  it('中→中跳过，语言归一化正确', () => {
    expect(normalizeLanguage('zh-CN')).toBe('zh');
    expect(normalizeLanguage('ja-JP')).toBe('ja');
    expect(needsTranslation('zh')).toBe(false);
    expect(needsTranslation('zh-Hans')).toBe(false);
    expect(needsTranslation('en')).toBe(true);

    const lines = buildTranslationLines([
      { id: 'a', startMs: 0, endMs: 1000, text: '中文', lang: 'zh' },
      { id: 'b', startMs: 1000, endMs: 2000, text: 'English', lang: 'en' },
      { id: 'c', startMs: 2000, endMs: 3000, text: '  ', lang: 'en' },
    ]);
    expect(lines.map((line) => line.id)).toEqual(['b']);
  });
});

describe('翻译检查点续跑（TR-02/03）', () => {
  it('从第一个未完成批继续，已完成批不重跑', () => {
    const lines = buildTranslationLines(subtitles(450));
    const checkpoint = createTranslationCheckpoint({
      jobId: 'tr-1',
      projectId: 'prj-1',
      lines,
      engine: 'demo',
    });
    expect(checkpoint.batches).toHaveLength(3);
    expect(translationSignature(lines)).toBe(checkpoint.signature);

    // 第 0 批完成，第 1 批部分失败
    checkpoint.batches[0].status = 'done';
    checkpoint.batches[0].results = checkpoint.batches[0].results.map((_, index) => ({ text: `译${index}` }));
    checkpoint.batches[1].status = 'partial';
    checkpoint.batches[1].results[0] = { text: '译200' };
    checkpoint.batches[1].results[1] = { text: '译201', error: undefined };

    const resume = resumeTranslation(checkpoint);
    expect(resume.nextBatchIndex).toBe(1);
    expect(resume.completedBatches).toBe(1);
    expect(resume.doneLines).toBe(202);
    // 第 1 批已尝试（partial）：其余 198 行算失败；第 2 批仍 pending：50 行算未开始
    expect(resume.failedLines).toBe(198);
    expect(resume.notStartedLines).toBe(50);
    expect(resume.finished).toBe(false);
    expect(resume.hasFailures).toBe(true);

    // 部分失败批只补 null 行
    checkpoint.batches[1].results[2] = { text: null, error: '超时' };
    expect(pendingLineIndexes(checkpoint.batches[1])).toHaveLength(198);
    expect(pendingLineIndexes(checkpoint.batches[0])).toEqual([]);
  });

  it('全部完成后可检测失败项并展开结果', () => {
    const lines = buildTranslationLines(subtitles(3));
    const checkpoint = createTranslationCheckpoint({ jobId: 'tr-2', projectId: 'prj-2', lines, engine: 'demo' });
    checkpoint.batches[0].results = [{ text: '一' }, { text: null, error: '失败' }, { text: '三' }];
    checkpoint.batches[0].status = 'done';

    const resume = resumeTranslation(checkpoint);
    expect(resume.doneLines).toBe(2);
    expect(resume.failedLines).toBe(1);
    expect(resume.notStartedLines).toBe(0);
    expect(resume.finished).toBe(false);
    expect(resume.hasFailures).toBe(true);

    const flat = flattenTranslationResults(checkpoint, lines);
    expect(flat).toEqual([
      { id: 'sub-0', text: '一' },
      { id: 'sub-1', error: '失败' },
      { id: 'sub-2', text: '三' },
    ]);
  });

  it('取消后：未开始的行不计入失败，且不当作可重试失败', () => {
    const lines = buildTranslationLines(subtitles(450));
    const checkpoint = createTranslationCheckpoint({ jobId: 'tr-cancel', projectId: 'prj-cancel', lines, engine: 'opus' });
    // 取消时第 0 批完成，第 1、2 批仍为 pending（从未调用引擎）
    checkpoint.batches[0].status = 'done';
    checkpoint.batches[0].results = checkpoint.batches[0].results.map((_, index) => ({ text: `译${index}` }));
    checkpoint.status = 'canceled';

    const resume = resumeTranslation(checkpoint);
    expect(resume.doneLines).toBe(200);
    expect(resume.failedLines).toBe(0);
    expect(resume.notStartedLines).toBe(250);
    expect(resume.hasFailures).toBe(false);
    expect(resume.finished).toBe(false);
    expect(resume.nextBatchIndex).toBe(1);
    expect(pendingLineIndexes(checkpoint.batches[1])).toHaveLength(200);

    // 批次失败（引擎已尝试但整批无译文）仍算失败，可重试
    checkpoint.batches[1].status = 'failed';
    checkpoint.batches[1].results = checkpoint.batches[1].results.map(() => ({ text: null, error: '进程退出' }));
    const afterFailure = resumeTranslation(checkpoint);
    expect(afterFailure.failedLines).toBe(200);
    expect(afterFailure.notStartedLines).toBe(50);
    expect(afterFailure.hasFailures).toBe(true);
  });

  it('字幕文本变化会导致签名失效（重新开始）', () => {
    const before = buildTranslationLines(subtitles(2));
    const after = buildTranslationLines(subtitles(2).map((item) => ({ ...item, text: `${item.text}!` })));
    expect(translationSignature(before)).not.toBe(translationSignature(after));
  });
});

describe('译文回写（TR-03/04）', () => {
  const items: Subtitle[] = [
    { id: 'a', startMs: 0, endMs: 1000, text: 'Hello', lang: 'en' },
    { id: 'b', startMs: 1000, endMs: 2000, text: 'World', lang: 'en' },
    { id: 'c', startMs: 2000, endMs: 3000, text: '中文', lang: 'zh' },
  ];

  it('成功保留原文并写入译文，失败保留原文并标记', () => {
    const outcome = applyTranslationResults(items, [
      { id: 'a', text: '你好' },
      { id: 'b', error: '翻译失败' },
    ]);
    expect(outcome.translated).toBe(1);
    expect(outcome.failed).toBe(1);
    expect(outcome.unchanged).toBe(1);
    expect(outcome.subtitles[0]).toMatchObject({
      text: '你好',
      sourceText: 'Hello',
      sourceLang: 'en',
      translated: true,
      lang: 'zh',
    });
    expect(outcome.subtitles[1]).toMatchObject({
      text: 'World',
      sourceText: 'World',
      translated: false,
      translationFailed: true,
    });
    expect(outcome.subtitles[2]).toEqual(items[2]);
  });

  it('重复回写时保留最初原文', () => {
    const translated = applyTranslationResults(items, [{ id: 'a', text: '你好' }]).subtitles;
    const again = applyTranslationResults(translated, [{ id: 'a', text: '您好' }]).subtitles;
    expect(again[0].sourceText).toBe('Hello');
    expect(again[0].text).toBe('您好');
  });

  it('仅导入成功行时失败行完全不改动；discard 全部保留原文', () => {
    const successOnly = applyTranslationResults(
      items,
      [
        { id: 'a', text: '你好' },
        { id: 'b', error: '翻译失败' },
      ],
      'success-only',
    );
    expect(successOnly.translated).toBe(1);
    expect(successOnly.failed).toBe(0);
    expect(successOnly.subtitles[1]).toEqual(items[1]);

    const discard = applyTranslationResults(
      items,
      [{ id: 'a', text: '你好' }],
      'discard',
    );
    expect(discard.translated).toBe(0);
    expect(discard.subtitles).toEqual(items);
  });

  it('单条重译取只读原文与源语言，中文字幕跳过', () => {
    const translated: Subtitle = {
      id: 'a',
      startMs: 0,
      endMs: 1000,
      text: '你好',
      sourceText: 'Hello',
      sourceLang: 'en',
      translated: true,
      lang: 'zh',
    };
    expect(resolveTranslationSource(translated)).toEqual({ id: 'a', text: 'Hello', lang: 'en' });
    expect(resolveTranslationSource(items[2])).toBeNull();
    expect(resolveTranslationSource({ ...items[0], text: '   ' })).toBeNull();
    // 旧项目缺少 sourceLang 时按原文推断（拉丁字母→en）
    expect(resolveTranslationSource({ ...translated, sourceLang: undefined })?.lang).toBe('en');
    expect(resolveTranslationSource({ ...translated, sourceLang: undefined, sourceText: 'こんにちは' })?.lang).toBe('ja');
    expect(resolveTranslationSource({ ...translated, sourceLang: undefined, sourceText: '123' })?.lang).toBe('auto');
  });

  it('演示翻译引擎覆盖内置语料并明确标注回退', () => {
    expect(demoTranslateText('This is a demo speech recognition result.', 'en')).toBe(
      '这是语音识别的演示结果。',
    );
    expect(demoTranslateText('未知句子', 'ja')).toContain('[演示]');
  });

  it('翻译耗时估算随行数增长', () => {
    expect(estimateTranslationTimeMs(200)).toBeLessThan(estimateTranslationTimeMs(2000));
  });
});
