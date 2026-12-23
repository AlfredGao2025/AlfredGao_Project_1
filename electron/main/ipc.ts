import { stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { BrowserWindow, app, dialog, ipcMain, shell } from 'electron';
import { IPC_CHANNELS, toAppMediaUrl } from '../../shared/ipc';
import type {
  AppInfo,
  AsrStartRequest,
  AsrStartResult,
  ExportPrecheckInput,
  ExportPrecheckResult,
  ExportStartRequest,
  ExportStartResult,
  GeneratePreviewInput,
  ImportMediaResult,
  LoadProjectResult,
  LocalModelInfo,
  ModelOverview,
  PosterRequest,
  PosterResult,
  PreviewCopyEntry,
  PreviewCopyStatus,
  ProjectSummary,
  RejectedImport,
  RelocateResult,
  RetranslateSubtitleRequest,
  RetranslateSubtitleResult,
  SaveProjectResult,
  SrtSaveRequest,
  TranslationStartRequest,
  TranslationStartResult,
} from '../../shared/ipc';
import { APP_NAME } from '../../shared/constants';
import { createId } from '../../shared/project';
import { evaluateCompatibility, exceedsFileLimit, formatBytes, type ProbeInfo } from '../../shared/media';
import { toSrt, toSrtBilingual } from '../../shared/srt';
import type { MediaAsset, ProjectFile } from '../../shared/types';
import { allowMediaPaths } from './app-media';
import {
  generatePoster,
  generateThumbnail,
  generateWaveform,
  isFfprobeAvailable,
  probeMedia,
  thumbnailPathOf,
  waveformPathOf,
} from './media';
import { deleteProject, listProjects, loadProject, saveProject } from './projects';
import {
  cancelExport,
  cleanupExportResidue,
  getExportStatus,
  precheckExport,
  startExport as startExportJob,
  subscribeExportEvents,
} from './export';
import { detectSubtitleFont } from './fonts';
import {
  cancelAsr,
  clearAsrCheckpoint,
  getAsrResult,
  getAsrStatus,
  startAsr,
  subscribeAsrEvents,
} from './asr';
import {
  cancelTranslation,
  clearTranslationCheckpoint,
  getTranslationResult,
  getTranslationStatus,
  retranslateSubtitle,
  startTranslation,
  subscribeTranslationEvents,
} from './translate';
import {
  cancelModelDownload,
  cleanupModelResidue,
  deleteModel,
  downloadModel,
  importLocalModel,
  modelOverview,
  restoreBuiltinModel,
  seedBuiltinModels,
  subscribeModelEvents,
} from './models';
import {
  cancelPreview,
  cleanupPreviewCache,
  deletePreview,
  generatePreview,
  getPreviewStatuses,
  listPreviewCopies,
  subscribePreviewEvents,
} from './preview-copies';
import {
  cancelTask,
  dismissTask,
  initializeTaskCenter,
  listTasks,
  subscribeTaskEvents,
} from './task-center';

/** 本地模型目录（M3 首次使用下载到此目录，不放入项目目录） */
export function modelsPath(): string {
  return join(app.getPath('userData'), 'models');
}

/** 缓存目录（缩略图/波形/H.265 预览副本，可清理） */
export function cachePath(): string {
  return join(app.getPath('userData'), 'cache');
}

/** 导入文件选择框的过滤器（MED-01：只承诺 MP4/MOV/M4V + MP3/WAV/M4A） */
const MEDIA_DIALOG_FILTERS = [
  { name: '视频与音频', extensions: ['mp4', 'mov', 'm4v', 'mp3', 'wav', 'm4a'] },
  { name: '所有文件', extensions: ['*'] },
];

/** ffprobe 可用性只探测一次（避免每次打开设置页都 spawn） */
let ffprobeAvailableCache: boolean | null = null;
async function ffprobeAvailable(): Promise<boolean> {
  if (ffprobeAvailableCache === null) {
    ffprobeAvailableCache = await isFfprobeAvailable();
  }
  return ffprobeAvailableCache;
}

function focusedWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
}

