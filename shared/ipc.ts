import type { ExportPresetId } from './constants';
import type { MediaAsset, ProjectFile } from './types';
import type { SpaceAssessment } from './export';

/**
 * 主进程 ↔ 渲染进程的 IPC 契约（typed IPC 的唯一来源）。
 * preload 通过 contextBridge 暴露 window.qingjian，渲染进程只依赖本文件的类型。
 */

/** IPC 通道名（集中管理，避免字符串散落） */
export const IPC_CHANNELS = {
  getAppInfo: 'app:get-info',
  projectSave: 'project:save',
  projectLoad: 'project:load',
  projectList: 'project:list',
  projectDelete: 'project:delete',
  mediaImport: 'media:import',
  mediaRelocate: 'media:relocate',
  mediaCheckMissing: 'media:check-missing',
  mediaPoster: 'media:poster',
  previewStatuses: 'preview:statuses',
  previewGenerate: 'preview:generate',
  previewCancel: 'preview:cancel',
  previewDelete: 'preview:delete',
  previewList: 'preview:list',
  previewEvent: 'preview:event',
  exportPrecheck: 'export:precheck',
  exportChooseTarget: 'export:choose-target',
  exportStart: 'export:start',
  exportCancel: 'export:cancel',
  exportReveal: 'export:reveal',
  exportEvent: 'export:event',
  exportStatus: 'export:status',
  srtSave: 'srt:save',
} as const;

/** 字幕字体检测结果（ASS 与预览共用字体名） */
export interface SubtitleFontStatus {
  /** 期望字体 */
  requested: string;
  /** 实际写入 ASS 的字体族 */
  resolved: string;
  /** 期望字体是否精确可用 */
  available: boolean;
  /** 是否已回退到其他字体 */
  fallback: boolean;
  /** 回退字体是否声明支持中文（fontconfig lang 检测） */
  cjkSupported: boolean;
  /** 面向用户的说明 */
  message: string;
}

/** 应用与运行环境信息（设置页展示，用于验证主进程/preload 链路） */
export interface AppInfo {
  appName: string;
  version: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  /** 用户数据目录（项目、设置、日志） */
  userDataPath: string;
  /** 本地模型目录（首次使用下载，M3 接入） */
  modelsPath: string;
  /** 缓存目录（缩略图/波形/预览副本） */
  cachePath: string;
  /** ffprobe 是否可用（M1 导入/探测依赖） */
  ffprobeAvailable: boolean;
  /** 字幕字体可用性（ASS 烧录依赖） */
  subtitleFont: SubtitleFontStatus;
}

/** 首页项目卡片摘要 */
export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** 项目总时长（视频/音频/字幕末端最大值） */
  durationMs: number;
  videoClipCount: number;
  audioClipCount: number;
  /** 是否存在上一版备份（.qjproj.bak） */
  hasBackup: boolean;
}

/** 保存结果：备份只在覆盖已有文件时生成 */
export interface SaveProjectResult {
  savedAt: string;
  backupCreated: boolean;
}

/** 加载结果：缩略图/波形以 app-media:// 地址返回，渲染进程直接用作 img/video 源 */
export interface LoadProjectResult {
  project: ProjectFile;
  /** 主文件损坏时回退到备份 */
  restoredFromBackup: boolean;
  thumbnails: Record<string, string>;
  waveforms: Record<string, string>;
}

/** 单个文件被拒绝导入的原因（MED-01：不崩溃，其余文件继续导入） */
export interface RejectedImport {
  fileName: string;
  reason: string;
}

/** 导入结果：合法素材 + 拒绝列表 */
export interface ImportMediaResult {
  assets: MediaAsset[];
  thumbnails: Record<string, string>;
  waveforms: Record<string, string>;
  rejected: RejectedImport[];
}

/** 缺失素材路径检查的入参 */
export interface AssetPathRef {
  id: string;
  path: string;
}

/** 素材重新定位结果 */
export interface RelocateResult {
  asset: MediaAsset;
  thumbnail?: string;
  waveform?: string;
}

/**
 * H.265 4K 8bit 源的 1080p H.264 预览副本状态（MED-08 / PRV-02）。
 * 预览副本是 V1 唯一代理例外：只服务预览，导出始终读原片。
 */
export type PreviewCopyState = 'missing' | 'generating' | 'ready' | 'failed';

export interface PreviewCopyStatus {
  assetId: string;
  state: PreviewCopyState;
  /** 生成进度 0–100 */
  progress: number;
  /** app-media:// 地址（仅 ready 时返回） */
  url?: string;
  sizeBytes?: number;
  error?: string;
}

/** 设置页缓存管理条目（含重建所需信息） */
export interface PreviewCopyEntry {
  assetId: string;
  fileName: string;
  sourcePath: string;
  durationMs: number;
  sizeBytes: number;
  updatedAt: string;
  state: PreviewCopyState;
  url?: string;
}

export interface GeneratePreviewInput {
  assetId: string;
  sourcePath: string;
  fileName: string;
  durationMs: number;
}

/** 主进程 → 渲染进程的进度事件 */
export interface PreviewProgressEvent {
  assetId: string;
  state: PreviewCopyState;
  progress: number;
  sizeBytes?: number;
  error?: string;
  url?: string;
}

/** 首帧 poster 请求（长 GOP seek 占位，MED-06） */
export interface PosterRequest {
  assetId: string;
  sourcePath: string;
  /** 源时间（ms），按秒缓存 */
  timeMs: number;
}

export interface PosterResult {
  url: string;
  cacheHit: boolean;
  /** 生成耗时（ms），供性能日志使用 */
  generatedMs: number;
}

