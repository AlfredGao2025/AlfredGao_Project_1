import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBTITLE_STYLE } from '../shared/constants';
import { createEmptyProject } from '../shared/project';
import {
  createSubtitle,
  joinSubtitleText,
  mergeSubtitleWithNext,
  nudgeSubtitle,
  resetSubtitleStyle,
  setSubtitleTiming,
  splitSubtitle,
  subtitleAt,
  updateSubtitleStyle,
  updateSubtitleText,
} from '../shared/subtitles';
import { toSrt, toSrtBilingual } from '../shared/srt';
import { assTime, buildAss, colorToAss, escapeAssText } from '../shared/ass';
import {
  assessExportSpace,
  estimateExportBytes,
  estimateExportTimeMs,
  GB,
  hasUpscaleSource,
  requiredSpaceBytes,
  sanitizeFileName,
} from '../shared/export';
import type { ProjectFile, Subtitle } from '../shared/types';

function apply(project: ProjectFile, result: { ok: true; project: ProjectFile } | { ok: false; error: string }) {
  if (!result.ok) throw new Error(result.error);
  return result.project;
}

function withSubtitles(): ProjectFile {
  return {
    ...createEmptyProject('字幕测试'),
    subtitles: [
      { id: 's1', startMs: 0, endMs: 3000, text: '第一句', lang: 'zh' },
      { id: 's2', startMs: 3000, endMs: 6000, text: '第二句', lang: 'zh' },
    ],
  };
}

describe('字幕 CRUD 与时间微调（SUB-01）', () => {
  it('新建默认 3 秒；播放头被占用时顺延到空档', () => {
    let project = withSubtitles();
    const first = createSubtitle(project, 1000);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const created = first.project.subtitles[first.project.subtitles.length - 1];
    expect(created).toMatchObject({ startMs: 6000, endMs: 9000 });

    project = first.project;
    const second = createSubtitle(project, 7000);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const tail = second.project.subtitles[second.project.subtitles.length - 1];
    expect(tail.startMs).toBe(9000);
  });

  it('时间不能短于 1 帧、不能与其他字幕重叠', () => {
    const project = withSubtitles();
    const tooShort = setSubtitleTiming(project, 's1', { durationMs: 10 });
    expect(tooShort.ok).toBe(false);

    const overlap = setSubtitleTiming(project, 's1', { durationMs: 4000 });
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.error).toContain('重叠');
  });

  it('前移/后移/缩短/延长 0.1s', () => {
    let project: ProjectFile = {
      ...withSubtitles(),
      subtitles: [
        { id: 's1', startMs: 0, endMs: 3000, text: '第一句', lang: 'zh' },
        { id: 's2', startMs: 4000, endMs: 7000, text: '第二句', lang: 'zh' },
      ],
    };
    const left = nudgeSubtitle(project, 's2', 'left');
    expect(left.ok).toBe(true);
    if (!left.ok) return;
    project = left.project;
    expect(project.subtitles.find((item) => item.id === 's2')).toMatchObject({ startMs: 3900, endMs: 6900 });

    const shorter = nudgeSubtitle(project, 's2', 'shorter');
    expect(shorter.ok).toBe(true);
    if (shorter.ok) {
      expect(shorter.project.subtitles.find((item) => item.id === 's2')).toMatchObject({
        startMs: 3900,
        endMs: 6800,
      });
    }
  });

  it('空文本被拒绝，非空文本更新成功', () => {
    const project = withSubtitles();
    expect(updateSubtitleText(project, 's1', '   ').ok).toBe(false);
    const result = updateSubtitleText(project, 's1', '改过的文本');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.project.subtitles[0].text).toBe('改过的文本');
  });

  it('subtitleAt 命中区间，右边界不算命中', () => {
    const project = withSubtitles();
    expect(subtitleAt(project, 2999)?.id).toBe('s1');
    expect(subtitleAt(project, 3000)?.id).toBe('s2');
  });
});