/** 缩略图/波形存在时的 app-media 地址（缺失则返回 undefined） */
function cachedImageUrl(kind: 'thumb' | 'waveform', assetId: string): string | undefined {
  const path = kind === 'thumb' ? thumbnailPathOf(assetId) : waveformPathOf(assetId);
  if (!existsSync(path)) return undefined;
  allowMediaPaths([path]);
  return toAppMediaUrl(path);
}

interface ImportedFile {
  asset: MediaAsset;
  thumbnail?: string;
  waveform?: string;
}

/**
 * 探测单个文件并生成缓存图；不合法返回拒绝原因（不抛出，保证批量导入继续）。
 * forcedId 用于“重新定位”：沿用原素材 id，缩略图/波形缓存路径保持一致。
 */
async function inspectFile(
  filePath: string,
  forcedId?: string,
): Promise<{ ok: true; value: ImportedFile } | { ok: false; rejected: RejectedImport }> {
  const fileName = basename(filePath);
  let sizeBytes = 0;
  let mtimeMs = 0;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return { ok: false, rejected: { fileName, reason: '不是可读取的文件' } };
    }
    sizeBytes = info.size;
    mtimeMs = info.mtimeMs;
  } catch {
    return { ok: false, rejected: { fileName, reason: '无法读取文件信息' } };
  }

  if (exceedsFileLimit(sizeBytes)) {
    return {
      ok: false,
      rejected: {
        fileName,
        reason: `单个文件不能超过 10GB（当前 ${formatBytes(sizeBytes)}），已阻止导入`,
      },
    };
  }

  let probe: ProbeInfo;
  try {
    probe = await probeMedia(filePath);
  } catch (error) {
    return {
      ok: false,
      rejected: { fileName, reason: `无法解析媒体信息，请确认文件未损坏（${String(error).slice(0, 120)}）` },
    };
  }

  if (probe.durationMs <= 0) {
    return { ok: false, rejected: { fileName, reason: '无法读取素材时长，已阻止导入' } };
  }

  const compatibility = evaluateCompatibility(probe);
  if (!compatibility.ok) {
    return { ok: false, rejected: { fileName, reason: compatibility.reason ?? '素材不受支持' } };
  }

  const assetId = forcedId ?? createId('media');
  const asset: MediaAsset = {
    id: assetId,
    path: filePath,
    fileName,
    kind: probe.kind,
    durationMs: probe.durationMs,
    sizeBytes,
    mtimeMs,
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    codec: probe.codec,
    bitDepth: probe.bitDepth,
    hdr: probe.hdr,
    needsPreviewCopy: compatibility.needsPreviewCopy,
    bitrateBps: probe.bitrateBps,
    hasAudio: probe.hasAudio,
    note: compatibility.note,
  };

  const thumbnailPath =
    probe.kind === 'video' ? await generateThumbnail(assetId, filePath, probe.durationMs) : null;
  const waveformPath =
    probe.kind === 'audio' ? await generateWaveform(assetId, filePath) : null;

  allowMediaPaths([filePath, thumbnailPath, waveformPath].filter((path): path is string => Boolean(path)));

  return {
    ok: true,
    value: {
      asset,
      thumbnail: thumbnailPath ? toAppMediaUrl(thumbnailPath) : undefined,
      waveform: waveformPath ? toAppMediaUrl(waveformPath) : undefined,
    },
  };
}

/** 打开文件选择框并逐个导入（MED-01） */
async function pickAndImport(): Promise<ImportMediaResult> {
  const result: ImportMediaResult = { assets: [], thumbnails: {}, waveforms: {}, rejected: [] };
  const win = focusedWindow();
  const picked = win
    ? await dialog.showOpenDialog(win, {
        title: '导入素材',
        properties: ['openFile', 'multiSelections'],
        filters: MEDIA_DIALOG_FILTERS,
      })
    : await dialog.showOpenDialog({
        title: '导入素材',
        properties: ['openFile', 'multiSelections'],
        filters: MEDIA_DIALOG_FILTERS,
      });

  if (picked.canceled || picked.filePaths.length === 0) return result;
  return importMediaFiles(picked.filePaths);
}

