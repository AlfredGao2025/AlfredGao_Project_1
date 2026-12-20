import { describe, expect, it } from 'vitest';
import { LIMITS } from '../shared/constants';
import { createEmptyProject } from '../shared/project';
import { snapMsToFrame } from '../shared/time';
import {
  addAudioClip,
  appendVideoClip,
  audioClipSpans,
  clampFadeMs,
  MIN_CLIP_MS,
  moveAudioClip,
  moveVideoClip,
  moveVideoClipToIndex,
  removeAsset,
  rippleDeleteClip,
  splitClipsAt,
  trimAudioClip,
  trimVideoClip,
  updateClipAudio,
  videoClipSpans,
} from '../shared/timeline';
import type { MediaAsset, ProjectFile } from '../shared/types';

/** 构造测试素材：默认 10 秒 1080p H.264 */
function asset(id: string, kind: 'video' | 'audio', durationMs = 10_000): MediaAsset {
  return {
    id,
    path: `/tmp/${id}.${kind === 'video' ? 'mp4' : 'mp3'}`,
    fileName: `${id}.${kind === 'video' ? 'mp4' : 'mp3'}`,
    kind,
    durationMs,
    sizeBytes: 1024 * 1024,
    mtimeMs: 0,
    codec: kind === 'video' ? 'h264' : 'mp3',
  };
}

function projectWithMedia(): ProjectFile {
  const project = createEmptyProject('时间线测试');
  return { ...project, media: [asset('v1', 'video'), asset('a1', 'audio')] };
}

function addVideo(project: ProjectFile, sourceInMs = 0, sourceOutMs = 5000) {
  const result = appendVideoClip(project, project.media[0], { sourceInMs, sourceOutMs });
  if (!result.ok) throw new Error(result.error);
  return result.project;
}

describe('V1 入轨与无空隙', () => {
  it('视频自动紧凑追加到轨尾，首片段从 0 开始', () => {
    let project = projectWithMedia();
    project = addVideo(project, 1000, 4000);
    project = addVideo(project, 0, 3000);

    const spans = videoClipSpans(project);
    expect(spans.map((span) => [span.startMs, span.endMs])).toEqual([
      [0, 3000],
      [3000, 6000],
    ]);
  });

  it('拒绝音频素材进入 V1', () => {
    const project = projectWithMedia();
    const result = appendVideoClip(project, project.media[1]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('A1');
  });

  it('不足 1 帧的片段被拒绝', () => {
    const project = projectWithMedia();
    const result = appendVideoClip(project, project.media[0], { sourceInMs: 0, sourceOutMs: 10 });
    expect(result.ok).toBe(false);
  });

  it('超过 180 分钟时阻止入轨', () => {
    const long = asset('long', 'video', LIMITS.maxProjectMs + 1000);
    const project: ProjectFile = { ...createEmptyProject('上限'), media: [long] };
    const result = appendVideoClip(project, long);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('180 分钟');
  });
});

describe('A1 入轨与不重叠', () => {
  it('播放头空闲时按播放头落位，被占用则追加到轨尾', () => {
    let project = projectWithMedia();
    const first = addAudioClip(project, project.media[1], 2000);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    project = first.project;
    expect(project.audioClips[0].startMs).toBe(snapMsToFrame(2000));
    expect(audioClipSpans(project)[0]).toMatchObject({ startMs: 2000, endMs: 12_000 });

    const second = addAudioClip(project, project.media[1], 3000);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.project.audioClips[1].startMs).toBe(12_000);
  });

  it('拒绝视频素材进入 A1', () => {
    const project = projectWithMedia();
    const result = addAudioClip(project, project.media[0], 0);
    expect(result.ok).toBe(false);
  });
});

