import { formatBytes } from '@shared/media';
import type { PreviewCopyStatus } from '@shared/ipc';

interface PreviewCopyRowProps {
  status?: PreviewCopyStatus;
  compact?: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  onDelete: () => void;
}

/** 预览副本状态行（MED-08）：生成中/就绪/缺失/失败 + 对应操作 */
export default function PreviewCopyRow({
  status,
  compact = false,
  onGenerate,
  onCancel,
  onDelete,
}: PreviewCopyRowProps) {
  const state = status?.state ?? 'missing';
  const text =
    state === 'ready'
      ? `已就绪 · ${formatBytes(status?.sizeBytes ?? 0)}`
      : state === 'generating'
        ? `生成中 ${status?.progress ?? 0}%`
        : state === 'failed'
          ? '生成失败'
          : '未生成（需生成后预览）';

  return (
    <div className={compact ? 'preview-copy-row is-compact' : 'preview-copy-row'}>
      <span className={state === 'ready' ? 'badge badge-ok' : state === 'failed' ? 'badge badge-danger' : 'badge'}>
        预览副本
      </span>
      <span className={`preview-copy-text is-${state}`}>{text}</span>
      {state === 'generating' ? (
        <button type="button" className="button button-small button-ghost" onClick={onCancel}>
          取消
        </button>
      ) : state === 'ready' ? (
        <button type="button" className="button button-small button-ghost" onClick={onDelete}>
          删除
        </button>
      ) : (
        <button type="button" className="button button-small" onClick={onGenerate}>
          重建
        </button>
      )}
    </div>
  );
}