describe('字幕校对与结构编辑（SUB-02）', () => {
  it('英文合并补空格，中文直接拼接', () => {
    expect(joinSubtitleText('Hello', 'world')).toBe('Hello world');
    expect(joinSubtitleText('你好', '世界')).toBe('你好世界');
  });

  it('合并下一条：时间取并集，文本拼接', () => {
    const project = withSubtitles();
    const result = mergeSubtitleWithNext(project, 's1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.subtitles).toHaveLength(1);
    expect(result.project.subtitles[0]).toMatchObject({ startMs: 0, endMs: 6000, text: '第一句第二句' });
  });

  it('合并已翻译字幕时同时拼接原文与源语言', () => {
    const project = withSubtitles();
    const translated: ProjectFile = {
      ...project,
      subtitles: [
        {
          id: 's1',
          startMs: 0,
          endMs: 3000,
          text: '第一句译文',
          sourceText: 'First',
          sourceLang: 'en',
          translated: true,
          lang: 'zh',
        },
        {
          id: 's2',
          startMs: 3000,
          endMs: 6000,
          text: '第二句译文',
          sourceText: 'Second',
          sourceLang: 'en',
          translated: true,
          lang: 'zh',
        },
      ],
    };
    const result = mergeSubtitleWithNext(translated, 's1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.subtitles[0]).toMatchObject({
      text: '第一句译文第二句译文',
      sourceText: 'First Second',
      sourceLang: 'en',
      translated: true,
    });
  });

  it('拆分已翻译字幕时保留两段原文；编辑译文不清空原文', () => {
    const project = withSubtitles();
    const translated: ProjectFile = {
      ...project,
      subtitles: [
        {
          id: 's1',
          startMs: 0,
          endMs: 3000,
          text: '你好世界',
          sourceText: 'Hello world',
          sourceLang: 'en',
          translated: true,
          lang: 'zh',
        },
      ],
    };
    const split = splitSubtitle(translated, 's1', 1500);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    const parts = split.project.subtitles.filter((item) => item.startMs < 3000);
    expect(parts).toHaveLength(2);
    expect(parts[0].sourceText).toBe('Hello');
    expect(parts[1].sourceText).toBe('world');
    expect(parts.every((item) => item.sourceLang === 'en')).toBe(true);

    const edited = updateSubtitleText(translated, 's1', '您好世界');
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.project.subtitles[0]).toMatchObject({
      text: '您好世界',
      sourceText: 'Hello world',
      sourceLang: 'en',
      translated: true,
    });
  });

  it('按播放头拆分且两段不重叠', () => {
    const project = withSubtitles();
    const result = splitSubtitle(project, 's1', 1200);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parts = result.project.subtitles.filter((item) => item.startMs < 3000);
    expect(parts).toHaveLength(2);
    expect(parts[0].endMs).toBe(parts[1].startMs);
    expect(parts[0].startMs).toBe(0);
    expect(parts.some((item) => item.startMs === 1200)).toBe(true);
  });

  it('最后一条无法合并；过短字幕无法拆分', () => {
    const project = withSubtitles();
    expect(mergeSubtitleWithNext(project, 's2').ok).toBe(false);
    const tiny: ProjectFile = {
      ...project,
      subtitles: [{ id: 'tiny', startMs: 0, endMs: 33, text: '短', lang: 'zh' }],
    };
    expect(splitSubtitle(tiny, 'tiny', 0).ok).toBe(false);
  });
});

describe('项目级字幕样式（SUB-03 / SUB-06）', () => {
  it('字号 36–72、描边 0–6 夹紧，非法颜色保持原值', () => {
    const project = createEmptyProject('样式');
    const result = updateSubtitleStyle(project, { fontSize: 200, outlineWidth: 12, color: 'red' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.subtitleStyle).toMatchObject({
      fontSize: 72,
      outlineWidth: 6,
      color: DEFAULT_SUBTITLE_STYLE.color,
    });
  });

  it('恢复默认样式', () => {
    const project: ProjectFile = {
      ...createEmptyProject('样式'),
      subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE, fontSize: 60, position: 'top' },
    };
    const result = resetSubtitleStyle(project);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.project.subtitleStyle).toEqual(DEFAULT_SUBTITLE_STYLE);
  });
});

