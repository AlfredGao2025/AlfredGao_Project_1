import { useEffect, useState } from 'react';
import { DEFAULT_SUBTITLE_STYLE, LIMITS } from '@shared/constants';
import type { SubtitleStyle } from '@shared/types';

interface SubtitleStyleDialogProps {
  open: boolean;
  style: SubtitleStyle;
  previewText: string;
  onSave: (style: SubtitleStyle) => void;
  onClose: () => void;
}

const POSITIONS: { id: SubtitleStyle['position']; label: string }[] = [
  { id: 'bottom', label: '底部' },
  { id: 'top', label: '顶部' },
  { id: 'center', label: '居中' },
];

/** 项目级字幕样式弹窗（SUB-03）：预览与 ASS 生成共用同一组参数 */
export default function SubtitleStyleDialog({
  open,
  style,
  previewText,
  onSave,
  onClose,
}: SubtitleStyleDialogProps) {
  const [draft, setDraft] = useState<SubtitleStyle>(style);

  useEffect(() => {
    if (open) setDraft(style);
  }, [open, style]);

  if (!open) return null;

  const patch = (next: Partial<SubtitleStyle>) => setDraft((prev) => ({ ...prev, ...next }));
  const previewScale = 0.36;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal-title">字幕样式（项目级）</h2>
        <p className="modal-description">样式作用于 S1 全部字幕；预览与导出 ASS 使用同一组参数，4K 导出按 2× 比例。</p>

        <div className="style-preview">
          <div className={`style-preview-text is-${draft.position}`}>
            <span
              className={draft.backgroundBar ? 'style-preview-badge has-bg' : 'style-preview-badge'}
              style={{
                color: draft.color,
                fontSize: `${draft.fontSize * previewScale}px`,
                WebkitTextStrokeWidth: `${draft.outlineWidth * previewScale}px`,
                WebkitTextStrokeColor: draft.outlineColor,
              }}
            >
              {previewText || '字幕预览效果'}
            </span>
          </div>
        </div>

        <div className="field">
          <div className="field-head">
            <label htmlFor="style-font-size">字号（@1080p）</label>
            <span className="field-value">{draft.fontSize}px</span>
          </div>
          <input
            id="style-font-size"
            type="range"
            min={LIMITS.subtitleFontSizeMin}
            max={LIMITS.subtitleFontSizeMax}
            step={1}
            value={draft.fontSize}
            onChange={(event) => patch({ fontSize: Number(event.target.value) })}
          />
        </div>

        <div className="style-grid">
          <label className="style-color">
            <span>文字颜色</span>
            <input type="color" value={draft.color} onChange={(event) => patch({ color: event.target.value })} />
          </label>
          <label className="style-color">
            <span>描边颜色</span>
            <input
              type="color"
              value={draft.outlineColor}
              onChange={(event) => patch({ outlineColor: event.target.value })}
            />
          </label>
        </div>

        <div className="field">
          <div className="field-head">
            <label htmlFor="style-outline">描边宽度</label>
            <span className="field-value">{draft.outlineWidth}px</span>
          </div>
          <input
            id="style-outline"
            type="range"
            min={0}
            max={LIMITS.subtitleOutlineMax}
            step={1}
            value={draft.outlineWidth}
            onChange={(event) => patch({ outlineWidth: Number(event.target.value) })}
          />
        </div>

        <div className="field">
          <div className="field-head">
            <span>位置</span>
          </div>
          <div className="segmented">
            {POSITIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={draft.position === item.id ? 'segment is-active' : 'segment'}
                onClick={() => patch({ position: item.id })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={draft.backgroundBar}
            onChange={(event) => patch({ backgroundBar: event.target.checked })}
          />
          <span>显示背景条</span>
        </label>

        <p className="hint small">V1 固定字体 Noto Sans SC，不做字体导入与逐字动画。</p>

        <div className="modal-actions">
          <button
            type="button"
            className="button button-ghost"
            onClick={() => {
              // 仅重置弹窗草稿，点“保存样式”后才写入项目
              setDraft({ ...DEFAULT_SUBTITLE_STYLE });
            }}
          >
            恢复默认
          </button>
          <button type="button" className="button button-ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="button button-primary" onClick={() => onSave(draft)}>
            保存样式
          </button>
        </div>
      </div>
    </div>
  );
}
