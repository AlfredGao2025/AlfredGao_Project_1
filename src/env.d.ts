import type { QingJianApi } from '../shared/ipc';

declare global {
  interface Window {
    /** preload 注入的 API；在纯浏览器打开时不存在 */
    qingjian?: QingJianApi;
  }
}

export {};
