import type { ExportPresetId } from './constants';
import type { MediaAsset, ProjectFile, Subtitle } from './types';
import type { SpaceAssessment } from './export';
import type { AsrLanguage, AsrSegment } from './asr';
import type { AsrTier, ModelState } from './models';
import type { TranslateLanguage, TranslationLineResult } from './translate';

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
  modelsList: 'models:list',
  modelDownload: 'models:download',
  modelCancel: 'models:cancel',
  modelDelete: 'models:delete',
  modelImport: 'models:import',
  modelRestoreBuiltin: 'models:restore-builtin',
  modelEvent: 'models:event',
  asrStart: 'asr:start',
  asrCancel: 'asr:cancel',
  asrStatus: 'asr:status',
  asrResult: 'asr:result',
  asrClear: 'asr:clear',
  asrEvent: 'asr:event',
  translateStart: 'translate:start',
  translateCancel: 'translate:cancel',
  translateStatus: 'translate:status',
  translateResult: 'translate:result',
  translateClear: 'translate:clear',
  translateEvent: 'translate:event',
  translateRetranslate: 'translate:retranslate',
  tasksList: 'tasks:list',
  tasksCancel: 'tasks:cancel',
  tasksDismiss: 'tasks:dismiss',
  tasksEvent: 'tasks:event',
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
  /** 项目总时长（进度分母与任务中心展示用） */
  totalMs?: number;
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

/** SRT 导出请求（SUB-04）：默认输出双语（原文 + 译文） */
export interface SrtSaveRequest {
  /** 待导出的字幕（主进程按开始时间排序后生成，不写样式） */
  subtitles: Subtitle[];
  defaultName: string;
  /** true（默认）= 原文 + 译文双语；false = 单语（当前文本） */
  bilingual?: boolean;
}

// ---------- M3 本地模型 / ASR / 翻译 ----------

/** 本地模型条目（设置页与智能字幕弹窗共用） */
export interface LocalModelInfo {
  id: string;
  kind: 'asr' | 'translate';
  tier?: AsrTier;
  label: string;
  version: string;
  fileName: string;
  approxLabel: string;
  approxBytes: number;
  required: boolean;
  /** 是否属于默认组合（ASR small + Opus-MT int8） */
  defaultSelected: boolean;
  state: ModelState;
  sizeBytes: number;
  partialBytes: number;
  message: string;
  /** 安装包内是否带有该模型（可“恢复内置”重建） */
  builtinAvailable: boolean;
}

/** 安装包内置模型（resources/models）在包内的可用性 */
export interface BuiltinModelState {
  id: string;
  fileName: string;
  /** 0 表示安装包内缺失或体积与构建时记录不符 */
  sizeBytes: number;
  sha256: string;
  upstream: string;
  license: string;
}

export interface ModelDiskState {
  ok: boolean;
  freeBytes: number;
  requiredBytes: number;
  suggestedBytes: number;
  message: string;
}

/** 内存提示：small（约 0.5GB）+ Opus（约 0.3GB）常驻串行，V1 不做 large-v3 */
export interface ModelMemoryState {
  totalBytes: number;
  freeBytes: number;
  /** 空闲内存是否满足 V1 默认组合（约 1GB） */
  adequate: boolean;
  message: string;
}

/** 模型仓库总览：状态、体积口径、引擎检测与下载源检测 */
export interface ModelOverview {
  modelsPath: string;
  models: LocalModelInfo[];
  defaultAsrTier: AsrTier;
  /** 默认组合体积提示（约 350–500MB，以 POC-03 manifest 为准） */
  totalHint: string;
  /** 本地/离线/不上传说明 */
  localNotice: string;
  /** V1 不提供 large/Qwen 的说明 */
  excludedNotice: string;
  /** whisper.cpp 可执行文件是否检测到 */
  asrEngineAvailable: boolean;
  /** Opus-MT 运行时是否检测到 */
  translateEngineAvailable: boolean;
  /** 真实引擎不可用时的内置演示引擎说明 */
  demoEngineNote: string;
  disk: ModelDiskState;
  /** 内存/常驻串行提示（TR-05） */
  memory: ModelMemoryState;
  /** 是否配置了模型下载源（QINGJIAN_MODEL_BASE_URL） */
  downloadSourceConfigured: boolean;
  downloadSourceNote: string;
  /** 安装包内置模型目录（resources/models） */
  builtinDir: string;
  /** 安装包内实际带上的内置模型合计体积（0 表示未内置） */
  builtinTotalBytes: number;
  builtinNotice: string;
  builtinModels: BuiltinModelState[];
}

export type ModelEventState = 'downloading' | 'verifying' | 'ready' | 'failed' | 'canceled';

