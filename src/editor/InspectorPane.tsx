import { useEffect, useState } from 'react';
import { AUDIO, CANVAS, LIMITS } from '@shared/constants';
import { projectDurationMs } from '@shared/project';
import { audioClipSpans, videoClipSpans, MIN_CLIP_MS, type ClipSpan } from '@shared/timeline';
import { formatDuration, msToTimecode } from '@shared/time';
import type { MediaAsset, ProjectFile } from '@shared/types';
import type { PreviewCopyStatus } from '@shared/ipc';
import PreviewCopyRow from './PreviewCopyRow';
import type { EditorSelection } from './selection';

/** 片段在时间线上的起止展示 */
function clipDurationLabel(span: ClipSpan<unknown>): string {
  return `${msToTimecode(span.startMs)} – ${msToTimecode(span.endMs)}`;
}

interface InspectorPaneProps {
  project: ProjectFile;
  selection: EditorSelection | null;
  missingAssetIds: string[];
  previewStatuses: Record<string, PreviewCopyStatus>;
  onUpdateAudio: (patch: { volume?: number; fadeInMs?: number; fadeOutMs?: number }) => void;
  onGeneratePreview: (asset: MediaAsset) => void;
  onCancelPreview: (assetId: string) => void;
  onDeletePreview: (assetId: string) => void;
  onMoveVideo: (direction: -1 | 1) => void;
  onMoveAudio: (deltaMs: number) => void;
  onSplit: () => void;
  onDelete: () => void;
  onRelocate: (assetId: string) => void;
  onSubtitleText: (text: string) => void;
  onSubtitleTiming: (patch: { startMs?: number; durationMs?: number }) => void;
  onNudgeSubtitle: (action: 'left' | 'right' | 'shorter' | 'longer') => void;
  onMergeSubtitle: () => void;
  onSplitSubtitle: () => void;
  /** 单条重译：返回结果消息，不抛出到 UI */
  onRetranslateSubtitle: () => Promise<{ ok: boolean; message: string }>;
}

