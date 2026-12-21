import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { killProcessTree, longTaskSpawnOptions } from '../electron/main/process-tree';

/**
 * 长任务取消（QA-06）：POSIX 通过负 PID 结束整个进程组。
 * 这里用真实子进程验证取消后进程会退出；Windows 的 taskkill 分支在 CI 上无法覆盖。
 */
describe('进程树取消（QA-06）', () => {
  it.runIf(process.platform !== 'win32')('取消后子进程退出（不留下后台任务）', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000);'],
      longTaskSpawnOptions(),
    );
    const exited = new Promise<string | null>((resolve) => {
      child.once('exit', (_code, signal) => resolve(signal));
    });
    // 等子进程进入事件循环并建立独立进程组
    await new Promise((resolve) => setTimeout(resolve, 150));

    killProcessTree(child, 'SIGKILL');

    const signal = await Promise.race([
      exited,
      new Promise<string>((_resolve, reject) =>
        setTimeout(() => reject(new Error('取消后子进程仍在运行')), 3000),
      ),
    ]);
    expect(signal).toBe('SIGKILL');
  });
});