export interface ModelProgressEvent {
  id: string;
  state: ModelEventState;
  /** 0–100 */
  progress: number;
  receivedBytes: number;
  totalBytes?: number;
  error?: string;
}

export interface AsrStartRequest {
  project: ProjectFile;
  tier: AsrTier;
  language: AsrLanguage;
  /** 真实引擎不可用时是否允许使用内置演示引擎（必须由用户显式确认） */
  allowDemo: boolean;
}

export type AsrEngineId = 'whisper' | 'demo';

export interface AsrStartResult {
  jobId: string;
  engine: AsrEngineId;
  chunkCount: number;
  /** 是否从已有检查点续跑 */
  resumed: boolean;
}

export type AsrStage = 'preparing' | 'extracting' | 'recognizing' | 'merging' | 'done';

export interface AsrProgressEvent {
  jobId: string;
  stage: AsrStage;
  /** 0–100 */
  progress: number;
  chunkIndex: number;
  chunkCount: number;
  /** 当前处理到第几个视频片段（1 起） */
  clipIndex?: number;
  clipCount?: number;
  outTimeMs: number;
  durationMs: number;
  /** 实时倍率（演示引擎不提供） */
  speed?: number;
  etaMs?: number | null;
  engine: AsrEngineId;
  message?: string;
  /** 耗时超出预估：提示“切换 base”，可继续等待或取消 */
  slowHint?: boolean;
  done?: boolean;
  canceled?: boolean;
  error?: string;
}

export interface AsrResult {
  jobId: string;
  projectId: string;
  engine: AsrEngineId;
  tier: AsrTier;
  language: AsrLanguage;
  /** 识别语言（auto 时由引擎检测；演示引擎固定 zh） */
  detectedLanguage: string;
  segments: AsrSegment[];
  chunkCount: number;
  completedChunks: number;
  status: 'running' | 'done' | 'canceled' | 'failed';
  updatedAt: string;
  error?: string;
}

export interface AsrRuntimeStatus {
  active: boolean;
  lastEvent: AsrProgressEvent | null;
  /** 当前项目的检查点摘要（有检查点即可续跑） */
  checkpoint: AsrResult | null;
}

export interface TranslationStartRequest {
  project: ProjectFile;
  language: TranslateLanguage;
  /** 真实引擎不可用时是否允许使用内置演示引擎（必须由用户显式确认） */
  allowDemo: boolean;
  /** 仅重试失败行（完成后可重试，不重跑已完成批） */
  retryFailed?: boolean;
}

export type TranslationEngineId = 'opus' | 'qwen' | 'demo';

export interface TranslationStartResult {
  jobId: string;
  engine: TranslationEngineId;
  /** 实际使用的模型（qwen: 3b/7b；opus: en/ja） */
  engineModel?: string;
  /** 引擎选择/回退原因 */
  engineReason?: string;
  lineCount: number;
  batchCount: number;
  resumed: boolean;
}

export type TranslationStage = 'preparing' | 'translating' | 'applying' | 'done';

export interface TranslationProgressEvent {
  jobId: string;
  stage: TranslationStage;
  /** 0–100 */
  progress: number;
  batchIndex: number;
  batchCount: number;
  lineCount: number;
  doneLines: number;
  /** 已尝试但未拿到译文的行数（真实失败，可重试） */
  failedLines: number;
  /** 未开始（含已取消）的行数，不计入失败 */
  notStartedLines: number;
  etaMs?: number | null;
  /** 翻译速度（行/秒，真实引擎或演示引擎按实际耗时统计） */
  speed?: number;
  /** 已用时（ms） */
  elapsedMs?: number;
  engine: TranslationEngineId;
  message?: string;
  done?: boolean;
  canceled?: boolean;
  error?: string;
}

export interface TranslationResult {
  jobId: string;
  projectId: string;
  engine: TranslationEngineId;
  /** 实际使用的模型（qwen: 3b/7b；opus: en/ja） */
  engineModel?: string;
  /** 引擎选择/回退原因（有回退时非空） */
  engineReason?: string;
  sourceLanguage: TranslateLanguage;
  targetLanguage: 'zh';
  status: 'running' | 'done' | 'canceled' | 'failed';
  lines: TranslationLineResult[];
  lineCount: number;
  failedCount: number;
  batchCount: number;
  completedBatches: number;
  updatedAt: string;
  error?: string;
}

export interface TranslationRuntimeStatus {
  active: boolean;
  lastEvent: TranslationProgressEvent | null;
  checkpoint: TranslationResult | null;
}

/** 单条重译（TR-04 / ASR-07）：原文只读，仅重新生成该条译文 */
export interface RetranslateSubtitleRequest {
  project: ProjectFile;
  subtitleId: string;
  /** 真实引擎不可用时是否允许演示引擎（仅当该条已是演示译文时由界面自动允许） */
  allowDemo: boolean;
}

