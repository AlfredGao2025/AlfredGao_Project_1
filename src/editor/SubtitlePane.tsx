import type { ProjectFile } from '@shared/types';
import { formatDuration, msToTimecode } from '@shared/time';
import { sortedSubtitles } from '@shared/subtitles';
import type { EditorSelection } from './selection';

interface SubtitlePaneProps {
  project: ProjectFile;
  playheadMs: number;
  selection: EditorSelection | null;
  onCreate: () => void;
  onSelect: (selection: EditorSelection) => void;
  onSeek: (ms: number) => void;
  onOpenStyle: () => void;
  onExportSrt: () => void;
  /** SRT 是否输出双语（原文 + 译文），默认勾选 */
  srtBilingual: boolean;
  onToggleSrtBilingual: (value: boolean) => void;
  onOpenAi: () => void;
}

/** 左侧「字幕」面板（SUB-01/03/04 + M3 智能字幕入口）：新建、列表定位、样式与 SRT 入口 */
export default function SubtitlePane({
  project,
  playheadMs,
  selection,
  onCreate,
  onSelect,
  onSeek,
  onOpenStyle,
  onExportSrt,
  srtBilingual,
  onToggleSrtBilingual,
  onOpenAi,
}: SubtitlePaneProps) {
  const subtitles = sortedSubtitles(project);

  return (
    <div className="subtitle-pane">
      <div className="pane-head">
        <h2 className="pane-title">字幕</h2>
        <span className="muted small">{subtitles.length} 条</span>
      </div>

      <div className="subtitle-actions">
        <button type="button" className="button button-primary block" onClick={onCreate}>
          ＋ 新建字幕（3s）
        </button>
        <button type="button" className="button block" onClick={onOpenAi}>
          智能字幕（本地识别 / 翻译）
        </button>
        <div className="subtitle-actions-row">
          <button type="button" className="button button-small" onClick={onOpenStyle}>
            样式
          </button>
          <button
            type="button"
            className="button button-small"
            onClick={onExportSrt}
            disabled={subtitles.length === 0}
          >
            导出 SRT
          </button>
        </div>
        <label className="checkbox-row small">
          <input
            type="checkbox"
            checked={srtBilingual}
            onChange={(event) => onToggleSrtBilingual(event.target.checked)}
          />
          <span>双语（原文+译文）</span>
        </label>
      </div>
      <p className="hint small">在播放头处新建；S1 不允许重叠，最短 1 帧。样式为项目级，默认随成片烧录。</p>

      <div className="subtitle-list">
        {subtitles.length === 0 ? (
          <div className="empty-block">
            <p>还没有字幕</p>
            <small>点击“＋ 新建字幕”在播放头处创建 3 秒字幕。</small>
          </div>
        ) : (
          subtitles.map((item, index) => {
            const active = selection?.kind === 'subtitle' && selection.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? 'subtitle-item is-active' : 'subtitle-item'}
                onClick={() => {
                  onSelect({ kind: 'subtitle', id: item.id });
                  onSeek(item.startMs);
                }}
              >
                <span className="subtitle-index">{index + 1}</span>
                <span className="subtitle-body">
                  <span className="subtitle-time">
                    {msToTimecode(item.startMs)} → {msToTimecode(item.endMs)}
                    <span className="muted"> · {formatDuration(item.endMs - item.startMs)}</span>
                  </span>
                  <span className="subtitle-text">
                    {item.translated && item.sourceText ? (
                      <>
                        <span className="subtitle-text-source">{item.sourceText.replace(/\n/g, ' ')}</span>
                        <span className="subtitle-text-translation">{item.text.replace(/\n/g, ' ')}</span>
                      </>
                    ) : (
                      item.text.replace(/\n/g, ' ')
                    )}
                  </span>
                </span>
                {item.translated ? <span className="badge badge-ok">译</span> : null}
                {item.translationFailed ? <span className="badge badge-danger">译失败</span> : null}
              </button>
            );
          })
        )}
      </div>

      <p className="hint small">
        播放头 {msToTimecode(playheadMs)} · 字幕样式作用于全部字幕，预览与导出 ASS 共用同一组参数。
      </p>
    </div>
  );
}
