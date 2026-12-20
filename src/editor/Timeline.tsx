import {
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { formatDuration, msToTimecode, snapMsToFrame } from '@shared/time';
import { projectDurationMs } from '@shared/project';
import { audioClipSpans, videoClipSpans } from '@shared/timeline';
import type { AudioClip, ProjectFile } from '@shared/types';
import { sortedSubtitles } from '@shared/subtitles';
import type { EditorSelection } from './selection';

/** 每秒像素（时间线宽度随项目时长自动撑开） */
const PPS = 32;
/** 时间线最小展示时长 12 秒 */
const MIN_TIMELINE_MS = 12_000;

interface TimelineProps {
  project: ProjectFile;
  playheadMs: number;
  selection: EditorSelection | null;
  missingAssetIds: string[];
  onSelect: (selection: EditorSelection | null) => void;
  onSeek: (ms: number) => void;
  onTrim: (kind: 'video' | 'audio', clipId: string, edge: 'start' | 'end', deltaMs: number) => void;
  onMoveAudio: (clipId: string, deltaMs: number) => void;
  onReorderVideo: (clipId: string, targetIndex: number) => void;
  onSplit: () => void;
  onDelete: () => void;
  onMoveVideo: (direction: -1 | 1) => void;
}

function msToPx(ms: number): number {
  return (ms / 1000) * PPS;
}

/** 时间线（TL-02）：V1 无空隙、A1 自由起点，S1 只读展示（字幕在 M2 接入） */
export default function Timeline({
  project,
  playheadMs,
  selection,
  missingAssetIds,
  onSelect,
  onSeek,
  onTrim,
  onMoveAudio,
  onReorderVideo,
  onSplit,
  onDelete,
  onMoveVideo,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const totalMs = Math.max(projectDurationMs(project), MIN_TIMELINE_MS);
  const totalPx = msToPx(totalMs) + 120;

  const videoSpans = useMemo(() => videoClipSpans(project), [project]);
  const audioSpans = useMemo(() => audioClipSpans(project), [project]);
  const subtitleItems = useMemo(() => sortedSubtitles(project), [project]);
  const assetById = useMemo(
    () => new Map(project.media.map((asset) => [asset.id, asset])),
    [project.media],
  );
  const missing = useMemo(() => new Set(missingAssetIds), [missingAssetIds]);

  const selectedVideo = selection?.kind === 'video' ? selection.id : null;
  const selectedAudio = selection?.kind === 'audio' ? selection.id : null;
  const selectedSubtitle = selection?.kind === 'subtitle' ? selection.id : null;

  /** 点击轨道空白：移动播放头（帧对齐）并取消选中 */
  const seekFromEvent = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    onSeek(snapMsToFrame(Math.max(0, event.clientX - rect.left) / PPS * 1000));
    onSelect(null);
  };

  /** 裁剪手柄：按下后按鼠标位移换算为毫秒裁剪量（正数收缩） */
  const startTrim = (
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: 'video' | 'audio',
    clipId: string,
    edge: 'start' | 'end',
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);

    const finish = (upEvent: PointerEvent) => {
      target.removeEventListener('pointerup', finish);
      const dx = upEvent.clientX - startX;
      if (Math.abs(dx) < 2) return;
      // 起点手柄向右 = 收缩；终点手柄向左 = 收缩
      const amount = edge === 'start' ? dx : -dx;
      onTrim(kind, clipId, edge, snapMsToFrame((amount / PPS) * 1000));
    };
    target.addEventListener('pointerup', finish);
  };

  /** A1 拖动：松手后按位移移动片段（允许空隙，重叠会被拒绝） */
  const startAudioDrag = (event: ReactPointerEvent<HTMLDivElement>, clip: AudioClip) => {
    event.stopPropagation();
    const startX = event.clientX;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    onSelect({ kind: 'audio', id: clip.id });

    const finish = (upEvent: PointerEvent) => {
      target.removeEventListener('pointerup', finish);
      const dx = upEvent.clientX - startX;
      if (Math.abs(dx) < 4) return;
      onMoveAudio(clip.id, snapMsToFrame((dx / PPS) * 1000));
    };
    target.addEventListener('pointerup', finish);
  };

  const rulerTicks = useMemo(() => {
    const seconds = Math.ceil(totalMs / 1000);
    const step = seconds > 120 ? 30 : seconds > 30 ? 10 : 5;
    const ticks: number[] = [];
    for (let second = 0; second <= seconds; second += step) ticks.push(second);
    return ticks;
  }, [totalMs]);

  return (
    <section className="timeline">
      <div className="timeline-header">
        <h2 className="pane-title">时间线</h2>
        <div className="timeline-tools">
          <button
            type="button"
            className="button button-small"
            onClick={onMoveVideo.bind(null, -1)}
            disabled={!selectedVideo}
            title="选中视频片段时可用"
          >
            前移
          </button>
          <button
            type="button"
            className="button button-small"
            onClick={onMoveVideo.bind(null, 1)}
            disabled={!selectedVideo}
            title="选中视频片段时可用"
          >
            后移
          </button>
          <button type="button" className="button button-small" onClick={onSplit} title="快捷键 S">
            分割
          </button>
          <button
            type="button"
            className="button button-small button-danger-ghost"
            onClick={onDelete}
            disabled={!selection}
            title="删除需二次确认（V1 无撤销）"
          >
            删除
          </button>
        </div>
        <span className="muted small">
          V1 顺序紧凑无空隙 · A1 自由起点不重叠 · 播放头 {msToTimecode(playheadMs)}
        </span>
      </div>

      <div className="timeline-body">
        <div className="track-labels">
          <div className="track-label-spacer" />
          <div className="track-label">
            <span className="track-tag track-tag-video">V1</span>
            <span>视频</span>
          </div>
          <div className="track-label">
            <span className="track-tag track-tag-subtitle">S1</span>
            <span>字幕</span>
          </div>
          <div className="track-label">
            <span className="track-tag track-tag-audio">A1</span>
            <span>音频</span>
          </div>
        </div>

        <div className="timeline-scroll" ref={scrollRef}>
          <div className="timeline-canvas" style={{ width: totalPx }}>
            <div className="ruler">
              {rulerTicks.map((second) => (
                <span key={second} className="ruler-tick" style={{ left: msToPx(second * 1000) }}>
                  {formatDuration(second * 1000)}
                </span>
              ))}
            </div>

            <div className="lane lane-video" onClick={seekFromEvent}>
              {videoSpans.map((span) => {
                const asset = assetById.get(span.clip.assetId);
                const isMissing = asset ? missing.has(asset.id) : true;
                const isSelected = selectedVideo === span.clip.id;
                const is4k = (asset?.width ?? 0) >= 3840 || (asset?.height ?? 0) >= 2160;
                return (
                  <div
                    key={span.clip.id}
                    className={[
                      'clip clip-video',
                      isSelected ? 'is-selected' : '',
                      isMissing ? 'is-missing' : '',
                      dragOverIndex === span.index ? 'is-drop-target' : '',
                    ].join(' ')}
                    style={{ left: msToPx(span.startMs), width: Math.max(msToPx(span.endMs - span.startMs), 18) }}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', span.clip.id);
                      event.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(event) => {
                      event.preventDefault();
                      setDragOverIndex(span.index);
                    }}
                    onDragLeave={() => setDragOverIndex((prev) => (prev === span.index ? null : prev))}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragOverIndex(null);
                      const draggedId = event.dataTransfer.getData('text/plain');
                      if (draggedId) onReorderVideo(draggedId, span.index);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect({ kind: 'video', id: span.clip.id });
                      onSeek(span.startMs);
                    }}
                    title={asset ? `${asset.fileName} · ${msToTimecode(span.startMs)} – ${msToTimecode(span.endMs)}` : '素材缺失'}
                  >
                    <button
                      type="button"
                      className="trim-handle trim-start"
                      aria-label="裁剪入点"
                      onPointerDown={(event) => startTrim(event, 'video', span.clip.id, 'start')}
                    />
                    <div className="clip-content">
                      <span className="clip-name">{asset?.fileName ?? '素材缺失'}</span>
                      <span className="clip-meta">
                        {formatDuration(span.endMs - span.startMs)}
                        {is4k ? ' · 4K' : ''}
                        {span.clip.volume !== 1 ? ` · 音量 ${Math.round(span.clip.volume * 100)}%` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="trim-handle trim-end"
                      aria-label="裁剪出点"
                      onPointerDown={(event) => startTrim(event, 'video', span.clip.id, 'end')}
                    />
                  </div>
                );
              })}
              {videoSpans.length === 0 ? (
                <span className="lane-empty">V1 为空：导入素材后点“＋ 入轨”自动紧凑追加</span>
              ) : null}
            </div>

            <div className="lane lane-subtitle" onClick={seekFromEvent}>
              {subtitleItems.map((item) => {
                const isSelected = selectedSubtitle === item.id;
                return (
                  <div
                    key={item.id}
                    className={isSelected ? 'clip clip-subtitle is-selected' : 'clip clip-subtitle'}
                    style={{ left: msToPx(item.startMs), width: Math.max(msToPx(item.endMs - item.startMs), 18) }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect({ kind: 'subtitle', id: item.id });
                      onSeek(item.startMs);
                    }}
                    title={`${item.text} · ${msToTimecode(item.startMs)} – ${msToTimecode(item.endMs)}`}
                  >
                    <div className="clip-content">
                      <span className="clip-name">{item.text.replace(/\n/g, ' ') || '（空）'}</span>
                      <span className="clip-meta">{formatDuration(item.endMs - item.startMs)}</span>
                    </div>
                  </div>
                );
              })}
              {subtitleItems.length === 0 ? (
                <span className="lane-empty">S1 为空：在左侧“字幕”面板点“＋ 新建字幕”</span>
              ) : null}
            </div>

            <div className="lane lane-audio" onClick={seekFromEvent}>
              {audioSpans.map((span) => {
                const asset = assetById.get(span.clip.assetId);
                const isMissing = asset ? missing.has(asset.id) : true;
                const isSelected = selectedAudio === span.clip.id;
                return (
                  <div
                    key={span.clip.id}
                    className={[
                      'clip clip-audio',
                      isSelected ? 'is-selected' : '',
                      isMissing ? 'is-missing' : '',
                    ].join(' ')}
                    style={{ left: msToPx(span.startMs), width: Math.max(msToPx(span.endMs - span.startMs), 18) }}
                    onPointerDown={(event) => startAudioDrag(event, span.clip)}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect({ kind: 'audio', id: span.clip.id });
                      onSeek(span.startMs);
                    }}
                    title={asset ? `${asset.fileName} · ${msToTimecode(span.startMs)} – ${msToTimecode(span.endMs)}` : '素材缺失'}
                  >
                    <button
                      type="button"
                      className="trim-handle trim-start"
                      aria-label="裁剪入点"
                      onPointerDown={(event) => startTrim(event, 'audio', span.clip.id, 'start')}
                    />
                    <div className="clip-content">
                      <span className="clip-name">{asset?.fileName ?? '素材缺失'}</span>
                      <span className="clip-meta">
                        {formatDuration(span.endMs - span.startMs)}
                        {span.clip.startMs > 0 ? ` · 起点 ${formatDuration(span.clip.startMs)}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="trim-handle trim-end"
                      aria-label="裁剪出点"
                      onPointerDown={(event) => startTrim(event, 'audio', span.clip.id, 'end')}
                    />
                  </div>
                );
              })}
              {audioSpans.length === 0 ? (
                <span className="lane-empty">A1 为空：音频素材可选播放头位置落轨，不循环</span>
              ) : null}
            </div>

            <div className="playhead" style={{ left: msToPx(playheadMs) }} aria-hidden="true">
              <span className="playhead-handle" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