describe('波纹裁剪', () => {
  it('V1 左裁剪后后续片段自动前移，仍无空隙', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 5000);
    project = addVideo(project, 0, 5000);
    const firstId = project.videoClips[0].id;

    // 裁掉开头 2 秒（delta 为正 = 向内收缩）
    const result = trimVideoClip(project, firstId, 'start', 2000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const spans = videoClipSpans(result.project);
    expect(spans[0]).toMatchObject({ startMs: 0, endMs: 3000 });
    expect(spans[1]).toMatchObject({ startMs: 3000, endMs: 8000 });
  });

  it('V1 左裁剪不能短于 1 帧，也不能超出素材出点', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 5000);
    const clipId = project.videoClips[0].id;

    const shrink = trimVideoClip(project, clipId, 'start', 5000);
    expect(shrink.ok).toBe(true);
    if (shrink.ok) {
      const clip = shrink.project.videoClips[0];
      expect(clip.sourceOutMs - clip.sourceInMs).toBeGreaterThanOrEqual(MIN_CLIP_MS);
    }

    const extend = trimVideoClip(project, clipId, 'start', -1000);
    expect(extend.ok).toBe(true);
    if (extend.ok) expect(extend.project.videoClips[0].sourceInMs).toBe(0);
  });

  it('A1 左裁剪裁掉开头时起点跟随源入点一起前移', () => {
    const project: ProjectFile = {
      ...projectWithMedia(),
      audioClips: [
        {
          id: 'a-clip',
          assetId: 'a1',
          startMs: 2000,
          sourceInMs: 2000,
          sourceOutMs: 12_000,
          volume: 1,
          fadeInMs: 0,
          fadeOutMs: 0,
        },
      ],
    };

    const result = trimAudioClip(project, 'a-clip', 'start', 1000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.audioClips[0]).toMatchObject({ startMs: 3000, sourceInMs: 3000 });
  });

  it('A1 右裁剪与他人重叠时回退', () => {
    const base = projectWithMedia();
    const audio = (id: string, startMs: number, sourceOutMs: number) => ({
      id,
      assetId: 'a1',
      startMs,
      sourceInMs: 0,
      sourceOutMs,
      volume: 1,
      fadeInMs: 0,
      fadeOutMs: 0,
    });
    const project: ProjectFile = {
      ...base,
      audioClips: [audio('a-first', 0, 4000), audio('a-second', 4000, 10_000)],
    };

    // 扩张右边界 2 秒（delta 为负）会压到后一个片段
    const result = trimAudioClip(project, 'a-first', 'end', -2000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('重叠');
  });
});

describe('分割', () => {
  it('播放头处分割 V1，右段 sourceIn 同步，总时长不变', () => {
    let project = projectWithMedia();
    project = addVideo(project, 1000, 7000); // 6 秒，源 1s–7s
    const result = splitClipsAt(project, 2000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.videoClips).toHaveLength(2);
    const [left, right] = result.project.videoClips;
    expect(left.sourceOutMs).toBe(3000);
    expect(right.sourceInMs).toBe(3000);
    expect(videoClipSpans(result.project).map((span) => [span.startMs, span.endMs])).toEqual([
      [0, 2000],
      [2000, 6000],
    ]);
  });

  it('分割 A1 时右段起点等于播放头', () => {
    let project = projectWithMedia();
    const added = addAudioClip(project, project.media[1], 3000);
    if (!added.ok) throw new Error(added.error);
    project = added.project;

    const result = splitClipsAt(project, 6000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.audioClips).toHaveLength(2);
    expect(result.project.audioClips[1].startMs).toBe(6000);
  });

  it('播放头距片段两端不足 1 帧时提示', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 5000);
    const result = splitClipsAt(project, 0);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('1 帧');
  });

  it('指定选中片段时只切该片段', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 5000);
    project = addVideo(project, 0, 5000);
    const selection = { kind: 'video' as const, id: project.videoClips[1].id };
    const result = splitClipsAt(project, 7500, selection);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.videoClips).toHaveLength(3);
    expect(result.project.videoClips[0].id).toBe(project.videoClips[0].id);
  });
});

