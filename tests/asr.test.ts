import { describe, expect, it } from 'vitest';
import {
  ASR_CHUNK_MS,
  ASR_CHUNK_OVERLAP_MS,
  ASR_SPLIT_MAX_CHARS,
  ASR_SPLIT_MAX_MS,
  ASR_SPLIT_MIN_MS,
  estimateAsrTimeMs,
  importAsrSegments,
  mergeChunkSegments,
  planAsrChunks,
  splitLongAsrSegment,
  type AsrChunkPlan,
} from '../shared/asr';
import { createEmptyProject } from '../shared/project';
import { MIN_CLIP_MS } from '../shared/timeline';
import { snapMsToFrame } from '../shared/time';
import type { MediaAsset, ProjectFile, Subtitle, VideoClip } from '../shared/types';

function asset(id: string, durationMs: number, hasAudio = true): MediaAsset {
  return {
    id,
    path: `/tmp/${id}.mp4`,
    fileName: `${id}.mp4`,
    kind: 'video',
    durationMs,
    sizeBytes: 1024,
    mtimeMs: 0,
    hasAudio,
  };
}

function clip(id: string, assetId: string, sourceInMs: number, sourceOutMs: number): VideoClip {
  return { id, assetId, sourceInMs, sourceOutMs, volume: 1, fadeInMs: 0, fadeOutMs: 0 };
}

function planOf(partial: Partial<AsrChunkPlan> & Pick<AsrChunkPlan, 'index'>): AsrChunkPlan {
  return {
    clipId: 'v1',
    clipIndex: 0,
    assetId: 'm1',
    sourceStartMs: partial.timelineStartMs ?? 0,
    sourceEndMs: partial.timelineEndMs ?? 0,
    timelineStartMs: 0,
    timelineEndMs: 0,
    overlapMs: 0,
    hasAudio: true,
    ...partial,
  };
}

function projectWith(videoMs: number, subtitles: Subtitle[] = []): ProjectFile {
  const project = createEmptyProject('ASR 测试');
  project.media = [asset('m1', videoMs)];
  project.videoClips = [clip('v1', 'm1', 0, videoMs)];
  project.subtitles = subtitles;
  return project;
}

describe('ASR 分块计划（ASR-05）', () => {
  it('10 分钟内不切块，超过 10 分钟按 5 秒重叠切块', () => {
    const short = planAsrChunks([clip('v1', 'm1', 0, 9 * 60 * 1000)], [asset('m1', 9 * 60 * 1000)]);
    expect(short).toHaveLength(1);
    expect(short[0].overlapMs).toBe(0);

    const long = planAsrChunks([clip('v1', 'm1', 0, 25 * 60 * 1000)], [asset('m1', 25 * 60 * 1000)]);
    expect(long).toHaveLength(3);
    expect(long[0]).toMatchObject({ sourceStartMs: 0, sourceEndMs: ASR_CHUNK_MS });
    expect(long[1]).toMatchObject({
      sourceStartMs: ASR_CHUNK_MS - ASR_CHUNK_OVERLAP_MS,
      sourceEndMs: 2 * ASR_CHUNK_MS - ASR_CHUNK_OVERLAP_MS,
      overlapMs: ASR_CHUNK_OVERLAP_MS,
    });
    expect(long[2].sourceEndMs).toBe(25 * 60 * 1000);
  });

  it('多个片段按时间线顺序累加，时间线起点映射正确', () => {
    const first = 5 * 60 * 1000;
    const plans = planAsrChunks(
      [clip('v1', 'm1', 0, first), clip('v2', 'm1', 0, 20 * 60 * 1000)],
      [asset('m1', 25 * 60 * 1000)],
    );
    expect(plans).toHaveLength(4);
    expect(plans[0]).toMatchObject({ clipIndex: 0, timelineStartMs: 0, timelineEndMs: first });
    expect(plans[1]).toMatchObject({
      clipIndex: 1,
      timelineStartMs: first,
      timelineEndMs: first + ASR_CHUNK_MS,
      overlapMs: 0,
    });
    expect(plans[2].timelineStartMs).toBe(first + ASR_CHUNK_MS - ASR_CHUNK_OVERLAP_MS);
  });

  it('无音轨片段仍保留时间线位置，但标记 hasAudio=false', () => {
    const plans = planAsrChunks(
      [clip('v1', 'm1', 0, 1000), clip('v2', 'm2', 0, 2000)],
      [asset('m1', 1000), asset('m2', 2000, false)],
    );
    expect(plans.map((item) => item.hasAudio)).toEqual([true, false]);
    expect(plans[1].timelineStartMs).toBe(1000);
  });
});