describe('SRT 导出（SUB-04）', () => {
  it('格式为 HH:MM:SS,mmm 且按开始时间排序', () => {
    const subtitles: Subtitle[] = [
      { id: 'b', startMs: 3_723_456, endMs: 3_725_000, text: '第二', lang: 'zh' },
      { id: 'a', startMs: 1_000, endMs: 2_500, text: '第一\n换行', lang: 'zh' },
    ];
    const srt = toSrt(subtitles);
    expect(srt).toBe(
      '1\n00:00:01,000 --> 00:00:02,500\n第一\n换行\n\n2\n01:02:03,456 --> 01:02:05,000\n第二\n',
    );
  });

  it('无字幕返回空字符串', () => {
    expect(toSrt([])).toBe('');
  });
});

describe('SRT 双语导出（SUB-04）', () => {
  const translated: Subtitle = {
    id: 'a',
    startMs: 1000,
    endMs: 2500,
    text: '你好世界',
    lang: 'zh',
    translated: true,
    sourceText: 'Hello world',
  };

  it('双语：同一序号块内先原文、后译文', () => {
    expect(toSrtBilingual([translated])).toBe(
      '1\n00:00:01,000 --> 00:00:02,500\nHello world\n你好世界\n',
    );
  });

  it('无译文时只输出原文', () => {
    const plain: Subtitle = { id: 'b', startMs: 0, endMs: 900, text: '只有原文', lang: 'zh' };
    expect(toSrtBilingual([plain])).toBe('1\n00:00:00,000 --> 00:00:00,900\n只有原文\n');
    expect(toSrtBilingual([])).toBe('');
  });

  it('单语输出保持原样（只输出当前文本）', () => {
    expect(toSrt([translated])).toBe('1\n00:00:01,000 --> 00:00:02,500\n你好世界\n');
  });
});

describe('ASS 生成与双套比例（SUB-05 / SUB-06）', () => {
  it('4K 字号/描边/边距为 1080p 的 2 倍，位置一致', () => {
    const subtitles: Subtitle[] = [{ id: 's', startMs: 1000, endMs: 4000, text: '你好\n世界', lang: 'zh' }];
    const hd = buildAss(subtitles, DEFAULT_SUBTITLE_STYLE, 1920, 1080);
    const uhd = buildAss(subtitles, DEFAULT_SUBTITLE_STYLE, 3840, 2160);

    expect(hd).toContain('PlayResX: 1920');
    expect(uhd).toContain('PlayResX: 3840');
    expect(hd).toContain('Style: Default,Noto Sans SC,48,');
    expect(uhd).toContain('Style: Default,Noto Sans SC,96,');
    // 默认背景条开启 → BorderStyle 3（方框），边距/描边随分辨率 2×
    expect(hd).toContain(',3,3,0,2,40,40,60,1');
    expect(uhd).toContain(',3,6,0,2,80,80,120,1');
    expect(hd).toContain('Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,你好\\N世界');
  });

  it('位置映射与背景条', () => {
    const top = buildAss([], { ...DEFAULT_SUBTITLE_STYLE, position: 'top', backgroundBar: false }, 1920, 1080);
    expect(top).toContain(',1,3,0,8,');
    expect(top).toContain('&H00000000,0,0,0,0,100,100,0,0,1,');
    const center = buildAss([], { ...DEFAULT_SUBTITLE_STYLE, position: 'center' }, 1920, 1080);
    expect(center).toContain(',3,3,0,5,');
  });

  it('缺字体时可传入回退字体族，并清理非法字符', () => {
    const ass = buildAss([], DEFAULT_SUBTITLE_STYLE, 1920, 1080, 'PingFang SC');
    expect(ass).toContain('Style: Default,PingFang SC,48,');
    const sanitized = buildAss([], DEFAULT_SUBTITLE_STYLE, 1920, 1080, 'Bad,Font\nName');
    expect(sanitized).toContain('Style: Default,Bad Font Name,48,');
  });

  it('颜色转换、时间与转义', () => {
    expect(colorToAss('#FF8000')).toBe('&H000080FF');
    expect(assTime(3_723_456)).toBe('1:02:03.46');
    expect(escapeAssText('a\nb{c}\\d')).toBe('a\\Nb\\{c\\}\\\\d');
  });
});