describe('波纹删除与重排', () => {
  it('V1 删除后后续片段前移该片段时长', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 3000);
    project = addVideo(project, 0, 5000);
    const firstId = project.videoClips[0].id;

    const result = rippleDeleteClip(project, { kind: 'video', id: firstId });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.videoClips).toHaveLength(1);
    expect(videoClipSpans(result.project)[0]).toMatchObject({ startMs: 0, endMs: 5000 });
  });

  it('A1 删除后同轨后续片段前移', () => {
    let project = projectWithMedia();
    const first = addAudioClip(project, project.media[1], 0);
    if (!first.ok) throw new Error(first.error);
    const second = addAudioClip(first.project, project.media[1], 20_000);
    if (!second.ok) throw new Error(second.error);
    project = second.project;

    const result = rippleDeleteClip(project, { kind: 'audio', id: project.audioClips[0].id });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.audioClips).toHaveLength(1);
    expect(result.project.audioClips[0].startMs).toBe(10_000);
  });

  it('拖拽重排按目标下标插入且保持紧凑', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 2000);
    project = addVideo(project, 0, 4000);
    project = addVideo(project, 0, 6000);
    const lastId = project.videoClips[2].id;

    const result = moveVideoClipToIndex(project, lastId, 0);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.videoClips[0].id).toBe(lastId);
    expect(videoClipSpans(result.project).map((span) => span.endMs)).toEqual([6000, 8000, 12000]);
  });

  it('V1 前移/后移与相邻片段交换顺序', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 3000);
    project = addVideo(project, 0, 5000);
    const secondId = project.videoClips[1].id;

    const moved = moveVideoClip(project, secondId, -1);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.project.videoClips[0].id).toBe(secondId);
    expect(videoClipSpans(moved.project).map((span) => span.endMs)).toEqual([5000, 8000]);

    const edge = moveVideoClip(moved.project, secondId, -1);
    expect(edge.ok).toBe(false);
  });
});

describe('A1 自由移动', () => {
  it('允许空隙，但落点重叠时回退', () => {
    let project = projectWithMedia();
    const first = addAudioClip(project, project.media[1], 0);
    if (!first.ok) throw new Error(first.error);
    project = first.project;
    const clipId = project.audioClips[0].id;

    const moved = moveAudioClip(project, clipId, 5000);
    expect(moved.ok).toBe(true);
    if (moved.ok) expect(moved.project.audioClips[0].startMs).toBe(5000);

    // 自身移动后与另一个片段重叠
    const second = addAudioClip(moved.ok ? moved.project : project, project.media[1], 20_000);
    if (!second.ok) throw new Error(second.error);
    const overlap = moveAudioClip(second.project, clipId, 18_000);
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.error).toContain('重叠');
  });
});

describe('音量与淡入淡出', () => {
  it('音量夹紧 0–200%，淡化不超过 5s 与片段一半', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 4000);
    const clipId = project.videoClips[0].id;

    const result = updateClipAudio(project, { kind: 'video', id: clipId }, {
      volume: 5,
      fadeInMs: 9000,
      fadeOutMs: -100,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.videoClips[0]).toMatchObject({
      volume: 2,
      fadeInMs: 2000,
      fadeOutMs: 0,
    });
  });

  it('clampFadeMs 边界（0.5s 片段只允许 0.25s）', () => {
    expect(clampFadeMs(3000, 500)).toBe(250);
    expect(clampFadeMs(9000, 20_000)).toBe(5000);
  });
});

describe('素材移除', () => {
  it('移除素材同时清理引用片段并保持 A1 不重叠', () => {
    let project = projectWithMedia();
    project = addVideo(project, 0, 3000);
    const withAudio = addAudioClip(project, project.media[1], 1000);
    if (!withAudio.ok) throw new Error(withAudio.error);
    project = withAudio.project;

    const result = removeAsset(project, 'a1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.media.map((item) => item.id)).toEqual(['v1']);
    expect(result.project.audioClips).toHaveLength(0);
    expect(result.project.videoClips).toHaveLength(1);
  });
});
