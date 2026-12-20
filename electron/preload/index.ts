import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, toAppMediaUrl } from '../../shared/ipc';
import type { AppInfo, PreviewProgressEvent, QingJianApi } from '../../shared/ipc';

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
};

contextBridge.exposeInMainWorld('qingjian', api);