describe('导出规格与空间预检（EXP-01/02/06）', () => {
  it('按码率估算成片大小', () => {
    const oneHour1080 = estimateExportBytes(3_600_000, '1080p');
    expect(oneHour1080 / 1e9).toBeGreaterThan(3.6);
    expect(oneHour1080 / 1e9).toBeLessThan(4.2);

    const threeHour4k = estimateExportBytes(10_800_000, '4k30');
    // 按十进制 GB 口径（文档 3 小时 4K 约 20–50GB）
    expect(threeHour4k / 1e9).toBeGreaterThan(40);
    expect(threeHour4k / 1e9).toBeLessThan(43);
  });

  it('1080p 所需 = max(20GB, 成片×1.5)；4K = max(40GB, 成片×1.3)', () => {
    expect(requiredSpaceBytes(1 * GB, '1080p')).toBe(20 * GB);
    expect(requiredSpaceBytes(20 * GB, '1080p')).toBe(30 * GB);
    expect(requiredSpaceBytes(1 * GB, '4k30')).toBe(40 * GB);
    expect(requiredSpaceBytes(50 * GB, '4k30')).toBe(65 * GB);
  });

  it('1080p 空间不足阻止；刚好 20GB 允许', () => {
    const blocked = assessExportSpace({ durationMs: 60_000, presetId: '1080p', freeBytes: 19 * GB });
    expect(blocked.allowed).toBe(false);
    expect(blocked.canUse1080p).toBe(false);

    const allowed = assessExportSpace({ durationMs: 60_000, presetId: '1080p', freeBytes: 20 * GB });
    expect(allowed.allowed).toBe(true);
  });

  it('长项目与 4K 提示包含耗时、成片/临时磁盘口径（M5）', () => {
    const long1080 = assessExportSpace({
      durationMs: 3 * 60 * 60 * 1000,
      presetId: '1080p',
      freeBytes: 100 * GB,
    });
    expect(long1080.warnings.join()).toContain('9–13GB');
    expect(long1080.warnings.join()).toContain('随时长增长');

    const fourK = assessExportSpace({
      durationMs: 3 * 60 * 60 * 1000,
      presetId: '4k30',
      freeBytes: 100 * GB,
    });
    expect(fourK.warnings.join()).toContain('20–50GB');
    expect(fourK.warnings.join()).toContain('40–65GB');
    expect(fourK.warnings.join()).toContain('6–10 小时');
    expect(fourK.warnings.join()).toContain('2–4GB');
  });

  it('4K 不足阻止但允许改用 1080p；FAT32 与不同卷阻止', () => {    const low = assessExportSpace({ durationMs: 3_600_000, presetId: '4k30', freeBytes: 30 * GB });
    expect(low.allowed).toBe(false);
    expect(low.canUse1080p).toBe(true);

    const fat = assessExportSpace({
      durationMs: 60_000,
      presetId: '1080p',
      freeBytes: 30 * GB,
      fsType: 'vfat',
    });
    expect(fat.allowed).toBe(false);
    expect(fat.reasons.join()).toContain('FAT32');

    const crossVolume = assessExportSpace({
      durationMs: 60_000,
      presetId: '1080p',
      freeBytes: 30 * GB,
      sameVolume: false,
    });
    expect(crossVolume.allowed).toBe(false);
  });

  it('180 分钟上限阻止；4K 耗时区间为 2–3.33 倍时长', () => {
    const over = assessExportSpace({ durationMs: 181 * 60_000, presetId: '1080p', freeBytes: 100 * GB });
    expect(over.allowed).toBe(false);

    const estimate = estimateExportTimeMs(10_800_000, '4k30');
    expect(estimate).toEqual({ minMs: 21_600_000, maxMs: 36_000_000 });
    expect(estimateExportTimeMs(1000, '1080p')).toBeNull();
  });

  it('1080p 源导 4K 放大提示与文件名安全化', () => {
    const project = createEmptyProject('4K');
    const withAsset: ProjectFile = {
      ...project,
      media: [
        {
          id: 'm1',
          path: '/tmp/a.mp4',
          fileName: 'a.mp4',
          kind: 'video',
          durationMs: 1000,
          sizeBytes: 1,
          mtimeMs: 0,
          width: 1920,
          height: 1080,
        },
      ],
      videoClips: [{ id: 'v1', assetId: 'm1', sourceInMs: 0, sourceOutMs: 1000, volume: 1, fadeInMs: 0, fadeOutMs: 0 }],
    };
    expect(hasUpscaleSource(withAsset)).toBe(true);
    expect(sanitizeFileName('a/b:c*?.mp4')).toBe('a-b-c--.mp4');
  });
});
