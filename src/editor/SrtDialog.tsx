interface SrtDialogProps {
  open: boolean;
  content: string;
  onDownload: () => void;
  onClose: () => void;
}

/** SRT 预览与下载（SUB-04）：UTF-8、不写样式 */
export default function SrtDialog({ open, content, onDownload, onClose }: SrtDialogProps) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal-title">导出 SRT 字幕</h2>
        <p className="modal-description">UTF-8 编码，按开始时间排序，不含样式；可在其他播放器或剪辑软件中使用。</p>
        <pre className="srt-preview">{content}</pre>
        <div className="modal-actions">
          <button type="button" className="button button-ghost" onClick={onClose}>
            关闭
          </button>
          <button type="button" className="button button-primary" onClick={onDownload}>
            下载 .srt
          </button>
        </div>
      </div>
    </div>
  );
}
