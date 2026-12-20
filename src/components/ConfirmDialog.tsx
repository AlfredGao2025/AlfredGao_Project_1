import { useEffect } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  /** 额外提示（如“V1 不提供撤销”） */
  hint?: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 二次确认弹窗（V1 无撤销，删除项目/片段/素材必须先确认）。
 * 轻量自绘，不引入 UI 框架；Esc 取消、Enter 确认。
 */
export default function ConfirmDialog({
  open,
  title,
  description,
  hint,
  confirmText = '确认删除',
  cancelText = '取消',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
      if (event.key === 'Enter') onConfirm();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel, onConfirm]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="modal-title">{title}</h2>
        <p className="modal-description">{description}</p>
        {hint ? <p className="modal-hint">{hint}</p> : null}
        <div className="modal-actions">
          <button type="button" className="button button-ghost" onClick={onCancel}>
            {cancelText}
          </button>
          <button type="button" className="button button-danger" onClick={onConfirm}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
