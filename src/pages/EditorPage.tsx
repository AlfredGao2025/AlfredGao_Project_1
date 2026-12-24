import { useCallback, useEffect, useMemo, useState } from 'react';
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
} from '@shared/timeline';
import {
  createSubtitle,
  deleteSubtitle,
  mergeSubtitleWithNext,
  nudgeSubtitle,
  setSubtitleTiming,
  sortedSubtitles,
  splitSubtitle,
  updateSubtitleStyle,
  updateSubtitleText,
} from '@shared/subtitles';
import { toSrt, toSrtBilingual } from '@shared/srt';
import { ALLOW_DEMO_TRANSLATE_KEY, isDemoTranslationText, translationEngineLabel } from '@shared/translate';
import { formatDuration, msToTimecode } from '@shared/time';
import type { MediaAsset, Subtitle, SubtitleStyle } from '@shared/types';
import ConfirmDialog from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';
import MediaPane from '../editor/MediaPane';
import PreviewPane from '../editor/PreviewPane';
import InspectorPane from '../editor/InspectorPane';
import Timeline from '../editor/Timeline';
import SubtitlePane from '../editor/SubtitlePane';
import AiSubtitleDialog from '../editor/AiSubtitleDialog';
import SubtitleStyleDialog from '../editor/SubtitleStyleDialog';
import SrtDialog from '../editor/SrtDialog';
import type { EditorSelection } from '../editor/selection';
import { usePreviewCopies } from '../editor/usePreviewCopies';
import { saveStateText, useEditorProject } from '../editor/useEditorProject';

type LeftTab = 'media' | 'subtitle';

/** 去掉 Electron IPC 包装前缀，保留主进程的可读错误 */
function ipcErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