/** 检查器（03 §3.4）：片段属性、音量/淡入淡出（AUD-01）与编辑按钮 */
export default function InspectorPane({
  project,
  selection,
  missingAssetIds,
  previewStatuses,
  onUpdateAudio,
  onGeneratePreview,
  onCancelPreview,
  onDeletePreview,
  onMoveVideo,
  onMoveAudio,
  onSplit,
  onDelete,
  onRelocate,
  onSubtitleText,
  onSubtitleTiming,
  onNudgeSubtitle,
  onMergeSubtitle,
  onSplitSubtitle,
  onRetranslateSubtitle,
}: InspectorPaneProps) {
  const subtitle =
    selection?.kind === 'subtitle' ? project.subtitles.find((item) => item.id === selection.id) : undefined;
  const [textDraft, setTextDraft] = useState(subtitle?.text ?? '');
  const [retranslating, setRetranslating] = useState(false);
  const [retranslateNotice, setRetranslateNotice] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (subtitle) setTextDraft(subtitle.text);
  }, [subtitle?.id, subtitle?.text]);

  useEffect(() => {
    setRetranslateNotice(null);
  }, [subtitle?.id]);

  if (selection?.kind === 'subtitle') {
    if (!subtitle) {
      return (
        <aside className="pane inspector-pane">
          <h2 className="pane-title">检查器</h2>
          <p className="muted">字幕已不存在，请重新选择。</p>
        </aside>
      );
    }
    const durationSec = (subtitle.endMs - subtitle.startMs) / 1000;
    return (
      <aside className="pane inspector-pane">
        <div className="pane-head">
          <h2 className="pane-title">检查器</h2>
          <span className="track-tag track-tag-subtitle">S1 字幕</span>
        </div>

        {subtitle.sourceText ? (
          <div className="field">
            <div className="field-head">
              <span>原文（只读）</span>
              <span className="field-value">{subtitle.sourceLang ?? subtitle.lang}</span>
            </div>
            <div className="subtitle-source">{subtitle.sourceText}</div>
          </div>
        ) : null}

        <div className="field">
          <div className="field-head">
            <label htmlFor="subtitle-text">{subtitle.sourceText ? '译文（可编辑）' : '文本'}</label>
            <span className="field-value">
              {subtitle.startMs / 1000}s – {subtitle.endMs / 1000}s
            </span>
          </div>
          <textarea
            id="subtitle-text"
            className="textarea"
            rows={3}
            value={textDraft}
            onChange={(event) => setTextDraft(event.target.value)}
            onBlur={() => {
              if (textDraft.trim().length === 0 || textDraft === subtitle.text) {
                setTextDraft(subtitle.text);
                return;
              }
              onSubtitleText(textDraft);
            }}
          />
          <p className="hint small">
            {subtitle.sourceText
              ? '原文只读；译文可编辑，空内容失焦会恢复上一个有效译文。'
              : '空内容失焦会恢复上一个有效文本。'}
          </p>
        </div>

        {subtitle.translationFailed ? (
          <p className="inline-error">上次翻译失败，已保留原文；可重试失败项或手动编辑译文。</p>
        ) : null}

        {subtitle.sourceText ? (
          <div className="inspector-actions">
            <button
              type="button"
              className="button button-small"
              disabled={retranslating}
              onClick={() => {
                setRetranslating(true);
                setRetranslateNotice(null);
                void onRetranslateSubtitle()
                  .then((result) => setRetranslateNotice(result))
                  .finally(() => setRetranslating(false));
              }}
            >
              {retranslating ? '重译中…' : '重新翻译本条'}
            </button>
          </div>
        ) : null}
        {retranslateNotice ? (
          <p className={retranslateNotice.ok ? 'hint small' : 'inline-error'}>
            {retranslateNotice.message}
          </p>
        ) : null}
        {subtitle.sourceText ? (
          <p className="hint small">单条重译只更新该条译文，原文与时间不变；可使用本地 Opus-MT 或演示引擎。</p>
        ) : null}

        <div className="subtitle-time-grid">
          <label className="field">
            <span className="field-head">
              <span>开始（秒）</span>
            </span>
            <input
              className="input"
              type="number"
              min={0}
              step={0.0333}
              value={Number((subtitle.startMs / 1000).toFixed(2))}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) onSubtitleTiming({ startMs: value * 1000 });
              }}
            />
          </label>
          <label className="field">
            <span className="field-head">
              <span>时长（秒）</span>
            </span>
            <input
              className="input"
              type="number"
              min={0.033}
              step={0.0333}
              value={Number(durationSec.toFixed(2))}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value)) onSubtitleTiming({ durationMs: value * 1000 });
              }}
            />
          </label>
        </div>

        <div className="inspector-actions">
          <button type="button" className="button button-small" onClick={() => onNudgeSubtitle('left')}>
            前移 0.1s
          </button>
          <button type="button" className="button button-small" onClick={() => onNudgeSubtitle('right')}>
            后移 0.1s
          </button>
          <button type="button" className="button button-small" onClick={() => onNudgeSubtitle('shorter')}>
            缩短 0.1s
          </button>
          <button type="button" className="button button-small" onClick={() => onNudgeSubtitle('longer')}>
            延长 0.1s
          </button>
        </div>

        <div className="inspector-actions">
          <button type="button" className="button button-small" onClick={onMergeSubtitle}>
            合并下一条
          </button>
          <button type="button" className="button button-small" onClick={onSplitSubtitle}>
            拆分
          </button>
          <button type="button" className="button button-small button-danger-ghost" onClick={onDelete}>
            删除
          </button>
        </div>

        <p className="hint small">
          样式为项目级，请在左侧「字幕 → 样式」统一设置；拆分优先按播放头，其次按中点；合并保留原文字段。
        </p>
        <p className="hint small">字幕直接删除（无波纹），删除前二次确认。</p>
      </aside>
    );
  }

  if (!selection) {
    return (
      <aside className="pane inspector-pane">
        <h2 className="pane-title">检查器</h2>
        <dl className="kv">
          <div>
            <dt>画布</dt>
            <dd>
              {CANVAS.width} × {CANVAS.height} · {CANVAS.fps}fps
            </dd>
          </div>
          <div>
            <dt>项目时长</dt>
            <dd>{formatDuration(projectDurationMs(project))}</dd>
          </div>
          <div>
            <dt>上限</dt>
            <dd>{formatDuration(LIMITS.maxProjectMs)}</dd>
          </div>
          <div>
            <dt>片段</dt>
            <dd>
              V1 {project.videoClips.length} · A1 {project.audioClips.length}
            </dd>
          </div>
        </dl>
        <p className="hint">选中时间线上的片段后，可在此调整音量、淡入淡出并执行前移/后移/分割/删除。</p>
        <p className="hint">V1 不提供撤销/重做，删除前会二次确认。</p>
      </aside>
    );
  }

  const videoSpan = selection.kind === 'video' ? videoClipSpans(project).find((span) => span.clip.id === selection.id) : undefined;
  const audioSpan = selection.kind === 'audio' ? audioClipSpans(project).find((span) => span.clip.id === selection.id) : undefined;
  const span = videoSpan ?? audioSpan;

  if (!span) {
    return (
      <aside className="pane inspector-pane">
        <h2 className="pane-title">检查器</h2>
        <p className="muted">片段已不存在，请重新选择。</p>
      </aside>
    );
  }

  const { clip } = span;
  const asset = project.media.find((item) => item.id === clip.assetId);
  const isMissing = asset ? missingAssetIds.includes(asset.id) : true;
  const durationMs = span.endMs - span.startMs;
  const maxFadeSec = Math.min(AUDIO.maxFadeMs, Math.floor(durationMs / 2)) / 1000;
  const is4k = (asset?.width ?? 0) >= 3840 || (asset?.height ?? 0) >= 2160;
  const remainingMs = asset ? Math.max(0, asset.durationMs - clip.sourceOutMs) : 0;

  return (
    <aside className="pane inspector-pane">
      <div className="pane-head">
        <h2 className="pane-title">检查器</h2>
        <span className={selection.kind === 'video' ? 'track-tag track-tag-video' : 'track-tag track-tag-audio'}>
          {selection.kind === 'video' ? 'V1' : 'A1'}
        </span>
      </div>

      <p className="inspector-name" title={asset?.fileName}>
        {asset?.fileName ?? '素材缺失'}
      </p>
      <div className="media-badges">
        {is4k ? <span className="badge badge-warm">4K</span> : null}
        {asset?.codec ? <span className="badge">{asset.codec.toUpperCase()}</span> : null}
        {isMissing ? <span className="badge badge-danger">素材缺失</span> : null}
      </div>

      {asset?.needsPreviewCopy ? (
        <PreviewCopyRow
          compact
          status={previewStatuses[asset.id]}
          onGenerate={() => onGeneratePreview(asset)}
          onCancel={() => onCancelPreview(asset.id)}
          onDelete={() => onDeletePreview(asset.id)}
        />
      ) : null}

      {isMissing ? (
        <div className="inline-warning">
          <span>原文件已找不到，预览与导出会失败。</span>
          <button type="button" className="button button-small" onClick={() => onRelocate(clip.assetId)}>
            重新定位
          </button>
        </div>
      ) : null}

      <dl className="kv">
        <div>
          <dt>时间线</dt>
          <dd>{clipDurationLabel(span)}</dd>
        </div>
        <div>
          <dt>时长</dt>
          <dd>{formatDuration(durationMs)}</dd>
        </div>
        <div>
          <dt>源入点</dt>
          <dd>{msToTimecode(clip.sourceInMs)}</dd>
        </div>
        <div>
          <dt>源出点</dt>
          <dd>{msToTimecode(clip.sourceOutMs)}</dd>
        </div>
        <div>
          <dt>素材余量</dt>
          <dd>{formatDuration(remainingMs)}</dd>
        </div>
      </dl>

      <div className="field">
        <div className="field-head">
          <label htmlFor="clip-volume">音量</label>
          <span className="field-value">{Math.round(clip.volume * 100)}%</span>
        </div>
        <input
          id="clip-volume"
          type="range"
          min={0}
          max={200}
          step={5}
          value={Math.round(clip.volume * 100)}
          onChange={(event) => onUpdateAudio({ volume: Number(event.target.value) / 100 })}
        />
        <p className="hint small">0–200%；预览中 &gt;100% 只按 100% 播放，导出按实际音量映射。</p>
      </div>

      <div className="field">
        <div className="field-head">
          <label htmlFor="clip-fade-in">淡入</label>
          <span className="field-value">{(clip.fadeInMs / 1000).toFixed(1)}s</span>
        </div>
        <input
          id="clip-fade-in"
          type="range"
          min={0}
          max={maxFadeSec}
          step={0.1}
          value={Math.min(clip.fadeInMs / 1000, maxFadeSec)}
          onChange={(event) => onUpdateAudio({ fadeInMs: Math.round(Number(event.target.value) * 1000) })}
        />
      </div>

      <div className="field">
        <div className="field-head">
          <label htmlFor="clip-fade-out">淡出</label>
          <span className="field-value">{(clip.fadeOutMs / 1000).toFixed(1)}s</span>
        </div>
        <input
          id="clip-fade-out"
          type="range"
          min={0}
          max={maxFadeSec}
          step={0.1}
          value={Math.min(clip.fadeOutMs / 1000, maxFadeSec)}
          onChange={(event) => onUpdateAudio({ fadeOutMs: Math.round(Number(event.target.value) * 1000) })}
        />
        <p className="hint small">
          淡入/淡出各自 ≤{AUDIO.maxFadeMs / 1000}s，且不超过片段一半（当前上限 {maxFadeSec.toFixed(1)}s）。
        </p>
      </div>

      <div className="inspector-actions">
        {selection.kind === 'video' ? (
          <>
            <button type="button" className="button button-small" onClick={() => onMoveVideo(-1)}>
              前移
            </button>
            <button type="button" className="button button-small" onClick={() => onMoveVideo(1)}>
              后移
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button button-small" onClick={() => onMoveAudio(-1000)}>
              左移 1s
            </button>
            <button type="button" className="button button-small" onClick={() => onMoveAudio(1000)}>
              右移 1s
            </button>
          </>
        )}
        <button type="button" className="button button-small" onClick={onSplit}>
          在播放头分割
        </button>
        <button type="button" className="button button-small button-danger-ghost" onClick={onDelete}>
          删除
        </button>
      </div>

      <p className="hint small">
        最短 1 帧（{MIN_CLIP_MS}ms）；V1 删除后后续片段前移，A1 删除后同轨后续片段前移；删除需确认。
      </p>
    </aside>
  );
}
