import { useCallback, useEffect, useState } from 'react';
import type { ExportProgressEvent, ExportRuntimeStatus } from '@shared/ipc';
import { formatBytes } from '@shared/media';
import { msToTimecode } from '@shared/time';
import { useToast } from './Toast';
import { getQingJianApi } from '../lib/api';

const STAGE_LABELS: Record<ExportProgressEvent['stage'], string> = {
  preparing: '准备中',
  rendering: '合成中',
  finalizing: '封装中',
};

/**
 * 全局导出状态入口（侧栏）
 *
 * 导出任务在主进程运行；离开导出页后仍通过事件与状态查询恢复进度，
 * 可在这里取消任务，完成后可直接打开成片所在文件夹。
 */
export default function ExportDock() {
  const api = getQingJianApi();
  const { showToast } = useToast();
  const [status, setStatus] = useState<ExportRuntimeStatus | null>(null);
  const [dismissedJobId, setDismissedJobId] = useState<string | null>(null);
  const [canceling, setCanceling] = useState(false);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api
      .getExportStatus()
      .then((next) => {
        if (alive) setStatus(next);
      })
      .catch(() => undefined);
    const off = api.onExportEvent((event) => {
      setStatus({ active: !event.done, lastEvent: event });
      setCanceling(false);
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  const cancel = useCallback(async () => {
    const jobId = status?.lastEvent?.jobId;
    if (!api || !jobId) return;
    setCanceling(true);
    try {
      await api.cancelExport(jobId);
    } catch (error: unknown) {
      setCanceling(false);
      showToast(`取消失败：${String(error)}`);
    }
  }, [api, status?.lastEvent?.jobId, showToast]);

  const reveal = useCallback(async () => {
    const path = status?.lastEvent?.outputPath;
    if (!api || !path) return;
    try {
      await api.revealExport(path);
    } catch (error: unknown) {
      showToast(`打开文件夹失败：${String(error)}`);
    }
  }, [api, status?.lastEvent?.outputPath, showToast]);

  const event = status?.lastEvent;
  if (!event || event.jobId === dismissedJobId) return null;

  const dismiss = () => setDismissedJobId(event.jobId);

  if (!event.done) {
    return (
      <section className="export-dock is-active" aria-label="导出进度">
        <div className="export-dock-head">
          <strong>导出中</strong>
          <span>{Math.round(event.progress)}%</span>
        </div>
        <div className="export-dock-bar">
          <span style={{ width: `${Math.min(100, Math.max(0, event.progress))}%` }} />
        </div>
        <p className="export-dock-meta">
          {STAGE_LABELS[event.stage]} · {msToTimecode(event.outTimeMs)}
          {event.speed ? ` · ${event.speed.toFixed(2)}×` : ''}
        </p>
        <div className="export-dock-actions">
          <button type="button" className="button button-small button-danger-ghost" onClick={() => void cancel()} disabled={canceling}>
            {canceling ? '取消中…' : '取消导出'}
          </button>
        </div>
      </section>
    );
  }

  if (event.canceled) {
    return (
      <section className="export-dock" aria-label="导出状态">
        <div className="export-dock-head">
          <strong>导出已取消</strong>
          <button type="button" className="export-dock-close" aria-label="关闭提示" onClick={dismiss}>
            ×
          </button>
        </div>
        <p className="export-dock-meta">临时文件已清理</p>
      </section>
    );
  }

  if (event.error) {
    return (
      <section className="export-dock is-failed" aria-label="导出状态">
        <div className="export-dock-head">
          <strong>导出失败</strong>
          <button type="button" className="export-dock-close" aria-label="关闭提示" onClick={dismiss}>
            ×
          </button>
        </div>
        <p className="export-dock-meta" title={event.error}>
          {event.error}
        </p>
      </section>
    );
  }

  return (
    <section className="export-dock is-done" aria-label="导出状态">
      <div className="export-dock-head">
        <strong>导出完成</strong>
        <button type="button" className="export-dock-close" aria-label="关闭提示" onClick={dismiss}>
          ×
        </button>
      </div>
      <p className="export-dock-meta">
        {event.sizeBytes ? formatBytes(event.sizeBytes) : '成片已生成'}
        {event.durationMs !== undefined ? ` · ${msToTimecode(event.durationMs)}` : ''}
      </p>
      <div className="export-dock-actions">
        <button type="button" className="button button-small" onClick={() => void reveal()}>
          打开所在文件夹
        </button>
      </div>
    </section>
  );
}
