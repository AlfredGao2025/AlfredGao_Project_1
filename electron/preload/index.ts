import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, toAppMediaUrl } from '../../shared/ipc';
import type {
  AppInfo,
  AsrProgressEvent,
  ExportProgressEvent,
  ModelProgressEvent,
  PreviewProgressEvent,
  QingJianApi,
  TaskSnapshot,
  TranslationProgressEvent,
} from '../../shared/ipc';

/**
 * preload：通过 contextBridge 暴露最小 API（contextIsolation: true，无 Node 直通）。
 * 渲染进程只拿到白名单方法，不暴露 ipcRenderer 本体。
 */

const api: QingJianApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo) as Promise<AppInfo>,
  toAppMediaUrl,
  saveProject: (project) => ipcRenderer.invoke(IPC_CHANNELS.projectSave, project),
  loadProject: (id, useBackup) => ipcRenderer.invoke(IPC_CHANNELS.projectLoad, id, useBackup),
  listProjects: () => ipcRenderer.invoke(IPC_CHANNELS.projectList),
  deleteProject: (id) => ipcRenderer.invoke(IPC_CHANNELS.projectDelete, id),
  importMedia: () => ipcRenderer.invoke(IPC_CHANNELS.mediaImport),
  relocateMedia: (assetId) => ipcRenderer.invoke(IPC_CHANNELS.mediaRelocate, assetId),
  checkMissingAssets: (refs) => ipcRenderer.invoke(IPC_CHANNELS.mediaCheckMissing, refs),
  getPreviewStatuses: (assetIds) => ipcRenderer.invoke(IPC_CHANNELS.previewStatuses, assetIds),
  generatePreview: (input) => ipcRenderer.invoke(IPC_CHANNELS.previewGenerate, input),
  cancelPreview: (assetId) => ipcRenderer.invoke(IPC_CHANNELS.previewCancel, assetId),
  deletePreview: (assetId) => ipcRenderer.invoke(IPC_CHANNELS.previewDelete, assetId),
  listPreviewCopies: () => ipcRenderer.invoke(IPC_CHANNELS.previewList),
  onPreviewEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: PreviewProgressEvent) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.previewEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.previewEvent, listener);
  },
  getPoster: (request) => ipcRenderer.invoke(IPC_CHANNELS.mediaPoster, request),
  precheckExport: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportPrecheck, input),
  chooseExportTarget: (input) => ipcRenderer.invoke(IPC_CHANNELS.exportChooseTarget, input),
  startExport: (request) => ipcRenderer.invoke(IPC_CHANNELS.exportStart, request),
  cancelExport: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.exportCancel, jobId),
  revealExport: (path) => ipcRenderer.invoke(IPC_CHANNELS.exportReveal, path),
  onExportEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: ExportProgressEvent) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.exportEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.exportEvent, listener);
  },
  getExportStatus: () => ipcRenderer.invoke(IPC_CHANNELS.exportStatus),
  saveSrt: (content, defaultName) => ipcRenderer.invoke(IPC_CHANNELS.srtSave, content, defaultName),
  listModels: () => ipcRenderer.invoke(IPC_CHANNELS.modelsList),
  downloadModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.modelDownload, id),
  cancelModelDownload: (id) => ipcRenderer.invoke(IPC_CHANNELS.modelCancel, id),
  deleteModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.modelDelete, id),
  importLocalModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.modelImport, id),
  restoreBuiltinModel: (id) => ipcRenderer.invoke(IPC_CHANNELS.modelRestoreBuiltin, id),
  onModelEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: ModelProgressEvent) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.modelEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.modelEvent, listener);
  },
  startAsr: (request) => ipcRenderer.invoke(IPC_CHANNELS.asrStart, request),
  cancelAsr: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.asrCancel, jobId),
  getAsrStatus: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.asrStatus, projectId),
  getAsrResult: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.asrResult, projectId),
  clearAsrCheckpoint: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.asrClear, projectId),
  onAsrEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: AsrProgressEvent) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.asrEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.asrEvent, listener);
  },
  startTranslation: (request) => ipcRenderer.invoke(IPC_CHANNELS.translateStart, request),
  cancelTranslation: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.translateCancel, jobId),
  getTranslationStatus: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.translateStatus, projectId),
  getTranslationResult: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.translateResult, projectId),
  clearTranslationCheckpoint: (projectId) => ipcRenderer.invoke(IPC_CHANNELS.translateClear, projectId),
  retranslateSubtitle: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.translateRetranslate, request),
  onTranslationEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: TranslationProgressEvent) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.translateEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.translateEvent, listener);
  },
  listTasks: () => ipcRenderer.invoke(IPC_CHANNELS.tasksList),
  cancelTask: (id) => ipcRenderer.invoke(IPC_CHANNELS.tasksCancel, id),
  dismissTask: (id) => ipcRenderer.invoke(IPC_CHANNELS.tasksDismiss, id),
  onTasksEvent: (callback) => {
    const listener = (_event: IpcRendererEvent, payload: TaskSnapshot[]) => callback(payload);
    ipcRenderer.on(IPC_CHANNELS.tasksEvent, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.tasksEvent, listener);
  },
};

contextBridge.exposeInMainWorld('qingjian', api);