export interface RetranslateSubtitleResult {
  subtitleId: string;
  /** 重新生成的译文 */
  text: string;
  /** 只读原文 */
  sourceText: string;
  engine: TranslationEngineId;
  /** 实际使用的模型（qwen: 3b/7b；opus: en/ja） */
  engineModel?: string;
}

// ---------- M5 统一任务中心（QA-06） ----------

/** 纳入统一任务管理器的长任务类型 */
export type TaskKind = 'export' | 'asr' | 'translate' | 'model-download' | 'preview-copy';

export type TaskState = 'running' | 'done' | 'failed' | 'canceled';

/**
 * 统一任务快照：把导出/识别/翻译/模型下载/预览副本的
 * 阶段、分片或批次、out_time、speed、进度与预计剩余收敛为同一形状。
 */
export interface TaskSnapshot {
  id: string;
  kind: TaskKind;
  label: string;
  state: TaskState;
  /** 阶段文案（准备/提取音频/识别中/合成中/封装中…） */
  stage?: string;
  /** 0–100 */
  progress: number;
  /** 分片/批次/片段等补充说明 */
  detail?: string;
  outTimeMs?: number;
  totalMs?: number;
  speed?: number;
  etaMs?: number | null;
  message?: string;
  error?: string;
  outputPath?: string;
  sizeBytes?: number;
  startedAt: string;
  updatedAt: string;
  /** 是否支持取消（运行中且实现了取消入口） */
  cancellable: boolean;
  /** 已发出取消请求，等待子进程退出 */
  canceling: boolean;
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
  /** SRT 保存对话框（UTF-8）：默认输出双语（原文 + 译文） */
  saveSrt(request: SrtSaveRequest): Promise<{ saved: boolean; path?: string }>;
  /** 本地模型仓库总览（状态/体积/引擎检测/磁盘） */
  listModels(): Promise<ModelOverview>;
  /** 下载指定模型（保留 .part 可续传；未配置下载源时给出可读错误） */
  downloadModel(id: string): Promise<void>;
  /** 取消模型下载（保留 .part） */
  cancelModelDownload(id: string): Promise<void>;
  /** 删除模型文件与未完成 .part */
  deleteModel(id: string): Promise<void>;
  /** 选择本地模型文件导入（离线环境可用） */
  importLocalModel(id: string): Promise<LocalModelInfo | null>;
  /** 从安装包内置模型恢复（删除/损坏后重建，按内置 SHA-256 校验） */
  restoreBuiltinModel(id: string): Promise<LocalModelInfo | null>;
  /** 订阅模型下载进度，返回取消订阅函数 */
  onModelEvent(callback: (event: ModelProgressEvent) => void): () => void;
  /** 开始/继续本地语音识别（只识别 V1 原声，分块检查点续跑） */
  startAsr(request: AsrStartRequest): Promise<AsrStartResult>;
  cancelAsr(jobId: string): Promise<void>;
  /** 查询项目识别状态（用于重新打开后继续/查看结果） */
  getAsrStatus(projectId: string): Promise<AsrRuntimeStatus>;
  getAsrResult(projectId: string): Promise<AsrResult | null>;
  /** 清除识别检查点与当前块 WAV */
  clearAsrCheckpoint(projectId: string): Promise<void>;
  onAsrEvent(callback: (event: AsrProgressEvent) => void): () => void;
  /** 开始/继续本地翻译（200 行/批检查点续跑，中→中跳过） */
  startTranslation(request: TranslationStartRequest): Promise<TranslationStartResult>;
  cancelTranslation(jobId: string): Promise<void>;
  getTranslationStatus(projectId: string): Promise<TranslationRuntimeStatus>;
  getTranslationResult(projectId: string): Promise<TranslationResult | null>;
  clearTranslationCheckpoint(projectId: string): Promise<void>;
  onTranslationEvent(callback: (event: TranslationProgressEvent) => void): () => void;
  /** 单条重新翻译（原文只读，仅更新该条译文） */
  retranslateSubtitle(request: RetranslateSubtitleRequest): Promise<RetranslateSubtitleResult>;
  /** 统一任务中心：当前与最近的长任务快照 */
  listTasks(): Promise<TaskSnapshot[]>;
  /** 统一取消入口：按任务 id 分发到导出/识别/翻译/下载/预览副本 */
  cancelTask(id: string): Promise<void>;
  /** 关闭已结束任务（运行中的任务不可关闭） */
  dismissTask(id: string): Promise<void>;
  /** 订阅任务快照变化，返回取消订阅函数 */
  onTasksEvent(callback: (tasks: TaskSnapshot[]) => void): () => void;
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
