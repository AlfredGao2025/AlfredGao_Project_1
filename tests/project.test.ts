import { describe, expect, it } from 'vitest';
import { CANVAS, LIMITS } from '../shared/constants';
import {
  clipDurationMs,
  createEmptyProject,
  exceedsProjectLimit,
  isLongProject,
  projectDurationMs,
  videoTrackDurationMs,
} from '../shared/project';
import type { ProjectFile } from '../shared/types';

function withClips(base: ProjectFile, patches: Partial<ProjectFile>): ProjectFile {
  return { ...base, ...patches };
}

describe('新建空项目', () => {
  it('固定 1080p/30fps 画布与 1080p 默认导出', () => {
    const project = createEmptyProject('  家庭旅行  ');
    expect(project.schemaVersion).toBe(1);
    expect(project.name).toBe('家庭旅行');
    expect(project.canvas).toEqual(CANVAS);
    expect(project.export).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(project.media).toEqual([]);
    expect(project.videoClips).toEqual([]);
    expect(project.audioClips).toEqual([]);
    expect(project.subtitles).toEqual([]);
    expect(project.subtitleStyle.fontSize).toBe(48);
    expect(project.subtitleStyle.position).toBe('bottom');
  });

  it('空名称回退为“未命名项目”', () => {
    expect(createEmptyProject('   ').name).toBe('未命名项目');
  });
});

describe('项目时长计算', () => {
  const base = createEmptyProject('时长测试');

  it('视频轨按 sourceIn/sourceOut 求和', () => {
    const project = withClips(base, {
      videoClips: [
        { id: 'v1', assetId: 'a1', sourceInMs: 1000, sourceOutMs: 6000, volume: 1, fadeInMs: 0, fadeOutMs: 0 },
        { id: 'v2', assetId: 'a1', sourceInMs: 8000, sourceOutMs: 11000, volume: 1, fadeInMs: 0, fadeOutMs: 0 },
      ],
    });
    expect(videoTrackDurationMs(project)).toBe(8000);
    expect(projectDurationMs(project)).toBe(8000);
  });

  it('音频自由起点与字幕末端参与总时长', () => {
    const project = withClips(base, {
      videoClips: [
        { id: 'v1', assetId: 'a1', sourceInMs: 0, sourceOutMs: 5000, volume: 1, fadeInMs: 0, fadeOutMs: 0 },
      ],
      audioClips: [
        {
          id: 'a1',
          assetId: 'a2',
          startMs: 10_000,
          sourceInMs: 0,
          sourceOutMs: 2000,
          volume: 0.4,
          fadeInMs: 0,
          fadeOutMs: 0,
        },
      ],
      subtitles: [{ id: 's1', startMs: 0, endMs: 15_000, text: '测试字幕', lang: 'zh' }],
    });
    expect(projectDurationMs(project)).toBe(15_000);
  });

  it('clamp 负时长片段为 0', () => {
    expect(clipDurationMs({ sourceInMs: 5000, sourceOutMs: 4000 })).toBe(0);
  });
});

describe('上限与长项目判定', () => {
  it('180 分钟为上限，超出 1ms 即判定超限', () => {
    const base = createEmptyProject('上限测试');
    const atLimit = withClips(base, {
      videoClips: [
        {
          id: 'v1',
          assetId: 'a1',
          sourceInMs: 0,
          sourceOutMs: LIMITS.maxProjectMs,
          volume: 1,
          fadeInMs: 0,
          fadeOutMs: 0,
        },
      ],
    });
    expect(exceedsProjectLimit(atLimit)).toBe(false);

    const overLimit = withClips(atLimit, {
      videoClips: [{ ...atLimit.videoClips[0], sourceOutMs: LIMITS.maxProjectMs + 1 }],
    });
    expect(exceedsProjectLimit(overLimit)).toBe(true);
  });

  it('长项目提示阈值 30 分钟（不含 30 分钟整）', () => {
    expect(isLongProject(LIMITS.longProjectHintMs)).toBe(false);
    expect(isLongProject(LIMITS.longProjectHintMs + 1)).toBe(true);
  });
});
