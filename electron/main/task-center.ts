import { formatBytes } from '../../shared/media';
import { modelSpecById } from '../../shared/models';
import type {
  AsrProgressEvent,
  ExportProgressEvent,
  ModelProgressEvent,
  PreviewProgressEvent,
  TaskKind,
  TaskSnapshot,
  TaskState,
  TranslationProgressEvent,
} from '../../shared/ipc';
import { cancelAsr, subscribeAsrEvents } from './asr';
import { cancelExport, subscribeExportEvents } from './export';
import { cancelModelDownload, subscribeModelEvents } from './models';
import { cancelPreview, subscribePreviewEvents } from './preview-copies';
import { cancelTranslation, subscribeTranslationEvents } from './translate';

/**
 * 统一任务管理器（M5 / QA-06）
 *
 * 导出、语音识别、字幕翻译、模型下载与预览副本各有自己的执行模块，
 * 这里订阅它们的进度事件，收敛成同一种 TaskSnapshot：
 * 阶段、分片/批次、out_time、speed、进度、预计剩余与取消入口。
 * 渲染进程只需要任务中心一处即可看到所有长任务，不需要分别打开各页面。
 */

const MAX_FINISHED_TASKS = 6;

const tasks = new Map<string, TaskSnapshot>();
const listeners = new Set<(tasks: TaskSnapshot[]) => void>();
let initialized = false;

