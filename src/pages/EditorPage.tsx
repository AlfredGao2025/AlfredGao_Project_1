import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CANVAS } from '@shared/constants';
import { isLongProject, projectDurationMs } from '@shared/project';
import {
  appendAssetToTimeline,
  countAssetUsage,
  moveAudioClip,
  moveVideoClip,
  moveVideoClipToIndex,
  rippleDeleteClip,
  splitClipsAt,
  trimAudioClip,
  trimVideoClip,
  updateClipAudio,
  type Selection,
} from '@shared/timeline';
import { formatDuration, msToTimecode } from '@shared/time';
import type { MediaAsset } from '@shared/types';
import ConfirmDialog from '../components/ConfirmDialog';
import MediaPane from '../editor/MediaPane';
import PreviewPane from '../editor/PreviewPane';
import InspectorPane from '../editor/InspectorPane';
import Timeline from '../editor/Timeline';
import { usePreviewCopies } from '../editor/usePreviewCopies';
import { saveStateText, useEditorProject } from '../editor/useEditorProject';

/** 编辑器（M1）：素材库 + 固定 1080p 预览 + 检查器 + V1/A1/S1 时间线 */
export default function EditorPage() {
  const [searchParams] = useSearchParams();
  const projectId = searchParams.get('project');
  const editor = useEditorProject(projectId);
  const {
    project,
    loading,
    loadError,
    thumbnails,
    waveforms,
    missingAssetIds,
    saveState,
    lastSavedAt,
    importMedia,
    relocateAsset,
    removeMediaAsset,
    applyEdit,
  } = editor;

  const [playheadMs, setPlayheadMs] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Selection | null>(null);
  const [pendingRemoveAsset, setPendingRemoveAsset] = useState<MediaAsset | null>(null);
  const previewCopies = usePreviewCopies(project);

  // 切换项目时重置播放头与选中
  useEffect(() => {
    setPlayheadMs(0);
    setSelection(null);
    setPendingDelete(null);
    setPendingRemoveAsset(null);
  }, [projectId]);

  const seek = useCallback((ms: number) => setPlayheadMs(Math.max(0, Math.round(ms))), []);

  /** 导入后自动为 H.265 4K 8bit 源生成 1080p 预览副本（MED-08） */
  const handleImport = useCallback(async () => {
    const fresh = await importMedia();
    for (const asset of fresh) {
      if (asset.needsPreviewCopy) void previewCopies.generate(asset);
    }
  }, [importMedia, previewCopies]);

  // 删除/裁剪导致项目变短时，把播放头收回末尾，避免停在空画面上
  useEffect(() => {
    if (!project) return;
    const max = projectDurationMs(project);
    setPlayheadMs((prev) => (prev > max ? max : prev));
  }, [project]);

  const addAsset = useCallback(
    (asset: MediaAsset) => {
      const result = applyEdit((current) => appendAssetToTimeline(current, asset, playheadMs));
      if (!result || !result.ok) return;
      const next = result.project;
      const timelineSelection: Selection | null =
        asset.kind === 'video'
          ? next.videoClips.length > 0
            ? { kind: 'video', id: next.videoClips[next.videoClips.length - 1].id }
            : null
          : next.audioClips.length > 0
            ? { kind: 'audio', id: next.audioClips[next.audioClips.length - 1].id }
            : null;
      setSelection(timelineSelection);
      if (result.placedStartMs !== undefined) setPlayheadMs(result.placedStartMs);
    },
    [applyEdit, playheadMs],
  );

  const handleTrim = useCallback(
    (kind: 'video' | 'audio', clipId: string, edge: 'start' | 'end', deltaMs: number) => {
      applyEdit((current) =>
        kind === 'video' ? trimVideoClip(current, clipId, edge, deltaMs) : trimAudioClip(current, clipId, edge, deltaMs),
      );
    },
    [applyEdit],
  );

  const handleSplit = useCallback(() => {
    applyEdit((current) => splitClipsAt(current, playheadMs, selection));
  }, [applyEdit, playheadMs, selection]);

  const handleMoveVideo = useCallback(
    (direction: -1 | 1) => {
      if (selection?.kind !== 'video') return;
      applyEdit((current) => moveVideoClip(current, selection.id, direction));
    },
    [applyEdit, selection],
  );

  const handleMoveAudio = useCallback(
    (deltaMs: number) => {
      if (selection?.kind !== 'audio') return;
      applyEdit((current) => moveAudioClip(current, selection.id, deltaMs));
    },
    [applyEdit, selection],
  );

  const handleUpdateAudio = useCallback(
    (patch: { volume?: number; fadeInMs?: number; fadeOutMs?: number }) => {
      if (!selection) return;
      applyEdit((current) => updateClipAudio(current, selection, patch));
    },
    [applyEdit, selection],
  );

  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    const result = applyEdit((current) => rippleDeleteClip(current, pendingDelete));
    if (result?.ok) setSelection(null);
    setPendingDelete(null);
  }, [applyEdit, pendingDelete]);

  const confirmRemoveAsset = useCallback(() => {
    if (!pendingRemoveAsset) return;
    removeMediaAsset(pendingRemoveAsset.id);
    setSelection(null);
    setPendingRemoveAsset(null);
  }, [pendingRemoveAsset, removeMediaAsset]);

  // 快捷键：S 分割、Delete 删除（需确认）；输入框内不拦截
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pendingDelete || pendingRemoveAsset) return;
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        handleSplit();
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selection) {
        event.preventDefault();
        setPendingDelete(selection);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSplit, selection, pendingDelete, pendingRemoveAsset]);

  if (loading) {
    return (
      <div className="page">
        <p className="muted">正在打开项目…</p>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="page">
        <section className="panel">
          <h2 className="panel-title">无法打开项目</h2>
          <p>{loadError ?? '项目不存在'}</p>
          <Link className="button" to="/">
            返回首页
          </Link>
        </section>
      </div>
    );
  }

  const durationMs = projectDurationMs(project);
  const longProject = isLongProject(durationMs);
  const missingCount = missingAssetIds.length;

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <div className="editor-title">
          <strong>{project.name}</strong>
          <span className="badge">M1 基础剪辑</span>
          {longProject ? <span className="badge badge-warm">长项目</span> : null}
          {missingCount > 0 ? <span className="badge badge-danger">{missingCount} 个素材缺失</span> : null}
        </div>
        <div className="editor-meta">
          <span className={saveState === 'error' ? 'save-state danger' : 'save-state'}>
            {saveStateText(saveState, lastSavedAt)}
          </span>
          <span className="muted small">
            时长 {formatDuration(durationMs)} · {msToTimecode(playheadMs)}
          </span>
          <span className="muted small">
            {CANVAS.width}×{CANVAS.height} · {CANVAS.fps}fps
          </span>
          <button type="button" className="button button-small" onClick={() => void handleImport()}>
            导入素材
          </button>
        </div>
      </div>

      <div className="editor-body">
        <MediaPane
          assets={project.media}
          thumbnails={thumbnails}
          waveforms={waveforms}
          missingAssetIds={missingAssetIds}
          previewStatuses={previewCopies.statuses}
          onImport={() => void handleImport()}
          onAdd={addAsset}
          onRelocate={(assetId) => void relocateAsset(assetId)}
          onRemove={(asset) => setPendingRemoveAsset(asset)}
          onGeneratePreview={(asset) => void previewCopies.generate(asset)}
          onCancelPreview={(assetId) => void previewCopies.cancel(assetId)}
          onDeletePreview={(assetId) => void previewCopies.remove(assetId)}
        />

        <PreviewPane
          project={project}
          playheadMs={playheadMs}
          thumbnails={thumbnails}
          missingAssetIds={missingAssetIds}
          previewStatuses={previewCopies.statuses}
          onSeek={seek}
          onRelocate={(assetId) => void relocateAsset(assetId)}
          onGeneratePreview={(asset) => void previewCopies.generate(asset)}
          onCancelPreview={(assetId) => void previewCopies.cancel(assetId)}
        />

        <InspectorPane
          project={project}
          selection={selection}
          missingAssetIds={missingAssetIds}
          previewStatuses={previewCopies.statuses}
          onGeneratePreview={(asset) => void previewCopies.generate(asset)}
          onCancelPreview={(assetId) => void previewCopies.cancel(assetId)}
          onDeletePreview={(assetId) => void previewCopies.remove(assetId)}
          onUpdateAudio={handleUpdateAudio}
          onMoveVideo={handleMoveVideo}
          onMoveAudio={handleMoveAudio}
          onSplit={handleSplit}
          onDelete={() => selection && setPendingDelete(selection)}
          onRelocate={(assetId) => void relocateAsset(assetId)}
        />
      </div>

      <Timeline
        project={project}
        playheadMs={playheadMs}
        selection={selection}
        missingAssetIds={missingAssetIds}
        onSelect={setSelection}
        onSeek={seek}
        onTrim={handleTrim}
        onMoveAudio={(clipId, deltaMs) => applyEdit((current) => moveAudioClip(current, clipId, deltaMs))}
        onReorderVideo={(clipId, targetIndex) =>
          applyEdit((current) => moveVideoClipToIndex(current, clipId, targetIndex))
        }
        onSplit={handleSplit}
        onDelete={() => selection && setPendingDelete(selection)}
        onMoveVideo={handleMoveVideo}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除片段？"
        description={
          pendingDelete?.kind === 'video'
            ? '删除后 V1 后续片段会整体前移，保持无空隙。'
            : '删除后 A1 同轨后续片段会前移该片段时长。'
        }
        hint="V1 不提供撤销/重做，请确认后再删除。"
        onCancel={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
      />

      <ConfirmDialog
        open={pendingRemoveAsset !== null}
        title="移除素材？"
        description={
          pendingRemoveAsset
            ? `将从素材库移除「${pendingRemoveAsset.fileName}」，并删除引用它的 ${countAssetUsage(
                project,
                pendingRemoveAsset.id,
              )} 个片段；不会删除磁盘上的原文件。`
            : ''
        }
        hint="V1 不提供撤销/重做。"
        cancelText="取消"
        confirmText="确认移除"
        onCancel={() => setPendingRemoveAsset(null)}
        onConfirm={confirmRemoveAsset}
      />
    </div>
  );
}