/** 导出阶段（准备/合成/封装） */
export type ExportStage = 'preparing' | 'rendering' | 'finalizing';

/** 导出进度事件（主进程 → 渲染进程） */
export interface ExportProgressEvent {
  jobId: string;
  stage: ExportStage;
  /** 0–100 */
  progress: number;
  outTimeMs: number;
  /** FFmpeg 输出的实时倍率 */
  speed?: number;
  /** 预计剩余（ms，未知为 null） */
  etaMs?: number | null;
  outputPath: string;
  sizeBytes?: number;
  /** 输出实际时长（完成后 ffprobe 校验） */
  durationMs?: number;
  error?: string;
  done?: boolean;
  canceled?: boolean;
}

export interface ExportPrecheckInput {
  durationMs: number;
  presetId: ExportPresetId;
  /** 目标文件所在目录；缺省用系统下载目录 */
  targetDir?: string;
  /** 时间线是否含 1080p 源（4K 放大提示） */
  hasUpscaleSource?: boolean;
}

export interface ExportPrecheckResult extends SpaceAssessment {
  targetDir: string;
  fsType?: string;
  /** 临时文件（ASS/.part）与目标同卷 */
  sameVolume: boolean;
  estimatedTimeMs: { minMs: number; maxMs: number } | null;
  upscaleWarning: boolean;
  /** 字幕字体检测结果（缺失时提示回退） */
  subtitleFont: SubtitleFontStatus;
}

/** 导出任务全局状态（供离开导出页后的侧栏入口恢复） */
export interface ExportRuntimeStatus {
  /** 是否有导出任务正在运行 */
  active: boolean;
  /** 最近一次导出事件（含进度/完成/失败/取消） */
  lastEvent: ExportProgressEvent | null;
}

export interface ExportStartRequest {
  project: ProjectFile;
  presetId: ExportPresetId;
  burnSubtitles: boolean;
  outputPath: string;
}

export interface ExportStartResult {
  jobId: string;
  outputPath: string;
}

/** preload 暴露给渲染进程的 API */
export interface QingJianApi {
  getAppInfo(): Promise<AppInfo>;
  /** 生成 app-media:// 地址（支持 HTTP 206 Range，替代 file:// 直读） */
  toAppMediaUrl(absolutePath: string): string;
  saveProject(project: ProjectFile): Promise<SaveProjectResult>;
  loadProject(id: string, useBackup?: boolean): Promise<LoadProjectResult>;
  listProjects(): Promise<ProjectSummary[]>;
  deleteProject(id: string): Promise<void>;
  /** 打开系统文件选择框并逐个探测导入 */
  importMedia(): Promise<ImportMediaResult>;
  /** 重新选择缺失素材的文件 */
  relocateMedia(assetId: string): Promise<RelocateResult | null>;
  /** 返回仍然缺失的素材 id 列表 */
  checkMissingAssets(refs: AssetPathRef[]): Promise<string[]>;
  /** 获取指定素材的预览副本状态 */
  getPreviewStatuses(assetIds: string[]): Promise<PreviewCopyStatus[]>;
  /** 开始生成（或重建）1080p H.264 预览副本 */
  generatePreview(input: GeneratePreviewInput): Promise<PreviewCopyStatus>;
  /** 取消正在进行的预览副本生成 */
  cancelPreview(assetId: string): Promise<void>;
  /** 删除预览副本（不影响原片与项目） */
  deletePreview(assetId: string): Promise<void>;
  /** 设置页：列出全部预览副本缓存 */
  listPreviewCopies(): Promise<PreviewCopyEntry[]>;
  /** 订阅预览副本进度事件，返回取消订阅函数 */
  onPreviewEvent(callback: (event: PreviewProgressEvent) => void): () => void;
  /** 取指定源时间的首帧 poster（长 GOP seek 占位） */
  getPoster(request: PosterRequest): Promise<PosterResult>;
  /** 导出前空间/文件系统预检 */
  precheckExport(input: ExportPrecheckInput): Promise<ExportPrecheckResult>;
  /** 选择导出目标文件（系统保存对话框） */
  chooseExportTarget(input: { defaultName: string }): Promise<{ canceled: boolean; path?: string }>;
  /** 开始导出（单次 filter_complex 直写 .part） */
  startExport(request: ExportStartRequest): Promise<ExportStartResult>;
  cancelExport(jobId: string): Promise<void>;
  /** 在系统文件管理器中显示成片 */
  revealExport(path: string): Promise<void>;
  /** 订阅导出进度事件，返回取消订阅函数 */
  onExportEvent(callback: (event: ExportProgressEvent) => void): () => void;
  /** 查询当前/最近一次导出状态（离开导出页后仍可恢复进度） */
  getExportStatus(): Promise<ExportRuntimeStatus>;
  /** SRT 保存对话框（UTF-8） */
  saveSrt(content: string, defaultName: string): Promise<{ saved: boolean; path?: string }>;
}

/** app-media:// 自定义协议名 */
export const APP_MEDIA_SCHEME = 'app-media';

/**
 * 绝对路径 → app-media:// 地址。
 * 用 query 传路径，避免 Windows 盘符/中文路径在 host 段被二次编码。
 */
export function toAppMediaUrl(absolutePath: string): string {
  return `${APP_MEDIA_SCHEME}://local/?path=${encodeURIComponent(absolutePath)}`;
}

/** app-media:// 地址 → 绝对路径；非法地址返回 null */
export function parseAppMediaPath(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== `${APP_MEDIA_SCHEME}:`) return null;
    const path = url.searchParams.get('path');
    return path && path.length > 0 ? path : null;
  } catch {
    return null;
  }
}
