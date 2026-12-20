import { useMemo, useState } from 'react';
import { LIMITS } from '@shared/constants';
import { estimateMaxSecondsFor10GB, formatBytes } from '@shared/media';
import { formatDuration } from '@shared/time';
import type { MediaAsset } from '@shared/types';
import type { PreviewCopyStatus } from '@shared/ipc';
import PreviewCopyRow from './PreviewCopyRow';

interface MediaPaneProps {
  assets: MediaAsset[];
  thumbnails: Record<string, string>;
  waveforms: Record<string, string>;
  missingAssetIds: string[];
  previewStatuses: Record<string, PreviewCopyStatus>;
  onImport: () => void;
  onAdd: (asset: MediaAsset) => void;
  onRelocate: (assetId: string) => void;
  onRemove: (asset: MediaAsset) => void;
  onGeneratePreview: (asset: MediaAsset) => void;
  onCancelPreview: (assetId: string) => void;
  onDeletePreview: (assetId: string) => void;
}

type MediaFilter = 'all' | 'video' | 'audio';

const FILTERS: { id: MediaFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'video', label: '视频' },
  { id: 'audio', label: '音频' },
];

/** 素材库（MED-01/MED-02）：导入、筛选、搜索、4K/编码标识、缺失处理与入轨入口 */
export default function MediaPane({
  assets,
  thumbnails,
  waveforms,
  missingAssetIds,
  previewStatuses,
  onImport,
  onAdd,
  onRelocate,
  onRemove,
  onGeneratePreview,
  onCancelPreview,
  onDeletePreview,
}: MediaPaneProps) {
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [keyword, setKeyword] = useState('');

  const missing = useMemo(() => new Set(missingAssetIds), [missingAssetIds]);

  /** 素材库最高码率对应的 10GB 时长估算（MED-02 提示） */
  const estimatedMinutes = useMemo(() => {
    const bitrates = assets
      .map((asset) => asset.bitrateBps)
      .filter((value): value is number => typeof value === 'number' && value > 0);
    if (bitrates.length === 0) return null;
    const seconds = estimateMaxSecondsFor10GB(Math.max(...bitrates));
    return seconds === null ? null : Math.round(seconds / 60);
  }, [assets]);

  const visible = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return assets.filter((asset) => {
      if (filter !== 'all' && asset.kind !== filter) return false;
      if (query && !asset.fileName.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [assets, filter, keyword]);

  return (
    <aside className="pane media-pane">
      <div className="pane-head">
        <h2 className="pane-title">素材库</h2>
        <span className="muted small">{assets.length} 个</span>
      </div>

      <button type="button" className="button button-primary block" onClick={onImport}>
        导入素材
      </button>
      <p className="hint small">支持 MP4 / MOV / M4V 与 MP3 / WAV / M4A，单个文件 ≤10GB，可多选。</p>

      <div className="media-filter">
        <div className="segmented" role="tablist" aria-label="素材类型筛选">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              className={filter === item.id ? 'segment is-active' : 'segment'}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <input
          className="input"
          type="search"
          placeholder="搜索文件名"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
      </div>

      <div className="media-list">
        {visible.length === 0 ? (
          <div className="empty-block">
            <p>{assets.length === 0 ? '暂无素材' : '没有匹配的素材'}</p>
            <small>导入本地视频或音频后，点击素材卡片上的“＋ 入轨”。</small>
          </div>
        ) : (
          visible.map((asset) => {
            const isMissing = missing.has(asset.id);
            const is4k = (asset.width ?? 0) >= 3840 || (asset.height ?? 0) >= 2160;
            const preview = thumbnails[asset.id] ?? waveforms[asset.id];
            return (
              <article key={asset.id} className={isMissing ? 'media-card is-missing' : 'media-card'}>
                <div className={asset.kind === 'audio' ? 'media-thumb is-audio' : 'media-thumb'}>
                  {preview ? (
                    <img src={preview} alt="" />
                  ) : (
                    <span className="media-thumb-placeholder">{asset.kind === 'video' ? '视频' : '音频'}</span>
                  )}
                  <span className="media-kind">{asset.kind === 'video' ? '视频' : '音频'}</span>
                </div>

                <div className="media-body">
                  <p className="media-name" title={asset.fileName}>
                    {asset.fileName}
                  </p>
                  <p className="media-meta">
                    {formatDuration(asset.durationMs)} · {formatBytes(asset.sizeBytes)}
                  </p>
                  <div className="media-badges">
                    {is4k ? <span className="badge badge-warm">4K</span> : null}
                    {asset.codec ? <span className="badge">{asset.codec.toUpperCase()}</span> : null}
                    {asset.fps && asset.fps > 30.5 ? <span className="badge">{Math.round(asset.fps)}fps</span> : null}
                    {asset.needsPreviewCopy ? <span className="badge badge-warm">预览副本</span> : null}
                    {isMissing ? <span className="badge badge-danger">素材缺失</span> : null}
                  </div>
                  {asset.note ? <p className="media-note">{asset.note}</p> : null}
                  {isMissing ? (
                    <p className="media-note danger">找不到原文件，可重新定位或移除（不影响项目其他片段）。</p>
                  ) : null}
                  {asset.needsPreviewCopy ? (
                    <PreviewCopyRow
                      status={previewStatuses[asset.id]}
                      onGenerate={() => onGeneratePreview(asset)}
                      onCancel={() => onCancelPreview(asset.id)}
                      onDelete={() => onDeletePreview(asset.id)}
                    />
                  ) : null}
                </div>

                <div className="media-actions">
                  {isMissing ? (
                    <>
                      <button type="button" className="button button-small" onClick={() => onRelocate(asset.id)}>
                        重新定位
                      </button>
                      <button type="button" className="button button-small button-ghost" onClick={() => onRemove(asset)}>
                        移除
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="button button-small button-primary" onClick={() => onAdd(asset)}>
                        ＋ 入轨
                      </button>
                      <button type="button" className="button button-small button-ghost" onClick={() => onRemove(asset)}>
                        移除
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>

      <div className="media-footnote">
        <p>项目上限 180 分钟 · 单文件 10GB；10GB ≈ 13–44 分钟（100–30Mbps）。</p>
        <p>高码率 4K 通常先触发单文件上限，而不是项目上限。</p>
        {estimatedMinutes !== null ? <p>当前最高码率素材对应 10GB 上限约 {estimatedMinutes} 分钟。</p> : null}
        <p className="muted small">长项目（&gt;{formatDuration(LIMITS.longProjectHintMs)}）导出与智能字幕处理时间随时长增长。</p>
      </div>
    </aside>
  );
}
