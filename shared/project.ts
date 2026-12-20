import { CANVAS, DEFAULT_SUBTITLE_STYLE, LIMITS } from './constants';
import type { AudioClip, ProjectFile, VideoClip } from './types';

/**
 * 项目层最小纯函数（M0）
 * 编辑操作（入轨/裁剪/分割/波纹删除）属 M1 DATA-03/TL-02，本文件先提供
 * 创建空项目、时长计算与上限判定，供后续时间线与导出复用。
 */

export const PROJECT_SCHEMA_VERSION = 1;

/** 生成简单唯一 ID（无需加密强度，仅项目内区分） */
export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/** 片段在时间线上的时长（不涉及变速，V1 不做变速） */
export function clipDurationMs(clip: Pick<VideoClip | AudioClip, 'sourceInMs' | 'sourceOutMs'>): number {
  return Math.max(0, clip.sourceOutMs - clip.sourceInMs);
}

/** 视频轨总时长：V1 顺序紧凑、无空隙，等于各片段时长之和 */
export function videoTrackDurationMs(project: ProjectFile): number {
  return project.videoClips.reduce((sum, clip) => sum + clipDurationMs(clip), 0);
}

/** 项目总时长：视频轨、音频轨、字幕三者末端取最大值 */
export function projectDurationMs(project: ProjectFile): number {
  const videoEnd = videoTrackDurationMs(project);
  const audioEnd = project.audioClips.reduce(
    (end, clip) => Math.max(end, clip.startMs + clipDurationMs(clip)),
    0,
  );
  const subtitleEnd = project.subtitles.reduce((end, item) => Math.max(end, item.endMs), 0);
  return Math.max(videoEnd, audioEnd, subtitleEnd);
}

/** 是否超过单项目 180 分钟上限 */
export function exceedsProjectLimit(project: ProjectFile): boolean {
  return projectDurationMs(project) > LIMITS.maxProjectMs;
}

/** 是否属于长项目（>30 分钟，需提示导出耗时/磁盘/字幕处理时间） */
export function isLongProject(durationMs: number): boolean {
  return durationMs > LIMITS.longProjectHintMs;
}

/** 新建空项目：画布固定 1080p/30fps，导出默认 1080p */
export function createEmptyProject(name: string, now: Date = new Date()): ProjectFile {
  const timestamp = now.toISOString();
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: createId('prj'),
    name: name.trim() || '未命名项目',
    createdAt: timestamp,
    updatedAt: timestamp,
    canvas: { ...CANVAS },
    export: { width: 1920, height: 1080, fps: 30 },
    media: [],
    videoClips: [],
    audioClips: [],
    subtitles: [],
    subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
  };
}
