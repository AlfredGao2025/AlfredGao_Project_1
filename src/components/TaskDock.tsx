import { useCallback, useEffect, useState } from 'react';
import type { TaskSnapshot } from '@shared/ipc';
import { formatBytes } from '@shared/media';
import { formatDuration, msToTimecode } from '@shared/time';
import { useToast } from './Toast';
import { getQingJianApi } from '../lib/api';

/**
 * 侧栏任务中心（M5 / QA-06）
 *
 * 导出、语音识别、字幕翻译、模型下载与预览副本统一在这里展示：
 * 阶段、分片/批次、out_time、speed、进度、预计剩余与取消入口。
 * 离开具体页面后任务继续运行，仍可在此查看与取消。
 */

function progressText(task: TaskSnapshot): string {
  if (task.outTimeMs === undefined) return '';
  const total = task.totalMs && task.totalMs > 0 ? ` / ${msToTimecode(task.totalMs)}` : '';
  return `${msToTimecode(task.outTimeMs)}${total}`;
}

function speedText(task: TaskSnapshot): string {
  if (!task.speed) return '';
  return task.kind === 'translate' ? `${task.speed.toFixed(1)} 行/秒` : `${task.speed.toFixed(2)}×`;
}

export default function TaskDock() {
  const api = getQingJianApi();
  const { showToast } = useToast();
  const [tasks, setTasks] = useState<TaskSnapshot[]>([]);
  const [canceling, setCanceling] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api
      .listTasks()
      .then((next) => {
        if (alive) setTasks(next);
      })
      .catch(() => undefined);
    const off = api.onTasksEvent((next) => {
      setTasks(next);
      setCanceling({});
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  const cancel = useCallback(
    async (id: string) => {
      if (!api) return;
      setCanceling((prev) => ({ ...prev, [id]: true }));
      try {
        await api.cancelTask(id);
      } catch (error: unknown) {
        setCanceling((prev) => ({ ...prev, [id]: false }));
        showToast(`取消失败：${String(error)}`);
      }
    },
    [api, showToast],
  );

  const dismiss = useCallback(
    async (id: string) => {
      setTasks((prev) => prev.filter((task) => task.id !== id));
      try {
        await api?.dismissTask(id);
      } catch {
        // 关闭提示失败不影响任务本身
      }
    },
    [api],
  );

  const reveal = useCallback(
    async (path: string) => {
      try {
        await api?.revealExport(path);
      } catch (error: unknown) {
        showToast(`打开文件夹失败：${String(error)}`);
      }
    },
    [api, showToast],
  );

  if (tasks.length === 0) return null;
  const running = tasks.filter((task) => task.state === 'running').length;

  return (
    <section className="task-dock" aria-label="任务中心">
      <div className="task-dock-head">
        <strong>任务中心</strong>
        <span className="muted">{running > 0 ? `${running} 个进行中` : '无进行中任务'}</span>
      </div>
      <div className="task-dock-list">
        {tasks.map((task) => {
          const isRunning = task.state === 'running';
          const isExport = task.kind === 'export';
          const percent = Math.min(100, Math.max(0, task.progress));
          const stateClass = isRunning
            ? 'export-dock is-active'
            : task.state === 'done'
              ? 'export-dock is-done'
              : task.state === 'failed'
                ? 'export-dock is-failed'
                : 'export-dock';
          const meta = [
            task.stage,
            task.detail,
            progressText(task),
            speedText(task),
            isRunning && task.etaMs ? `约剩 ${formatDuration(task.etaMs)}` : '',
          ]
            .filter(Boolean)
            .join(' · ');

          return (
            <article key={task.id} className={stateClass}>
              <div className="export-dock-head">
                <strong>{task.label}</strong>
                <span className="task-dock-state">
                  {isRunning
                    ? `${percent}%`
                    : task.state === 'done'
                      ? '完成'
                      : task.state === 'failed'
                        ? '失败'
                        : '已取消'}
                </span>
                {!isRunning ? (
                  <button
                    type="button"
                    className="export-dock-close"
                    aria-label="关闭提示"
                    onClick={() => void dismiss(task.id)}
                  >
                    ×
                  </button>
                ) : null}
              </div>

              {isRunning ? (
                <div className="export-dock-bar">
                  <span style={{ width: `${percent}%` }} />
                </div>
              ) : null}

              {meta ? (
                <p className="export-dock-meta" title={meta}>
                  {meta}
                </p>
              ) : null}

              {task.error ? (
                <p className="export-dock-meta danger" title={task.error}>
                  {task.error}
                </p>
              ) : task.message ? (
                <p className="export-dock-meta" title={task.message}>
                  {task.message}
                </p>
              ) : null}

              {isRunning ? (
                <div className="export-dock-actions">
                  <button
                    type="button"
                    className="button button-small button-danger-ghost"
                    disabled={!task.cancellable || Boolean(canceling[task.id])}
                    onClick={() => void cancel(task.id)}
                  >
                    {task.canceling || canceling[task.id] ? '取消中…' : '取消任务'}
                  </button>
                </div>
              ) : null}

              {!isRunning && isExport && task.state === 'done' ? (
                <div className="export-dock-actions">
                  {task.sizeBytes ? (
                    <span className="muted small">{formatBytes(task.sizeBytes)}</span>
                  ) : null}
                  {task.outputPath ? (
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void reveal(task.outputPath as string)}
                    >
                      打开所在文件夹
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