/**
 * 逐个导入指定文件（导出以便自测；文件选择框只是入口）。
 * 单个文件失败只记录原因，不中断其余文件（MED-01 要求“不崩溃”）。
 */
export async function importMediaFiles(filePaths: string[]): Promise<ImportMediaResult> {
  const result: ImportMediaResult = { assets: [], thumbnails: {}, waveforms: {}, rejected: [] };

  for (const filePath of filePaths) {
    const inspected = await inspectFile(filePath);
    if (!inspected.ok) {
      result.rejected.push(inspected.rejected);
      continue;
    }
    const { asset, thumbnail, waveform } = inspected.value;
    result.assets.push(asset);
    if (thumbnail) result.thumbnails[asset.id] = thumbnail;
    if (waveform) result.waveforms[asset.id] = waveform;
  }

  return result;
}

/** 重新定位缺失素材（MED-02）：只更新路径与探测结果，保留素材 id 与片段引用 */
async function relocateMedia(assetId: string): Promise<RelocateResult | null> {
  const win = focusedWindow();
  const picked = win
    ? await dialog.showOpenDialog(win, {
        title: '重新定位素材',
        properties: ['openFile'],
        filters: MEDIA_DIALOG_FILTERS,
      })
    : await dialog.showOpenDialog({
        title: '重新定位素材',
        properties: ['openFile'],
        filters: MEDIA_DIALOG_FILTERS,
      });

  if (picked.canceled || picked.filePaths.length === 0) return null;

  const inspected = await inspectFile(picked.filePaths[0], assetId);
  if (!inspected.ok) {
    throw new Error(inspected.rejected.reason);
  }

  return {
    asset: inspected.value.asset,
    thumbnail: inspected.value.thumbnail,
    waveform: inspected.value.waveform,
  };
}

/** 项目加载时同步登记素材白名单，并返回缓存图地址（MED-06：预览一律走 app-media://） */
function buildLoadResult(
  project: ProjectFile,
  restoredFromBackup: boolean,
): LoadProjectResult {
  const thumbnails: Record<string, string> = {};
  const waveforms: Record<string, string> = {};
  const allowed: string[] = [];

  for (const asset of project.media) {
    if (existsSync(asset.path)) allowed.push(asset.path);
    const thumb = cachedImageUrl('thumb', asset.id);
    if (thumb) thumbnails[asset.id] = thumb;
    const wave = cachedImageUrl('waveform', asset.id);
    if (wave) waveforms[asset.id] = wave;
  }

  allowMediaPaths(allowed);
  return { project, restoredFromBackup, thumbnails, waveforms };
}