export function subscribeTaskEvents(callback: (tasks: TaskSnapshot[]) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

/** 任务列表：运行中在前，其余按最近更新排序 */
export function listTasks(): TaskSnapshot[] {
  return [...tasks.values()].sort((a, b) => {
    if (a.state === 'running' && b.state !== 'running') return -1;
    if (b.state === 'running' && a.state !== 'running') return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function broadcast(): void {
  const snapshot = listTasks();
  for (const listener of listeners) listener(snapshot);
}

/** 只保留最近若干个已结束任务，避免任务中心无限增长 */
function pruneFinished(): void {
  const finished = [...tasks.values()]
    .filter((task) => task.state !== 'running')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const task of finished.slice(MAX_FINISHED_TASKS)) tasks.delete(task.id);
}

function apply(
  id: string,
  kind: TaskKind,
  label: string,
  patch: Partial<TaskSnapshot> & { state: TaskState },
): void {
  const previous = tasks.get(id);
  const now = new Date().toISOString();
  const base: TaskSnapshot = previous ?? {
    id,
    kind,
    label,
    state: 'running',
    progress: 0,
    startedAt: now,
    updatedAt: now,
    cancellable: true,
    canceling: false,
  };
  const next: TaskSnapshot = {
    ...base,
    ...patch,
    id,
    kind,
    label,
    updatedAt: now,
  };
  // 运行中且未发出取消请求的任务才可取消；结束态一律关闭取消入口
  if (next.state !== 'running') next.canceling = false;
  next.cancellable = next.state === 'running' && !next.canceling;
  tasks.set(id, next);
  pruneFinished();
  broadcast();
}

const EXPORT_STAGES: Record<ExportProgressEvent['stage'], string> = {
  preparing: '准备中',
  rendering: '合成中',
  finalizing: '封装中',
};

function onExportEvent(event: ExportProgressEvent): void {
  const state: TaskState = !event.done
    ? 'running'
    : event.canceled
      ? 'canceled'
      : event.error
        ? 'failed'
        : 'done';
  apply(event.jobId, 'export', '视频导出', {
    state,
    stage: EXPORT_STAGES[event.stage],
    progress: event.progress,
    outTimeMs: event.outTimeMs,
    totalMs: event.done ? (event.durationMs ?? event.totalMs) : event.totalMs,
    speed: event.speed,
    etaMs: event.etaMs,
    error: event.error,
    outputPath: event.outputPath,
    sizeBytes: event.sizeBytes,
    message: event.canceled
      ? '已取消，临时文件已清理'
      : event.error
        ? undefined
        : event.done
          ? '成片已生成'
          : undefined,
  });
}

const ASR_STAGES: Record<AsrProgressEvent['stage'], string> = {
  preparing: '准备中',
  extracting: '提取音频',
  recognizing: '识别中',
  merging: '合并结果',
  done: '已完成',
};

function onAsrEvent(event: AsrProgressEvent): void {
  const state: TaskState = !event.done
    ? 'running'
    : event.canceled
      ? 'canceled'
      : event.error
        ? 'failed'
        : 'done';
  const chunkTotal = Math.max(1, event.chunkCount);
  const detail = `第 ${Math.min(chunkTotal, event.chunkIndex + 1)}/${chunkTotal} 块${
    event.clipCount ? ` · 视频片段 ${event.clipIndex ?? 1}/${event.clipCount}` : ''
  }`;
  apply(event.jobId, 'asr', '语音识别', {
    state,
    stage: ASR_STAGES[event.stage],
    progress: event.progress,
    detail,
    outTimeMs: event.outTimeMs,
    totalMs: event.durationMs,
    speed: event.speed,
    etaMs: event.etaMs,
    error: event.error,
    message: event.canceled ? '已取消，检查点已保留，可从断点继续' : event.message,
  });
}

const TRANSLATE_STAGES: Record<TranslationProgressEvent['stage'], string> = {
  preparing: '准备中',
  translating: '翻译中',
  applying: '写入中',
  done: '已完成',
};

function onTranslateEvent(event: TranslationProgressEvent): void {
  const state: TaskState = !event.done
    ? 'running'
    : event.canceled
      ? 'canceled'
      : event.error
        ? 'failed'
        : 'done';
  const batchTotal = Math.max(1, event.batchCount);
  apply(event.jobId, 'translate', '字幕翻译', {
    state,
    stage: TRANSLATE_STAGES[event.stage],
    progress: event.progress,
    detail:
      `第 ${Math.min(batchTotal, event.batchIndex)}/${batchTotal} 批 · 已译 ${event.doneLines}/${event.lineCount} 行` +
      (event.notStartedLines > 0 ? ` · 未开始 ${event.notStartedLines} 行` : '') +
      (event.failedLines > 0 ? ` · 失败 ${event.failedLines} 行` : ''),
    speed: event.speed,
    etaMs: event.etaMs,
    error: event.error,
    message: event.canceled ? '已取消，检查点已保留，可从断点继续' : event.message,
  });
}

function onModelEvent(event: ModelProgressEvent): void {
  const spec = modelSpecById(event.id);
  const state: TaskState =
    event.state === 'downloading' || event.state === 'verifying'
      ? 'running'
      : event.state === 'canceled'
        ? 'canceled'
        : event.state === 'failed'
          ? 'failed'
          : 'done';
  const received = formatBytes(event.receivedBytes);
  const total = event.totalBytes ? formatBytes(event.totalBytes) : '未知';
  apply(event.id, 'model-download', `模型下载 · ${spec?.label ?? event.id}`, {
    state,
    stage: event.state === 'verifying' ? '校验中' : '下载中',
    progress: event.progress,
    detail: `${received} / ${total}`,
    error: event.error,
    message: event.state === 'canceled' ? '.part 已保留，可继续下载' : undefined,
  });
}

function onPreviewEvent(event: PreviewProgressEvent): void {
  const previous = tasks.get(event.assetId);
  // 预览状态查询也会广播 missing/ready，只有真正开始生成时才进入任务中心
  if (!previous && event.state !== 'generating') return;
  // 已结束的任务不再因删除/查询状态被重新标记
  if (event.state === 'missing' && previous?.state !== 'running') return;

  const state: TaskState =
    event.state === 'generating'
      ? 'running'
      : event.state === 'failed'
        ? 'failed'
        : event.state === 'ready'
          ? 'done'
          : previous?.state === 'running'
            ? 'canceled'
            : 'done';
  apply(event.assetId, 'preview-copy', '预览副本生成', {
    state,
    stage: state === 'running' ? '转码中' : undefined,
    progress: event.state === 'ready' ? 100 : event.progress,
    detail: 'H.265 4K → 1080p H.264（导出仍读原片）',
    sizeBytes: event.sizeBytes,
    error: event.error,
    message: event.state === 'ready' ? '预览副本已就绪' : undefined,
  });
}

/** 注册各长任务事件订阅（应用启动调用一次） */
export function initializeTaskCenter(): void {
  if (initialized) return;
  initialized = true;
  subscribeExportEvents(onExportEvent);
  subscribeAsrEvents(onAsrEvent);
  subscribeTranslationEvents(onTranslateEvent);
  subscribeModelEvents(onModelEvent);
  subscribePreviewEvents(onPreviewEvent);
}

/** 统一取消：按任务类型分发，保持各任务原有的清理/保留策略 */
export function cancelTask(id: string): void {
  const task = tasks.get(id);
  if (!task || task.state !== 'running' || task.canceling) return;

  apply(id, task.kind, task.label, { state: 'running', canceling: true });
  switch (task.kind) {
    case 'export':
      void cancelExport(id);
      break;
    case 'asr':
      cancelAsr(id);
      break;
    case 'translate':
      cancelTranslation(id);
      break;
    case 'model-download':
      cancelModelDownload(id);
      break;
    case 'preview-copy':
      void cancelPreview(id);
      break;
  }
}

/** 关闭已结束任务（运行中的任务不允许直接移除） */
export function dismissTask(id: string): void {
  const task = tasks.get(id);
  if (!task || task.state === 'running') return;
  tasks.delete(id);
  broadcast();
}
