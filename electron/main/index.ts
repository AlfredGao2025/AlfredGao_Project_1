import { join } from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import { APP_NAME } from '../../shared/constants';
import { handleAppMediaProtocol, registerAppMediaSchemePrivilege } from './app-media';
import { registerIpcHandlers } from './ipc';
import { cancelAllExports } from './export';
import { cancelAllPreviews } from './preview-copies';
import { cancelAllAsr } from './asr';
import { cancelAllTranslations } from './translate';

/**
 * 应用入口（M0 DESK-01）
 *
 * 进程模型：Main + Renderer（评审报告 §3.2）；不引入独立 Media Utility 进程。
 * FFmpeg/ffprobe/whisper 后续由主进程 child_process.spawn 启动，M0 尚未接入。
 */

const devServerUrl = process.env.VITE_DEV_SERVER_URL;

// 协议特权必须在 app ready 之前声明
registerAppMediaSchemePrivilege();

let mainWindow: BrowserWindow | null = null;

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: APP_NAME,
    backgroundColor: '#111318',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // 一律禁止新开窗口；外部链接交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    // 构建产物结构：dist-electron/electron/main → 仓库根 dist/index.html
    void win.loadFile(join(__dirname, '../../../dist/index.html'));
  }

  return win;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    registerIpcHandlers();
    handleAppMediaProtocol();
    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  // 退出前终止后台任务，避免留下子进程与临时 WAV
  app.on('before-quit', () => {
    cancelAllPreviews();
    cancelAllExports();
    cancelAllAsr();
    cancelAllTranslations();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
