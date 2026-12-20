import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, toAppMediaUrl } from '../../shared/ipc';
import type { AppInfo, QingJianApi } from '../../shared/ipc';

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
};

contextBridge.exposeInMainWorld('qingjian', api);
