import type { SubtitleStyle, VideoSpec } from './types';

/**
 * 全局常量：数值口径均来自 01/02/08 文档，改动前先对齐产品口径。
 */

/** 预览与项目画布：固定 16:9 / 30fps / 1920×1080（不提供原始分辨率切换） */
export const CANVAS: VideoSpec = { width: 1920, height: 1080, fps: 30 };

/** 导出仅两档：1080p（默认）与 4K30（可选），固定 16:9 / 30fps */
export const EXPORT_PRESETS = [
  { id: '1080p', label: '1080p', width: 1920, height: 1080, fps: 30, isDefault: true },
  { id: '4k30', label: '4K 30fps', width: 3840, height: 2160, fps: 30, isDefault: false },
] as const;

export type ExportPresetId = (typeof EXPORT_PRESETS)[number]['id'];

/** 默认导出档位：1080p */
export const DEFAULT_EXPORT_PRESET_ID: ExportPresetId = '1080p';

/** 文档口径上限：单项目 ≤180 分钟、单文件 ≤10GB */
export const LIMITS = {
  /** 单项目最大时长 180 分钟 */
  maxProjectMs: 180 * 60 * 1000,
  /** 单个素材文件最大 10GB */
  maxFileBytes: 10 * 1024 * 1024 * 1024,
  /** 长项目提示阈值：超过 30 分钟在导出/智能字幕处提示耗时与磁盘 */
  longProjectHintMs: 30 * 60 * 1000,
  /** 字幕字号范围（@1080p） */
  subtitleFontSizeMin: 36,
  subtitleFontSizeMax: 72,
  /** 字幕描边宽度范围（px @1080p） */
  subtitleOutlineMax: 6,
} as const;

/** 音频参数范围（AUD-01）：音量 0–200%，淡入/淡出 0–5s 且各自 ≤ 片段时长一半 */
export const AUDIO = {
  /** 最大音量倍率（200%） */
  maxVolume: 2,
  /** 单侧淡化最长 5 秒 */
  maxFadeMs: 5000,
} as const;

/** 支持导入的扩展名（MED-01：MP4/MOV/M4V 视频，MP3/WAV/M4A 音频） */
export const SUPPORTED_MEDIA_EXTENSIONS = [
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.webm',
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
] as const;

/** 默认项目级字幕样式：Noto Sans SC / 48px@1080p / 白字黑描边 3px / 底部 / 背景条开启 */
export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontSize: 48,
  color: '#FFFFFF',
  outlineColor: '#000000',
  outlineWidth: 3,
  position: 'bottom',
  backgroundBar: true,
};

/** 应用显示名 */
export const APP_NAME = '轻剪';