/** 注册主进程 IPC 处理器（M1：项目读写、素材导入/定位、缺失检查） */
export function registerIpcHandlers(): void {
  // 启动清理（JOB-03）：预览副本 .part 与导出残留（.part/ASS）
  void cleanupPreviewCache();
  void cleanupExportResidue();
  void cleanupModelResidue();
  // 首启播种安装包内置模型（ASR small + Opus-MT int8），完成前模型状态查询会等待它
  void seedBuiltinModels();

  // 预览副本 / 导出 / 模型 / 智能字幕进度统一广播给所有窗口
  subscribePreviewEvents((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.previewEvent, event);
    }
  });
  subscribeExportEvents((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.exportEvent, event);
    }
  });
  subscribeModelEvents((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.modelEvent, event);
    }
  });
  subscribeAsrEvents((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.asrEvent, event);
    }
  });
  subscribeTranslationEvents((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.translateEvent, event);
    }
  });

  // M5 统一任务中心：订阅各长任务事件并广播同一种任务快照
  initializeTaskCenter();
  subscribeTaskEvents((tasks) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC_CHANNELS.tasksEvent, tasks);
    }
  });

  ipcMain.handle(IPC_CHANNELS.getAppInfo, async (): Promise<AppInfo> => {
    return {
      appName: APP_NAME,
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      nodeVersion: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      userDataPath: app.getPath('userData'),
      modelsPath: modelsPath(),
      cachePath: cachePath(),
      ffprobeAvailable: await ffprobeAvailable(),
      subtitleFont: await detectSubtitleFont(),
    };
  });

  ipcMain.handle(
    IPC_CHANNELS.projectSave,
    async (_event, project: ProjectFile): Promise<SaveProjectResult> => saveProject(project),
  );

  ipcMain.handle(
    IPC_CHANNELS.projectLoad,
    async (_event, id: string, useBackup?: boolean): Promise<LoadProjectResult> => {
      const loaded = await loadProject(id, useBackup === true);
      if (!loaded) throw new Error('项目文件不存在或已损坏');
      return buildLoadResult(loaded.project, loaded.restoredFromBackup);
    },
  );

  ipcMain.handle(IPC_CHANNELS.projectList, async (): Promise<ProjectSummary[]> => listProjects());

  ipcMain.handle(IPC_CHANNELS.projectDelete, async (_event, id: string): Promise<void> => {
    await deleteProject(id);
  });

  ipcMain.handle(IPC_CHANNELS.mediaImport, async (): Promise<ImportMediaResult> => pickAndImport());

  ipcMain.handle(IPC_CHANNELS.mediaRelocate, async (_event, assetId: string): Promise<RelocateResult | null> => {
    return relocateMedia(assetId);
  });

  ipcMain.handle(
    IPC_CHANNELS.previewStatuses,
    async (_event, assetIds: string[]): Promise<PreviewCopyStatus[]> => getPreviewStatuses(assetIds),
  );

  ipcMain.handle(
    IPC_CHANNELS.previewGenerate,
    async (_event, input: GeneratePreviewInput): Promise<PreviewCopyStatus> => generatePreview(input),
  );

  ipcMain.handle(IPC_CHANNELS.previewCancel, async (_event, assetId: string): Promise<void> => {
    await cancelPreview(assetId);
  });

  ipcMain.handle(IPC_CHANNELS.previewDelete, async (_event, assetId: string): Promise<void> => {
    await deletePreview(assetId);
  });

  ipcMain.handle(
    IPC_CHANNELS.previewList,
    async (): Promise<PreviewCopyEntry[]> => listPreviewCopies(),
  );

  ipcMain.handle(
    IPC_CHANNELS.mediaPoster,
    async (_event, request: PosterRequest): Promise<PosterResult> => {
      const result = await generatePoster(request.assetId, request.sourcePath, request.timeMs);
      allowMediaPaths([result.path]);
      return {
        url: toAppMediaUrl(result.path),
        cacheHit: result.cacheHit,
        generatedMs: result.generatedMs,
      };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.exportPrecheck,
    async (_event, input: ExportPrecheckInput): Promise<ExportPrecheckResult> => precheckExport(input),
  );

  ipcMain.handle(
    IPC_CHANNELS.exportChooseTarget,
    async (_event, input: { defaultName: string }): Promise<{ canceled: boolean; path?: string }> => {
      const options = {
        title: '导出视频',
        defaultPath: join(app.getPath('downloads'), input.defaultName),
        filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
      };
      const win = focusedWindow();
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) return { canceled: true };
      const path = picked.filePath.toLowerCase().endsWith('.mp4')
        ? picked.filePath
        : `${picked.filePath}.mp4`;
      return { canceled: false, path };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.exportStart,
    async (_event, request: ExportStartRequest): Promise<ExportStartResult> => startExportJob(request),
  );

  ipcMain.handle(IPC_CHANNELS.exportCancel, async (_event, jobId: string): Promise<void> => {
    await cancelExport(jobId);
  });

  ipcMain.handle(IPC_CHANNELS.exportReveal, async (_event, path: string): Promise<void> => {
    shell.showItemInFolder(path);
  });

  ipcMain.handle(IPC_CHANNELS.exportStatus, async () => getExportStatus());

  ipcMain.handle(
    IPC_CHANNELS.srtSave,
    async (_event, request: SrtSaveRequest): Promise<{ saved: boolean; path?: string }> => {
      // 默认双语（原文 + 译文）；显式 bilingual=false 时退回单语
      const subtitles = Array.isArray(request?.subtitles) ? request.subtitles : [];
      const content = request?.bilingual === false ? toSrt(subtitles) : toSrtBilingual(subtitles);
      const defaultName = request?.defaultName?.trim() || '字幕.srt';
      const options = {
        title: '导出 SRT 字幕',
        defaultPath: join(app.getPath('documents'), defaultName),
        filters: [{ name: 'SubRip 字幕', extensions: ['srt'] }],
      };
      const win = focusedWindow();
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) return { saved: false };
      const path = picked.filePath.toLowerCase().endsWith('.srt')
        ? picked.filePath
        : `${picked.filePath}.srt`;
      await writeFile(path, content, 'utf8');
      return { saved: true, path };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.mediaCheckMissing,
    async (_event, refs: { id: string; path: string }[]): Promise<string[]> => {
      const missing: string[] = [];
      for (const ref of refs) {
        try {
          const info = await stat(ref.path);
          if (!info.isFile()) missing.push(ref.id);
        } catch {
          missing.push(ref.id);
        }
      }
      return missing;
    },
  );

  // ---------- M3：本地模型 / 语音识别 / 翻译 ----------

  ipcMain.handle(IPC_CHANNELS.modelsList, async (): Promise<ModelOverview> => modelOverview());

  ipcMain.handle(IPC_CHANNELS.modelDownload, async (_event, id: string): Promise<void> => {
    await downloadModel(id);
  });

  ipcMain.handle(IPC_CHANNELS.modelCancel, async (_event, id: string): Promise<void> => {
    cancelModelDownload(id);
  });

  ipcMain.handle(IPC_CHANNELS.modelDelete, async (_event, id: string): Promise<void> => {
    await deleteModel(id);
  });

  ipcMain.handle(
    IPC_CHANNELS.modelImport,
    async (_event, id: string): Promise<LocalModelInfo | null> => importLocalModel(id),
  );

  ipcMain.handle(
    IPC_CHANNELS.modelRestoreBuiltin,
    async (_event, id: string): Promise<LocalModelInfo | null> => restoreBuiltinModel(id),
  );

  ipcMain.handle(
    IPC_CHANNELS.asrStart,
    async (_event, request: AsrStartRequest): Promise<AsrStartResult> => startAsr(request),
  );

  ipcMain.handle(IPC_CHANNELS.asrCancel, async (_event, jobId: string): Promise<void> => {
    cancelAsr(jobId);
  });

  ipcMain.handle(IPC_CHANNELS.asrStatus, async (_event, projectId: string) => getAsrStatus(projectId));

  ipcMain.handle(IPC_CHANNELS.asrResult, async (_event, projectId: string) => getAsrResult(projectId));

  ipcMain.handle(IPC_CHANNELS.asrClear, async (_event, projectId: string): Promise<void> => {
    await clearAsrCheckpoint(projectId);
  });

  ipcMain.handle(
    IPC_CHANNELS.translateStart,
    async (_event, request: TranslationStartRequest): Promise<TranslationStartResult> =>
      startTranslation(request),
  );

  ipcMain.handle(IPC_CHANNELS.translateCancel, async (_event, jobId: string): Promise<void> => {
    cancelTranslation(jobId);
  });

  ipcMain.handle(
    IPC_CHANNELS.translateStatus,
    async (_event, projectId: string) => getTranslationStatus(projectId),
  );

  ipcMain.handle(
    IPC_CHANNELS.translateResult,
    async (_event, projectId: string) => getTranslationResult(projectId),
  );

  ipcMain.handle(IPC_CHANNELS.translateClear, async (_event, projectId: string): Promise<void> => {
    await clearTranslationCheckpoint(projectId);
  });

  ipcMain.handle(
    IPC_CHANNELS.translateRetranslate,
    async (_event, request: RetranslateSubtitleRequest): Promise<RetranslateSubtitleResult> =>
      retranslateSubtitle(request),
  );

  // ---------- M5 统一任务中心 ----------

  ipcMain.handle(IPC_CHANNELS.tasksList, async () => listTasks());

  ipcMain.handle(IPC_CHANNELS.tasksCancel, async (_event, id: string): Promise<void> => {
    cancelTask(id);
  });

  ipcMain.handle(IPC_CHANNELS.tasksDismiss, async (_event, id: string): Promise<void> => {
    dismissTask(id);
  });
}
