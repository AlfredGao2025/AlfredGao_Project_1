import type { QingJianApi } from '@shared/ipc';

/**
 * 桌面桥接访问入口。
 * 纯浏览器预览（npm run preview）时 window.qingjian 不存在，调用方需自行降级提示。
 */
export function getQingJianApi(): QingJianApi | null {
  if (typeof window === 'undefined') return null;
  return window.qingjian ?? null;
}
