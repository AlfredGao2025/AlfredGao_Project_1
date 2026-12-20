/**
 * 轻剪 V1 项目数据模型（.qjproj）
 *
 * 口径来源：《02-MVP范围与版本路线图》§1 与评审报告 §3.3“数据模型（建议）”。
 * M0 只定义 Schema 与最小纯函数，不含编辑操作、撤销/重做（V1 明确不做）。
 *
 * 时间单位：整数毫秒（ms）。评审报告 §3.1 已明确 V1 放弃 90kHz tick，
 * 片段边界按 1/30s 帧对齐（见 shared/time.ts 的 snapMsToFrame）。
 */

/** 字幕位置：底部 / 顶部 / 居中（D7 只允许这三种） */
export type SubtitlePosition = 'bottom' | 'top' | 'center';

/** 项目级字幕样式（不做字体导入、逐字动画） */
export interface SubtitleStyle {
  /** 字号（1080p 基准，36–72） */
  fontSize: number;
  /** 文字颜色（#RRGGBB） */
  color: string;
  /** 描边颜色（#RRGGBB） */
  outlineColor: string;
  /** 描边宽度（0–6 px @1080p） */
  outlineWidth: number;
  position: SubtitlePosition;
  /** 背景条开关 */
  backgroundBar: boolean;
}

/** 素材类型：V1 只支持视频/音频，不做图片导入 */
export type MediaKind = 'video' | 'audio';

/** 已导入素材（探测结果由 ffprobe 在 M1 填充，导入只做 ffprobe + size/mtime） */
export interface MediaAsset {
  id: string;
  /** 绝对路径（个人本机使用，不做跨机器迁移） */
  path: string;
  fileName: string;
  kind: MediaKind;
  durationMs: number;
  sizeBytes: number;
  mtimeMs: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
  /** 位深：8 / 10，>8 在 MED-07 被拒绝 */
  bitDepth?: number;
  /** HDR 源：V1 拒绝导入 */
  hdr?: boolean;
  /** H.265 4K 8bit 源需要生成 1080p H.264 预览副本（V1 唯一代理例外） */
  needsPreviewCopy?: boolean;
  /** 源码率（bit/s），用于 10GB 时长估算提示 */
  bitrateBps?: number;
  /** 是否含音频流（决定 V1 原声与波形） */
  hasAudio?: boolean;
  /** 导入时的兼容性提示（60fps→30fps、4K 降采样、预览副本等） */
  note?: string;
}

/** 视频轨片段：数组顺序即时间线顺序，V1 无空隙 */
export interface VideoClip {
  id: string;
  assetId: string;
  /** 源入点（ms），左裁剪改这里 */
  sourceInMs: number;
  /** 源出点（ms），右裁剪改这里 */
  sourceOutMs: number;
  /** 音量 0–2（0–200%） */
  volume: number;
  fadeInMs: number;
  fadeOutMs: number;
}

/** 音频轨片段：A1 自由起点、不重叠、不循环 */
export interface AudioClip {
  id: string;
  assetId: string;
  /** 时间线起点（ms），起点前静音 */
  startMs: number;
  sourceInMs: number;
  sourceOutMs: number;
  volume: number;
  fadeInMs: number;
  fadeOutMs: number;
}

/** 字幕（S1，不重叠） */
export interface Subtitle {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  /** 源语言：zh / en / ja */
  lang: string;
  /** 是否已翻译（M3/M4 智能字幕使用；译文写入 text，原文保留在 sourceText） */
  translated?: boolean;
  /** 翻译前的原文（智能字幕翻译后保留，用于校对与重新翻译） */
  sourceText?: string;
  /** 翻译前的源语言（翻译后 lang 变为 zh，单条重译需要它） */
  sourceLang?: string;
  /** 翻译失败标记：保留原文，可在翻译面板重试 */
  translationFailed?: boolean;
}

/** 画布/导出规格 */
export interface VideoSpec {
  width: number;
  height: number;
  fps: number;
}

/** 项目文件根结构（UTF-8 + schemaVersion） */
export interface ProjectFile {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** 预览/项目画布：固定 1920×1080 / 30fps */
  canvas: VideoSpec;
  /** 导出规格：1080p 默认，可切 4K30 */
  export: VideoSpec;
  media: MediaAsset[];
  videoClips: VideoClip[];
  audioClips: AudioClip[];
  subtitles: Subtitle[];
  subtitleStyle: SubtitleStyle;
}
