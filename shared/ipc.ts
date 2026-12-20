import type { MediaAsset, ProjectFile } from './types';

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
} as const;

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
