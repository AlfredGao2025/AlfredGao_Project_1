import { execFile, type ChildProcess } from 'node:child_process';

/**
 * 长任务子进程管理（QA-06）
 *
 * FFmpeg、whisper.cpp 与 Opus-MT runner 可能继续派生下级进程，
 * 因此取消/退出时必须结束整棵进程树：
 * - POSIX：子进程以独立进程组启动（detached），用负 PID 向进程组发信号；
 * - Windows：`taskkill /pid <pid> /T /F`。
 */

/** 长任务统一 spawn 选项：POSIX 单独成组，Windows 隐藏窗口 */
export function longTaskSpawnOptions(): { windowsHide: boolean; detached: boolean } {
  return { windowsHide: true, detached: process.platform !== 'win32' };
}

/**
 * 结束子进程及其派生进程。
 * 先按指定信号终止；POSIX 下失败时回退到只杀直接子进程，避免抛错中断清理流程。
 */
export function killProcessTree(
  child: ChildProcess | null | undefined,
  signal: NodeJS.Signals = 'SIGTERM',
): void {
  const pid = child?.pid;
  if (!pid) return;

  if (process.platform === 'win32') {
    // Windows 没有进程组信号：taskkill /T 递归结束子进程树
    try {
      child.kill(signal);
    } catch {
      // 忽略：进程可能已退出
    }
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {
      // 进程已退出或 taskkill 不可用时无需额外处理
    });
    return;
  }

  try {
    // detached 启动后 pid 即进程组 id，负 PID 可覆盖其派生的所有子进程
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // 忽略：进程可能已退出
    }
  }
}