/** 编辑器（M2）：素材/字幕面板 + 固定 1080p 预览 + 检查器 + V1/S1/A1 时间线 */
export default function EditorPage() {
  const [searchParams] = useSearchParams();
  const projectId = searchParams.get('project');
  const editor = useEditorProject(projectId);
  const { showToast } = useToast();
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
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const [pendingDelete, setPendingDelete] = useState<EditorSelection | null>(null);
  const [pendingRemoveAsset, setPendingRemoveAsset] = useState<MediaAsset | null>(null);
  const [leftTab, setLeftTab] = useState<LeftTab>('media');
  const [styleOpen, setStyleOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [srtEntries, setSrtEntries] = useState<Subtitle[] | null>(null);
  const [srtBilingual, setSrtBilingual] = useState(true);
  const previewCopies = usePreviewCopies(project);

  // 切换项目时重置播放头与选中
  useEffect(() => {
    setPlayheadMs(0);
    setSelection(null);
    setPendingDelete(null);
    setPendingRemoveAsset(null);
    setAiOpen(false);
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
      const timelineSelection: EditorSelection | null =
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
    if (selection?.kind === 'subtitle') {
      applyEdit((current) => splitSubtitle(current, selection.id, playheadMs));
      return;
    }
    const clipSelection = selection?.kind === 'video' || selection?.kind === 'audio' ? selection : null;
    applyEdit((current) => splitClipsAt(current, playheadMs, clipSelection));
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
      if (!selection || selection.kind === 'subtitle') return;
      applyEdit((current) => updateClipAudio(current, selection, patch));
    },
    [applyEdit, selection],
  );

  // ---- 字幕（M2 / SUB-01~03）----
  const handleCreateSubtitle = useCallback(() => {
    const createdIds: string[] = [];
    applyEdit((current) => {
      const next = createSubtitle(current, playheadMs);
      if (next.ok) {
        const before = new Set(current.subtitles.map((item) => item.id));
        const created = next.project.subtitles.find((item) => !before.has(item.id));
        if (created) createdIds.push(created.id);
      }
      return next;
    });
    if (createdIds.length > 0) setSelection({ kind: 'subtitle', id: createdIds[0] });
  }, [applyEdit, playheadMs]);

  const handleSubtitleText = useCallback(
    (text: string) => {
      if (selection?.kind !== 'subtitle') return;
      applyEdit((current) => updateSubtitleText(current, selection.id, text));
    },
    [applyEdit, selection],
  );

  const handleSubtitleTiming = useCallback(
    (patch: { startMs?: number; durationMs?: number }) => {
      if (selection?.kind !== 'subtitle') return;
      applyEdit((current) => setSubtitleTiming(current, selection.id, patch));
    },
    [applyEdit, selection],
  );

  const handleNudgeSubtitle = useCallback(
    (action: 'left' | 'right' | 'shorter' | 'longer') => {
      if (selection?.kind !== 'subtitle') return;
      applyEdit((current) => nudgeSubtitle(current, selection.id, action));
    },
    [applyEdit, selection],
  );

  const handleMergeSubtitle = useCallback(() => {
    if (selection?.kind !== 'subtitle') return;
    applyEdit((current) => mergeSubtitleWithNext(current, selection.id));
  }, [applyEdit, selection]);

  /** 单条重译（M4/TR-04）：原文只读，只回写该条译文；演示译文继续走演示引擎 */
  const handleRetranslateSubtitle = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!project || selection?.kind !== 'subtitle') {
      return { ok: false, message: '请先选择一条字幕' };
    }
    const subtitle = project.subtitles.find((item) => item.id === selection.id);
    if (!subtitle) return { ok: false, message: '字幕已不存在，请重新选择' };
    const api = getQingJianApi();
    if (!api) return { ok: false, message: '单条重译需要在桌面端运行' };

    try {
      let demoAllowed = isDemoTranslationText(subtitle.text) || subtitle.translationFailed === true;
      try {
        demoAllowed = demoAllowed || localStorage.getItem(ALLOW_DEMO_TRANSLATE_KEY) === '1';
      } catch {
        // 存储不可用时仅按字幕内容判断
      }
      const result = await api.retranslateSubtitle({
        project,
        subtitleId: subtitle.id,
        allowDemo: demoAllowed,
      });
      const applied = applyEdit((current) => updateSubtitleText(current, subtitle.id, result.text));
      if (!applied?.ok) return { ok: false, message: applied?.error ?? '重译结果写入失败' };
      return {
        ok: true,
        message: `已重新翻译（${translationEngineLabel(result.engine, result.engineModel)}）`,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        message: `重译失败：${ipcErrorMessage(error)}`,
      };
    }
  }, [applyEdit, project, selection]);

  const handleSaveStyle = useCallback(
    (style: SubtitleStyle) => {
      applyEdit((current) => updateSubtitleStyle(current, style));
      setStyleOpen(false);
    },
    [applyEdit],
  );

  /** 生成 SRT 文本并预览：默认双语（原文 + 译文），取消勾选则只输出单语 */
  const handleOpenSrt = useCallback(() => {
    if (!project) return;
    const entries = sortedSubtitles(project);
    if (entries.length === 0) {
      showToast('当前项目没有字幕，无法导出 SRT');
      return;
    }
    setSrtEntries(entries);
  }, [project, showToast]);

  const srtContent = useMemo(() => {
    if (srtEntries === null) return null;
    return srtBilingual ? toSrtBilingual(srtEntries) : toSrt(srtEntries);
  }, [srtEntries, srtBilingual]);

  const handleSaveSrt = useCallback(async () => {
    if (!project || srtEntries === null) return;
    const api = getQingJianApi();
    if (!api) {
      showToast('SRT 导出需要在桌面端运行');
      return;
    }
    try {
      const result = await api.saveSrt({
        subtitles: srtEntries,
        defaultName: `${project.name || '字幕'}.srt`,
        bilingual: srtBilingual,
      });
      if (result.saved) {
        showToast('SRT 已保存（UTF-8，不含样式）', 'success');
        setSrtEntries(null);
      }
    } catch (error: unknown) {
      showToast(`SRT 保存失败：${String(error)}`);
    }
  }, [project, srtEntries, srtBilingual, showToast]);

  const confirmDelete = useCallback(() => {
    if (!pendingDelete) return;
    if (pendingDelete.kind === 'subtitle') {
      const result = applyEdit((current) => deleteSubtitle(current, pendingDelete.id));
      if (result?.ok) setSelection(null);
      setPendingDelete(null);
      return;
    }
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
          <span className="badge">M3 智能字幕</span>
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
          <Link className="button button-small button-primary" to={`/export?project=${project.id}`}>
            导出
          </Link>
        </div>
      </div>

      <div className="editor-body">
        <aside className="pane media-pane editor-left-pane">
          <div className="pane-tabs" role="tablist" aria-label="左侧面板">
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'media'}
              className={leftTab === 'media' ? 'pane-tab is-active' : 'pane-tab'}
              onClick={() => setLeftTab('media')}
            >
              素材库
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'subtitle'}
              className={leftTab === 'subtitle' ? 'pane-tab is-active' : 'pane-tab'}
              onClick={() => setLeftTab('subtitle')}
            >
              字幕
              <span className="pane-tab-count">{project.subtitles.length}</span>
            </button>
          </div>
          <div className="pane-tab-body">
            {leftTab === 'media' ? (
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
            ) : (
              <SubtitlePane
                project={project}
                playheadMs={playheadMs}
                selection={selection}
                onCreate={handleCreateSubtitle}
                onSelect={setSelection}
                onSeek={seek}
                onOpenStyle={() => setStyleOpen(true)}
                onExportSrt={handleOpenSrt}
                srtBilingual={srtBilingual}
                onToggleSrtBilingual={setSrtBilingual}
                onOpenAi={() => setAiOpen(true)}
              />
            )}
          </div>
        </aside>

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
          onSubtitleText={handleSubtitleText}
          onSubtitleTiming={handleSubtitleTiming}
          onNudgeSubtitle={handleNudgeSubtitle}
          onMergeSubtitle={handleMergeSubtitle}
          onSplitSubtitle={handleSplit}
          onRetranslateSubtitle={handleRetranslateSubtitle}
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
        title={pendingDelete?.kind === 'subtitle' ? '删除字幕？' : '删除片段？'}
        description={
          pendingDelete?.kind === 'video'
            ? '删除后 V1 后续片段会整体前移，保持无空隙。'
            : pendingDelete?.kind === 'audio'
              ? '删除后 A1 同轨后续片段会前移该片段时长。'
              : '字幕将直接删除，不产生波纹，不影响视频与音频轨道。'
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

      <SubtitleStyleDialog
        open={styleOpen}
        style={project.subtitleStyle}
        previewText={
          sortedSubtitles(project)[0]?.text ?? '字幕预览效果'
        }
        onSave={handleSaveStyle}
        onClose={() => setStyleOpen(false)}
      />

      <SrtDialog
        open={srtEntries !== null}
        content={srtContent ?? ''}
        onDownload={() => void handleSaveSrt()}
        onClose={() => setSrtEntries(null)}
      />

      <AiSubtitleDialog
        open={aiOpen}
        project={project}
        onClose={() => setAiOpen(false)}
        applyEdit={applyEdit}
      />
    </div>
  );
}