describe('ASR 重叠去重（ASR-05）', () => {
  const plans = [
    planOf({ index: 0, timelineStartMs: 0, timelineEndMs: 600000 }),
    planOf({ index: 1, timelineStartMs: 595000, timelineEndMs: 1200000 }),
  ];

  it('丢弃完全落在重叠区的段、裁剪跨重叠段、修正段内重叠', () => {
    const merged = mergeChunkSegments(plans, {
      0: [
        { startMs: 0, endMs: 4000, text: '开场' },
        { startMs: 590000, endMs: 600000, text: '重复句' },
      ],
      1: [
        { startMs: 0, endMs: 2000, text: '重复句' },
        { startMs: 0, endMs: 7000, text: '跨重叠' },
        { startMs: 6000, endMs: 9000, text: '后段' },
      ],
    });

    expect(merged.map((item) => item.text)).toEqual(['开场', '重复句', '跨重叠', '后段']);
    expect(merged[1]).toMatchObject({ startMs: 590000, endMs: 600000 });
    expect(merged[2]).toMatchObject({ startMs: 600000, endMs: 602000 });
    expect(merged[3]).toMatchObject({ startMs: 602000, endMs: 604000 });
  });

  it('重叠区内文本相同（归一化后）只保留前一块', () => {
    const merged = mergeChunkSegments(plans, {
      0: [{ startMs: 595000, endMs: 600000, text: 'Hello, World!' }],
      1: [{ startMs: 2000, endMs: 8000, text: 'hello world' }],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('Hello, World!');
  });

  it('重叠窗口之外的重复语句不会被误删', () => {
    const merged = mergeChunkSegments(plans, {
      0: [{ startMs: 596000, endMs: 600000, text: '重复句' }],
      1: [
        { startMs: 20000, endMs: 24000, text: '重复句' },
        { startMs: 24000, endMs: 28000, text: '另外一句' },
      ],
    });
    expect(merged.map((item) => item.text)).toEqual(['重复句', '重复句', '另外一句']);
    expect(merged[1]).toMatchObject({ startMs: 615000, endMs: 619000 });
  });

  it('块内重叠自动修正，不足 1 帧的段丢弃', () => {
    const merged = mergeChunkSegments(plans.slice(0, 1), {
      0: [
        { startMs: 0, endMs: 4000, text: 'A' },
        { startMs: 2000, endMs: 6000, text: 'B' },
        { startMs: 6000, endMs: 6010, text: '太短' },
      ],
    });
    expect(merged.map((item) => item.text)).toEqual(['A', 'B']);
    expect(merged[1]).toMatchObject({ startMs: 4000, endMs: 6000 });
  });
});

describe('识别结果对齐导入 S1（ASR-06）', () => {
  it('替换模式：帧对齐、替换现有字幕、保留语言', () => {
    const existing: Subtitle = { id: 'old', startMs: 0, endMs: 2000, text: '旧字幕', lang: 'zh' };
    const project = projectWith(10_000, [existing]);
    const result = importAsrSegments(
      project,
      [
        { startMs: 0, endMs: 1000, text: '第一句' },
        { startMs: 1000, endMs: 2500, text: '第二句' },
      ],
      'replace',
      'en',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(2);
    expect(result.project.subtitles).toHaveLength(2);
    expect(result.project.subtitles[0]).toMatchObject({ startMs: 0, endMs: 1000, lang: 'en' });
    expect(result.project.subtitles[1].endMs).toBe(snapMsToFrame(2500));
    expect(result.project.subtitles.some((item) => item.text === '旧字幕')).toBe(false);
  });

  it('追加模式：与现有字幕重叠跳过并计数', () => {
    const existing: Subtitle = { id: 'old', startMs: 0, endMs: 2000, text: '旧字幕', lang: 'zh' };
    const project = projectWith(10_000, [existing]);
    const result = importAsrSegments(
      project,
      [
        { startMs: 0, endMs: 1000, text: '重叠段' },
        { startMs: 2000, endMs: 3000, text: '紧邻段' },
        { startMs: 9500, endMs: 12_000, text: '越界段' },
      ],
      'append',
      'zh',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imported).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.project.subtitles).toHaveLength(3);
    expect(result.project.subtitles.some((item) => item.text === '重叠段')).toBe(false);
    const last = result.project.subtitles.find((item) => item.text === '越界段');
    expect(last?.endMs).toBe(10_000);
  });

  it('最短 1 帧与项目时长为 0 的保护', () => {
    const project = projectWith(10_000);
    const result = importAsrSegments(project, [{ startMs: 1000, endMs: 1010, text: '短句' }], 'replace', 'zh');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.project.subtitles[0].endMs - result.project.subtitles[0].startMs).toBeGreaterThanOrEqual(MIN_CLIP_MS);

    const empty = projectWith(0);
    const failed = importAsrSegments(empty, [{ startMs: 0, endMs: 1000, text: 'x' }], 'replace', 'zh');
    expect(failed.ok).toBe(false);
    expect(importAsrSegments(project, [], 'replace', 'zh').ok).toBe(false);
  });

  it('耗时估算随档位增长', () => {
    expect(estimateAsrTimeMs(600_000, 'base')).toBeLessThan(estimateAsrTimeMs(600_000, 'small'));
    expect(estimateAsrTimeMs(600_000, 'small')).toBeLessThan(estimateAsrTimeMs(600_000, 'medium'));
  });
});

describe('长段按标点与长度拆条（ASR-06 补充）', () => {
  it('9 秒含两句的长段拆成两条，时间连续且首尾对齐原段', () => {
    const pieces = splitLongAsrSegment({ startMs: 0, endMs: 9000, text: '这是第一句话。这是第二句话。' });

    expect(pieces).toHaveLength(2);
    expect(pieces[0]).toMatchObject({ startMs: 0, text: '这是第一句话。' });
    expect(pieces[1]).toMatchObject({ endMs: 9000, text: '这是第二句话。' });
    expect(pieces[1].startMs).toBe(pieces[0].endMs);
  });

  it('短段原样返回（只去首尾空白）', () => {
    const pieces = splitLongAsrSegment({ startMs: 1000, endMs: 3000, text: ' 短句。 ' });
    expect(pieces).toEqual([{ startMs: 1000, endMs: 3000, text: '短句。' }]);
  });

  it('空文本原样返回单条', () => {
    expect(splitLongAsrSegment({ startMs: 200, endMs: 900, text: '   ' })).toEqual([
      { startMs: 200, endMs: 900, text: '   ' },
    ]);
  });

  it('无标点长句按字符硬切，每条不超过字符与时长上限', () => {
    const text = '春天来了我们一起去公园散步看花看树看湖水还有很多人';
    const pieces = splitLongAsrSegment({ startMs: 0, endMs: 9000, text });

    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.map((piece) => piece.text).join('')).toBe(text);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(ASR_SPLIT_MAX_CHARS);
      expect(piece.endMs - piece.startMs).toBeLessThanOrEqual(ASR_SPLIT_MAX_MS);
      expect(piece.text).toBe(piece.text.trim());
    }
  });

  it('优先在逗号/顿号后拆，标点后的空白被清理', () => {
    const pieces = splitLongAsrSegment({
      startMs: 0,
      endMs: 8000,
      text: '  先把素材导入，  再裁剪片段、 最后导出成片  ',
    });

    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces[0].text.endsWith('，')).toBe(true);
    for (const piece of pieces) {
      expect(piece.text).toBe(piece.text.trim());
      expect(piece.text.startsWith('、') || piece.text.startsWith('，')).toBe(false);
    }
  });

  it('总时长守恒：首条起点/末条终点不变，相邻条首尾相接且每段 ≥300ms', () => {
    const pieces = splitLongAsrSegment({
      startMs: 500,
      endMs: 12_500,
      text: '短。这是一个很长很长的句子没有标点符号用来测试硬切分的逻辑是否正常工作',
    });

    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces[0].startMs).toBe(500);
    expect(pieces[pieces.length - 1].endMs).toBe(12_500);
    for (let i = 1; i < pieces.length; i += 1) {
      expect(pieces[i].startMs).toBe(pieces[i - 1].endMs);
    }
    for (const piece of pieces) {
      expect(piece.endMs - piece.startMs).toBeGreaterThanOrEqual(ASR_SPLIT_MIN_MS);
    }
  });
});
