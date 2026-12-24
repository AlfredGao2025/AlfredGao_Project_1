import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ASR_LANGUAGES,
  asrLanguageLabel,
  importAsrSegments,
  type AsrImportMode,
  type AsrLanguage,
} from '@shared/asr';
import { ASR_TIERS, DEFAULT_ASR_TIER, asrTierLabel, formatModelBytes, type AsrTier } from '@shared/models';
import {
  ALLOW_DEMO_TRANSLATE_KEY,
  TRANSLATE_LANGUAGES,
  applyTranslationResults,
  buildTranslationLines,
  estimateTranslationTimeMs,
  translationEngineLabel,
  type TranslateLanguage,
  type TranslationApplyMode,
} from '@shared/translate';
import { projectDurationMs } from '@shared/project';
import { formatDuration, msToTimecode } from '@shared/time';
import type {
  AsrProgressEvent,
  AsrResult,
  LocalModelInfo,
  ModelOverview,
  ModelProgressEvent,
  TranslationProgressEvent,
  TranslationResult,
} from '@shared/ipc';
import type { ProjectFile } from '@shared/types';
import type { EditResult } from '@shared/timeline';
import ConfirmDialog from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';

interface AiSubtitleDialogProps {
  open: boolean;
  project: ProjectFile;
  onClose: () => void;
  applyEdit: (fn: (project: ProjectFile) => EditResult) => EditResult | undefined;
}

type Tab = 'asr' | 'translate';

const ASR_STAGE_LABEL: Record<AsrProgressEvent['stage'], string> = {
  preparing: '准备中',
  extracting: '提取音频',
  recognizing: '识别中',
  merging: '合并结果',
  done: '已完成',
};

const TR_STAGE_LABEL: Record<TranslationProgressEvent['stage'], string> = {
  preparing: '准备中',
  translating: '翻译中',
  applying: '回写结果',
  done: '已完成',
};

const MODEL_STATE_LABEL: Record<LocalModelInfo['state'], string> = {
  missing: '未下载',
  partial: '未完成',
  ready: '已就绪',
  corrupt: '损坏',
};

function stateBadgeClass(state: LocalModelInfo['state']): string {
  if (state === 'ready') return 'badge badge-ok';
  if (state === 'corrupt') return 'badge badge-danger';
  if (state === 'partial') return 'badge badge-warm';
  return 'badge';
}

/** IPC 错误 message 带有 “Error invoking remote method …”，这里清掉外层包装 */
function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim();
}

function resolvedAsrLanguage(result: AsrResult): string {
  if (result.language !== 'auto') return result.language;
  return ['zh', 'en', 'ja'].includes(result.detectedLanguage) ? result.detectedLanguage : 'zh';
}

/** 单个模型行：状态 + 体积 + 下载/导入/删除 */
function ModelRow({
  info,
  sourceConfigured,
  event,
  busy,
  onDownload,
  onCancel,
  onImport,
  onDelete,
}: {
  info: LocalModelInfo | null;
  sourceConfigured: boolean;
  event: ModelProgressEvent | null;
  busy: boolean;
  onDownload: () => void;
  onCancel: () => void;
  onImport: () => void;
  onDelete: () => void;
}) {
  if (!info) return <p className="muted small">模型信息读取中…</p>;
  const downloading = event?.id === info.id && event.state === 'downloading';

  return (
    <div className="ai-model">
      <div className="ai-model-main">
        <div className="ai-model-title">
          <strong>{info.label}</strong>
          <span className={stateBadgeClass(info.state)}>{MODEL_STATE_LABEL[info.state]}</span>
          {info.required ? <span className="badge">默认组合</span> : null}
        </div>
        <p className="muted small">
          {info.approxLabel}
          {info.sizeBytes > 0 ? ` · 已占用 ${formatModelBytes(info.sizeBytes)}` : ''}
          {info.partialBytes > 0 ? ` · .part ${formatModelBytes(info.partialBytes)} 可续传` : ''}
        </p>
        <p className="hint small">{info.state === 'missing' ? '首次使用需下载或导入模型' : info.message}</p>
        {downloading ? (
          <div className="export-progress-bar ai-model-bar">
            <span style={{ width: `${Math.min(100, Math.max(0, event?.progress ?? 0))}%` }} />
          </div>
        ) : null}
      </div>
      <div className="ai-model-actions">
        {downloading ? (
          <button type="button" className="button button-small button-ghost" onClick={onCancel}>
            取消下载
          </button>
        ) : (
          <button
            type="button"
            className="button button-small"
            onClick={onDownload}
            disabled={busy || !sourceConfigured || info.state === 'ready'}
            title={sourceConfigured ? undefined : '未配置模型下载源，可用“导入本地模型”离线安装'}
          >
            下载
          </button>
        )}
        <button type="button" className="button button-small" onClick={onImport} disabled={busy}>
          导入本地模型
        </button>
        <button
          type="button"
          className="button button-small button-ghost"
          onClick={onDelete}
          disabled={busy || (info.state !== 'ready' && info.partialBytes === 0)}
        >
          删除
        </button>
      </div>
    </div>
  );
}

/**
 * 智能字幕弹窗（M3：UI-SUB-01）
 *
 * 识别：模型档位/可用性检测 → 语言与导入方式 → 进度/取消/续跑 → 结果预览 → 入 S1。
 * 翻译：200 行/批、检查点续跑、部分失败重试 → 应用译文（保留原文）。
 * 真实引擎不可用时必须显式勾选演示引擎，界面全程标注“演示”。
 */
export default function AiSubtitleDialog({ open, project, onClose, applyEdit }: AiSubtitleDialogProps) {
  const { showToast } = useToast();
  const [tab, setTab] = useState<Tab>('asr');
  const [overview, setOverview] = useState<ModelOverview | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelEvent, setModelEvent] = useState<ModelProgressEvent | null>(null);
  const [modelBusyId, setModelBusyId] = useState<string | null>(null);

  const [tier, setTier] = useState<AsrTier>(DEFAULT_ASR_TIER);
  const [language, setLanguage] = useState<AsrLanguage>('auto');
  const [importMode, setImportMode] = useState<AsrImportMode>('replace');
  const [allowAsrDemo, setAllowAsrDemo] = useState(false);
  const [asrBusy, setAsrBusy] = useState(false);
  const [asrJobId, setAsrJobId] = useState<string | null>(null);
  const [asrProgress, setAsrProgress] = useState<AsrProgressEvent | null>(null);
  const [asrResult, setAsrResult] = useState<AsrResult | null>(null);
  const [asrError, setAsrError] = useState<string | null>(null);
  const [asrNotice, setAsrNotice] = useState<string | null>(null);
  const [confirmImport, setConfirmImport] = useState(false);

  const [trLanguage, setTrLanguage] = useState<TranslateLanguage>('auto');
  const [allowTrDemo, setAllowTrDemo] = useState(() => {
    try {
      return localStorage.getItem(ALLOW_DEMO_TRANSLATE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [trBusy, setTrBusy] = useState(false);
  const [trJobId, setTrJobId] = useState<string | null>(null);
  const [trProgress, setTrProgress] = useState<TranslationProgressEvent | null>(null);
  const [trResult, setTrResult] = useState<TranslationResult | null>(null);
  const [trError, setTrError] = useState<string | null>(null);
  const [trNotice, setTrNotice] = useState<string | null>(null);
  /** 结果预览中的译文编辑（应用前校对，M4/TR-04） */
  const [trEdits, setTrEdits] = useState<Record<string, string>>({});
  const [trApplyMode, setTrApplyMode] = useState<TranslationApplyMode>('keep-source');

  const asrJobRef = useRef<string | null>(null);
  const asrBusyRef = useRef(false);
  const trJobRef = useRef<string | null>(null);
  const trBusyRef = useRef(false);

  const tierModel = useMemo(
    () => overview?.models.find((item) => item.id === `asr-${tier}`) ?? null,
    [overview, tier],
  );
  const opusModel = useMemo(
    () => overview?.models.find((item) => item.id === 'opus-mt-int8') ?? null,
    [overview],
  );
  const asrEngineReady = Boolean(overview?.asrEngineAvailable && tierModel?.state === 'ready');
  const trEngineReady = Boolean(overview?.translateEngineAvailable && opusModel?.state === 'ready');
  const translatableCount = useMemo(() => buildTranslationLines(project.subtitles).length, [project.subtitles]);
  const durationMs = projectDurationMs(project);

  const refreshModels = useCallback(async () => {
    const api = getQingJianApi();
    if (!api) {
      setModelsError('智能字幕需要在桌面端运行（npm run dev 或打包后启动）');
      return;
    }
    try {
      setOverview(await api.listModels());
      setModelsError(null);
    } catch (error: unknown) {
      setModelsError(`读取本地模型失败：${errorText(error)}`);
    }
  }, []);

  const refreshStatuses = useCallback(async () => {
    const api = getQingJianApi();
    if (!api) return;
    try {
      const [asrStatus, trStatus] = await Promise.all([
        api.getAsrStatus(project.id),
        api.getTranslationStatus(project.id),
      ]);
      setAsrResult(asrStatus.checkpoint);
      setAsrBusy(asrStatus.active);
      asrBusyRef.current = asrStatus.active;
      if (asrStatus.active && asrStatus.lastEvent) {
        asrJobRef.current = asrStatus.lastEvent.jobId;
        setAsrJobId(asrStatus.lastEvent.jobId);
        setAsrProgress(asrStatus.lastEvent);
      }
      setTrResult(trStatus.checkpoint);
      setTrBusy(trStatus.active);
      trBusyRef.current = trStatus.active;
      if (trStatus.active && trStatus.lastEvent) {
        trJobRef.current = trStatus.lastEvent.jobId;
        setTrJobId(trStatus.lastEvent.jobId);
        setTrProgress(trStatus.lastEvent);
      }
    } catch (error: unknown) {
      setAsrError(`读取任务状态失败：${errorText(error)}`);
    }
  }, [project.id]);

  // 打开时刷新模型与任务状态；切换项目时也重新读取
  useEffect(() => {
    if (!open) return;
    void refreshModels();
    void refreshStatuses();
  }, [open, refreshModels, refreshStatuses]);

  // 订阅模型/识别/翻译事件
  useEffect(() => {
    if (!open) return;
    const api = getQingJianApi();
    if (!api) return;

    const offModel = api.onModelEvent((event) => {
      setModelEvent(event);
      if (event.state === 'ready' || event.state === 'failed' || event.state === 'canceled') {
        void refreshModels();
      }
    });

    const offAsr = api.onAsrEvent((event) => {
      if (asrJobRef.current) {
        if (event.jobId !== asrJobRef.current) return;
      } else {
        if (!asrBusyRef.current) return;
        asrJobRef.current = event.jobId;
        setAsrJobId(event.jobId);
      }
      setAsrProgress(event);
      if (!event.done) return;

      setAsrBusy(false);
      asrBusyRef.current = false;
      asrJobRef.current = null;
      if (event.canceled) {
        setAsrNotice(event.message ?? '识别已取消，检查点已保留');
      } else if (event.error) {
        setAsrError(event.error);
      } else {
        setAsrNotice(event.message ?? '识别完成');
      }
      // 终态事件先于主进程清理窗口任务槽，延后一拍再读状态，避免误判为“仍在运行”
      window.setTimeout(() => void refreshStatuses(), 300);
    });

    const offTr = api.onTranslationEvent((event) => {
      if (trJobRef.current) {
        if (event.jobId !== trJobRef.current) return;
      } else {
        if (!trBusyRef.current) return;
        trJobRef.current = event.jobId;
        setTrJobId(event.jobId);
      }
      setTrProgress(event);
      if (!event.done) return;

      setTrBusy(false);
      trBusyRef.current = false;
      trJobRef.current = null;
      if (event.canceled) {
        setTrNotice(event.message ?? '翻译已取消，检查点已保留');
      } else if (event.error) {
        setTrError(event.error);
      } else {
        setTrNotice(event.message ?? '翻译完成');
      }
      window.setTimeout(() => void refreshStatuses(), 300);
    });

    return () => {
      offModel();
      offAsr();
      offTr();
    };
  }, [open, refreshModels, refreshStatuses]);

  // Esc 关闭（二次确认打开时交给 ConfirmDialog 处理）
  useEffect(() => {
    if (!open || confirmImport) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, confirmImport, onClose]);

  const downloadModel = useCallback(
    async (id: string) => {
      const api = getQingJianApi();
      if (!api) return;
      setModelBusyId(id);
      setModelsError(null);
      try {
        await api.downloadModel(id);
        showToast('模型下载完成并已校验', 'success');
      } catch (error: unknown) {
        setModelsError(`模型下载失败：${errorText(error)}`);
      } finally {
        setModelBusyId(null);
        void refreshModels();
      }
    },
    [refreshModels, showToast],
  );

  const importModel = useCallback(
    async (id: string) => {
      const api = getQingJianApi();
      if (!api) return;
      setModelBusyId(id);
      setModelsError(null);
      try {
        const info = await api.importLocalModel(id);
        if (info) showToast(`已导入本地模型：${info.label}`, 'success');
      } catch (error: unknown) {
        setModelsError(`导入模型失败：${errorText(error)}`);
      } finally {
        setModelBusyId(null);
        void refreshModels();
      }
    },
    [refreshModels, showToast],
  );

  const removeModel = useCallback(
    async (id: string) => {
      const api = getQingJianApi();
      if (!api) return;
      setModelBusyId(id);
      try {
        await api.deleteModel(id);
        showToast('模型已删除（不影响项目与字幕）', 'success');
      } catch (error: unknown) {
        setModelsError(`删除模型失败：${errorText(error)}`);
      } finally {
        setModelBusyId(null);
        void refreshModels();
      }
    },
    [refreshModels, showToast],
  );

  const startAsr = useCallback(async () => {
    const api = getQingJianApi();
    if (!api) return;
    setAsrError(null);
    setAsrNotice(null);
    setAsrBusy(true);
    asrBusyRef.current = true;
    try {
      const result = await api.startAsr({ project, tier, language, allowDemo: allowAsrDemo });
      asrJobRef.current = result.jobId;
      setAsrJobId(result.jobId);
      setAsrNotice(
        `${result.resumed ? '已从检查点继续' : '已开始识别'}：${
          result.engine === 'demo' ? '演示引擎' : 'whisper.cpp'
        }，共 ${result.chunkCount} 块`,
      );
    } catch (error: unknown) {
      setAsrBusy(false);
      asrBusyRef.current = false;
      asrJobRef.current = null;
      setAsrJobId(null);
      setAsrError(errorText(error));
    }
  }, [allowAsrDemo, language, project, tier]);

  const cancelAsr = useCallback(async () => {
    const api = getQingJianApi();
    if (!api || !asrJobId) return;
    try {
      await api.cancelAsr(asrJobId);
      setAsrNotice('正在取消识别…');
    } catch (error: unknown) {
      setAsrError(errorText(error));
    }
  }, [asrJobId]);

  const clearAsr = useCallback(async () => {
    const api = getQingJianApi();
    if (!api) return;
    try {
      await api.clearAsrCheckpoint(project.id);
      setAsrResult(null);
      setAsrProgress(null);
      setAsrNotice('识别检查点已清除');
    } catch (error: unknown) {
      setAsrError(errorText(error));
    }
  }, [project.id]);

  const doImportAsr = useCallback(async () => {
    if (!asrResult || asrResult.segments.length === 0) return;
    const result = applyEdit((current) => {
      const imported = importAsrSegments(
        current,
        asrResult.segments,
        importMode,
        resolvedAsrLanguage(asrResult),
      );
      if (!imported.ok) return imported;
      return { ok: true, project: imported.project, message: imported.message };
    });
    setConfirmImport(false);
    if (result?.ok) {
      const api = getQingJianApi();
      if (api) {
        try {
          await api.clearAsrCheckpoint(project.id);
        } catch {
          // 已导入成功，检查点清理失败不阻塞
        }
      }
      setAsrResult(null);
      setAsrNotice('识别结果已导入字幕轨，可在左侧字幕面板继续校对');
    }
  }, [applyEdit, asrResult, importMode, project.id]);

  const requestImportAsr = useCallback(() => {
    if (!asrResult) return;
    if (importMode === 'replace' && project.subtitles.length > 0) {
      setConfirmImport(true);
      return;
    }
    void doImportAsr();
  }, [asrResult, doImportAsr, importMode, project.subtitles.length]);

  const startTranslation = useCallback(
    async (retryFailed = false) => {
      const api = getQingJianApi();
      if (!api) return;
      setTrError(null);
      setTrNotice(null);
      setTrBusy(true);
      trBusyRef.current = true;
      try {
        const result = await api.startTranslation({
          project,
          language: trLanguage,
          allowDemo: allowTrDemo,
          retryFailed,
        });
        trJobRef.current = result.jobId;
        setTrJobId(result.jobId);
        setTrNotice(
          `${result.resumed ? '已从检查点继续' : retryFailed ? '正在重试失败项' : '已开始翻译'}：${translationEngineLabel(
            result.engine,
            result.engineModel,
          )}，${result.lineCount} 行 / ${result.batchCount} 批`,
        );
      } catch (error: unknown) {
        setTrBusy(false);
        trBusyRef.current = false;
        trJobRef.current = null;
        setTrJobId(null);
        setTrError(errorText(error));
      }
    },
    [allowTrDemo, project, trLanguage],
  );

  const cancelTranslation = useCallback(async () => {
    const api = getQingJianApi();
    if (!api || !trJobId) return;
    try {
      await api.cancelTranslation(trJobId);
      setTrNotice('正在取消翻译…');
    } catch (error: unknown) {
      setTrError(errorText(error));
    }
  }, [trJobId]);

  const clearTranslation = useCallback(async () => {
    const api = getQingJianApi();
    if (!api) return;
    try {
      await api.clearTranslationCheckpoint(project.id);
      setTrResult(null);
      setTrProgress(null);
      setTrNotice('翻译结果已清除');
    } catch (error: unknown) {
      setTrError(errorText(error));
    }
  }, [project.id]);

  const applyTranslations = useCallback(async () => {
    if (!trResult) return;
    const editedLines = trResult.lines.map((line) => {
      const edited = trEdits[line.id]?.trim();
      if (edited) return { id: line.id, text: edited };
      return line;
    });
    const applied = applyEdit((current) => {
      const outcome = applyTranslationResults(current.subtitles, editedLines, trApplyMode);
      if (trApplyMode !== 'discard' && outcome.translated === 0 && outcome.failed === 0) {
        return { ok: false, error: '翻译结果与当前字幕不匹配（字幕可能已改动），请重新翻译' };
      }
      return {
        ok: true,
        project: { ...current, subtitles: outcome.subtitles },
        message:
          trApplyMode === 'discard'
            ? '已放弃本次译文，所有字幕保持原文'
            : `已应用译文：成功 ${outcome.translated} 行${
                outcome.failed > 0 ? `，失败 ${outcome.failed} 行保留原文` : ''
              }${trApplyMode === 'success-only' ? '（仅导入成功行）' : ''}`,
      };
    });
    if (!applied?.ok) return;
    const api = getQingJianApi();
    if (api) {
      try {
        await api.clearTranslationCheckpoint(project.id);
      } catch {
        // 忽略清理失败
      }
    }
    setTrResult(null);
    setTrEdits({});
    setTrNotice(
      trApplyMode === 'discard'
        ? '已放弃本次译文，字幕保持原文'
        : '译文已写入字幕轨，原文保留在字幕条目中（可在右侧检查器校对/单条重译）',
    );
  }, [applyEdit, project.id, trApplyMode, trEdits, trResult]);

  // 翻译结果更新时同步可编辑译文；用户编辑不会被进度事件覆盖（仅结果对象变化时重同步）
  useEffect(() => {
    if (!trResult) {
      setTrEdits({});
      return;
    }
    const next: Record<string, string> = {};
    for (const line of trResult.lines) {
      if (line.text) next[line.id] = line.text;
    }
    setTrEdits(next);
  }, [trResult]);

  if (!open) return null;

  const asrPercent = Math.min(100, Math.max(0, asrProgress?.progress ?? 0));
  const trPercent = Math.min(100, Math.max(0, trProgress?.progress ?? 0));
  const canResumeAsr =
    asrResult !== null && asrResult.status !== 'done' && asrResult.completedChunks > 0;
  const trHasFailures = Boolean(trResult?.status === 'done' && trResult.failedCount > 0);
  const sourceById = new Map(project.subtitles.map((item) => [item.id, item.sourceText ?? item.text]));

  return (
    <>
      <div className="modal-backdrop" role="presentation" onClick={onClose}>
        <div
          className="modal modal-wide ai-modal"
          role="dialog"
          aria-modal="true"
          aria-label="智能字幕"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="ai-head">
            <div>
              <h2 className="modal-title">智能字幕</h2>
              <p className="modal-description">
                本地语音识别与本地翻译：不上传音视频/文本、不需要 API Key；仅模型下载需要联网。
              </p>
            </div>
            <button type="button" className="button button-ghost button-small" onClick={onClose}>
              关闭
            </button>
          </div>

          <div className="ai-tabs" role="tablist" aria-label="智能字幕功能">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'asr'}
              className={tab === 'asr' ? 'ai-tab is-active' : 'ai-tab'}
              onClick={() => setTab('asr')}
            >
              语音识别
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'translate'}
              className={tab === 'translate' ? 'ai-tab is-active' : 'ai-tab'}
              onClick={() => setTab('translate')}
            >
              翻译字幕
              {translatableCount > 0 ? <span className="pane-tab-count">{translatableCount}</span> : null}
            </button>
          </div>

          {overview ? (
            <div className="ai-notice">
              <p>{overview.totalHint}</p>
              <p className="muted small">{overview.localNotice}</p>
              <p className="muted small">{overview.excludedNotice}</p>
              <p className={overview.disk.ok ? 'hint small' : 'hint small danger'}>
                {overview.disk.message} · 模型目录 {overview.modelsPath}
              </p>
              {!overview.downloadSourceConfigured ? (
                <p className="hint small">{overview.downloadSourceNote}</p>
              ) : null}
            </div>
          ) : (
            <p className="muted small">正在读取本地模型状态…</p>
          )}

          {modelsError ? <p className="inline-error">{modelsError}</p> : null}

          {tab === 'asr' ? (
            <>
              <section className="ai-section">
                <h3 className="ai-section-title">1. 识别模型</h3>
                <div className="ai-tier-row">
                  {ASR_TIERS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className={tier === item ? 'button button-small button-primary' : 'button button-small'}
                      onClick={() => setTier(item)}
                      disabled={asrBusy}
                    >
                      {asrTierLabel(item)}
                    </button>
                  ))}
                </div>
                <ModelRow
                  info={tierModel}
                  sourceConfigured={Boolean(overview?.downloadSourceConfigured)}
                  event={modelEvent}
                  busy={modelBusyId !== null}
                  onDownload={() => tierModel && void downloadModel(tierModel.id)}
                  onCancel={() => tierModel && void getQingJianApi()?.cancelModelDownload(tierModel.id)}
                  onImport={() => tierModel && void importModel(tierModel.id)}
                  onDelete={() => tierModel && void removeModel(tierModel.id)}
                />
                <p className="hint small">
                  真实引擎：{overview?.asrEngineAvailable ? '已检测到 whisper.cpp' : '未检测到 whisper.cpp（可设置 QINGJIAN_WHISPER）'}。
                  {tierModel?.state === 'ready' ? ' 所选档位模型已就绪。' : ' 所选档位模型未就绪。'}
                </p>
                {!asrEngineReady ? (
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={allowAsrDemo}
                      onChange={(event) => setAllowAsrDemo(event.target.checked)}
                      disabled={asrBusy}
                    />
                    真实引擎不可用，使用演示引擎跑通识别流程（结果标注“演示”）
                  </label>
                ) : null}
              </section>

              <section className="ai-section">
                <h3 className="ai-section-title">2. 识别配置</h3>
                <div className="ai-config-row">
                  <label className="field">
                    <span className="field-head">语言</span>
                    <select
                      className="input"
                      value={language}
                      onChange={(event) => setLanguage(event.target.value as AsrLanguage)}
                      disabled={asrBusy}
                    >
                      {ASR_LANGUAGES.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="field-head">导入方式</span>
                    <select
                      className="input"
                      value={importMode}
                      onChange={(event) => setImportMode(event.target.value as AsrImportMode)}
                      disabled={asrBusy}
                    >
                      <option value="replace">替换现有字幕</option>
                      <option value="append">追加（重叠跳过）</option>
                    </select>
                  </label>
                </div>
                <p className="hint small">
                  只识别 V1 视频轨原声，A1 背景音乐不参与；单片段超过 10 分钟按 5 秒重叠切块，
                  每块写 asr-job.json，取消/失败后可继续。当前语言：{asrLanguageLabel(language)}。
                </p>
                {durationMs > 30 * 60 * 1000 ? (
                  <p className="modal-hint">
                    长项目提示：{formatDuration(durationMs)} 素材的识别耗时随长度增长；识别页会显示进度与预计剩余，可随时取消。
                  </p>
                ) : null}
              </section>

              <section className="ai-section">
                <h3 className="ai-section-title">3. 进度与结果</h3>
                {asrProgress ? (
                  <>
                    <div className="ai-progress-meta">
                      <strong>
                        {ASR_STAGE_LABEL[asrProgress.stage]} · {asrPercent}%
                      </strong>
                      <span className="muted small">
                        第 {Math.min(asrProgress.chunkIndex + 1, asrProgress.chunkCount)}/{asrProgress.chunkCount} 块
                        {asrProgress.clipIndex ? ` · 片段 ${asrProgress.clipIndex}/${asrProgress.clipCount ?? '?'}` : ''}
                        {asrProgress.etaMs ? ` · 约剩 ${formatDuration(asrProgress.etaMs)}` : ''}
                        {asrProgress.speed ? ` · ${asrProgress.speed.toFixed(2)}×` : ''}
                      </span>
                    </div>
                    <div className="export-progress-bar">
                      <span style={{ width: `${asrPercent}%` }} />
                    </div>
                  </>
                ) : (
                  <p className="muted small">尚未开始识别。</p>
                )}
                {asrProgress?.slowHint ? (
                  <p className="modal-hint">识别耗时已超出预估，建议切换 base 档；可继续等待或取消。</p>
                ) : null}
                {asrNotice ? <p className="hint small">{asrNotice}</p> : null}
                {asrError ? <p className="inline-error">{asrError}</p> : null}

                <div className="ai-actions">
                  {asrBusy ? (
                    <button type="button" className="button button-danger button-small" onClick={() => void cancelAsr()}>
                      取消识别
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button-primary button-small"
                      onClick={() => void startAsr()}
                      disabled={(!asrEngineReady && !allowAsrDemo) || asrResult?.status === 'done'}
                      title={
                        asrResult?.status === 'done'
                          ? '请先导入字幕或清除检查点，再重新识别'
                          : !asrEngineReady && !allowAsrDemo
                            ? '请先准备模型，或勾选演示引擎'
                            : undefined
                      }
                    >
                      {canResumeAsr ? '继续识别' : '开始识别'}
                    </button>
                  )}
                  {!asrBusy && (asrResult || asrProgress) ? (
                    <button type="button" className="button button-small" onClick={() => void clearAsr()}>
                      清除检查点
                    </button>
                  ) : null}
                  {!asrBusy && asrResult?.status === 'done' ? (
                    <button type="button" className="button button-primary button-small" onClick={requestImportAsr}>
                      导入到字幕轨（{asrResult.segments.length} 段）
                    </button>
                  ) : null}
                </div>
              </section>

              {asrResult && asrResult.segments.length > 0 ? (
                <section className="ai-section">
                  <h3 className="ai-section-title">
                    识别结果
                    <span className="badge">{asrResult.engine === 'demo' ? '演示引擎' : 'whisper.cpp'}</span>
                    <span className="badge">语言 {asrResult.detectedLanguage}</span>
                    <span className="badge">{asrResult.completedChunks}/{asrResult.chunkCount} 块</span>
                  </h3>
                  <div className="ai-preview">
                    {asrResult.segments.slice(0, 30).map((segment, index) => (
                      <div key={`${segment.startMs}-${index}`} className="ai-preview-row">
                        <span className="ai-preview-time">{msToTimecode(segment.startMs)}</span>
                        <span>{segment.text}</span>
                      </div>
                    ))}
                  </div>
                  {asrResult.segments.length > 30 ? (
                    <p className="hint small">仅预览前 30 段，导入后可在字幕面板继续校对。</p>
                  ) : null}
                </section>
              ) : null}
            </>
          ) : (
            <>
              <section className="ai-section">
                <h3 className="ai-section-title">1. 翻译模型</h3>
                <ModelRow
                  info={opusModel}
                  sourceConfigured={Boolean(overview?.downloadSourceConfigured)}
                  event={modelEvent}
                  busy={modelBusyId !== null}
                  onDownload={() => opusModel && void downloadModel(opusModel.id)}
                  onCancel={() => opusModel && void getQingJianApi()?.cancelModelDownload(opusModel.id)}
                  onImport={() => opusModel && void importModel(opusModel.id)}
                  onDelete={() => opusModel && void removeModel(opusModel.id)}
                />
                <p className="hint small">
                  真实引擎：{overview?.translateEngineAvailable ? '已检测到 Opus-MT 运行时' : '未检测到 Opus-MT 运行时（可设置 QINGJIAN_OPUS_RUNNER）'}。
                  英→中走 Opus-MT int8；日→中优先 Qwen2.5-3B（16 行/批 + 上文，格式异常自动降批），
                  可用内存不足或缺少 Qwen 时自动回退 Opus-MT 日→中并在任务中心说明；中→中跳过。
                </p>
                {!trEngineReady ? (
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={allowTrDemo}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setAllowTrDemo(checked);
                        try {
                          localStorage.setItem(ALLOW_DEMO_TRANSLATE_KEY, checked ? '1' : '0');
                        } catch {
                          // 存储不可用时不阻断当前会话
                        }
                      }}
                      disabled={trBusy}
                    />
                    真实引擎不可用，使用演示翻译引擎（译文带“[演示]”标记）
                  </label>
                ) : null}
              </section>

              <section className="ai-section">
                <h3 className="ai-section-title">2. 翻译配置</h3>
                <div className="ai-config-row">
                  <label className="field">
                    <span className="field-head">源语言</span>
                    <select
                      className="input"
                      value={trLanguage}
                      onChange={(event) => setTrLanguage(event.target.value as TranslateLanguage)}
                      disabled={trBusy}
                    >
                      {TRANSLATE_LANGUAGES.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="field">
                    <span className="field-head">待翻译</span>
                    <span className="field-value">{translatableCount} 行（中文字幕跳过）</span>
                  </div>
                </div>
                <p className="hint small">
                  每 200 行/批写 tr-job.json；失败或取消从第一个未完成批继续，已完成批不重跑。
                </p>
                {overview ? <p className="hint small">{overview.memory.message}</p> : null}
                {translatableCount > 0 ? (
                  <p className="hint small">
                    预计耗时（CPU 无 GPU 参考）：约 {formatDuration(estimateTranslationTimeMs(translatableCount))}
                    {translatableCount >= 1000
                      ? '；180 分钟项目约 2000–3000 行，翻译约 20–30 分钟，可随时取消并从检查点继续。'
                      : '。'}
                  </p>
                ) : null}
              </section>

              <section className="ai-section">
                <h3 className="ai-section-title">3. 进度与结果</h3>
                {trProgress ? (
                  <>
                    <div className="ai-progress-meta">
                      <strong>
                        {TR_STAGE_LABEL[trProgress.stage]} · {trPercent}%
                      </strong>
                      <span className="muted small">
                        第 {Math.min(trProgress.batchIndex, trProgress.batchCount)}/{trProgress.batchCount} 批 ·
                        完成 {trProgress.doneLines}/{trProgress.lineCount} 行
                        {trProgress.notStartedLines > 0 ? ` · 未开始 ${trProgress.notStartedLines}` : ''}
                        {trProgress.failedLines > 0 ? ` · 失败 ${trProgress.failedLines}` : ''}
                        {trProgress.etaMs ? ` · 约剩 ${formatDuration(trProgress.etaMs)}` : ''}
                        {trProgress.speed ? ` · ${trProgress.speed.toFixed(1)} 行/秒` : ''}
                        {trProgress.elapsedMs ? ` · 已用 ${formatDuration(trProgress.elapsedMs)}` : ''}
                      </span>
                    </div>
                    <div className="export-progress-bar">
                      <span style={{ width: `${trPercent}%` }} />
                    </div>
                  </>
                ) : (
                  <p className="muted small">尚未开始翻译。</p>
                )}
                {trNotice ? <p className="hint small">{trNotice}</p> : null}
                {trError ? <p className="inline-error">{trError}</p> : null}
                {!trBusy && trResult ? (
                  <label className="field">
                    <span className="field-head">失败行处理</span>
                    <select
                      className="input"
                      value={trApplyMode}
                      onChange={(event) => setTrApplyMode(event.target.value as TranslationApplyMode)}
                    >
                      <option value="keep-source">保留原文并标记（可重试）</option>
                      <option value="success-only">仅导入成功行，失败行不动</option>
                      <option value="discard">全部保留原文（放弃本次译文）</option>
                    </select>
                  </label>
                ) : null}

                <div className="ai-actions">
                  {trBusy ? (                    <button
                      type="button"
                      className="button button-danger button-small"
                      onClick={() => void cancelTranslation()}
                    >
                      取消翻译
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button-primary button-small"
                      onClick={() => void startTranslation(false)}
                      disabled={
                        translatableCount === 0 ||
                        (!trEngineReady && !allowTrDemo) ||
                        trResult?.status === 'done'
                      }
                      title={
                        trResult?.status === 'done'
                          ? '请先应用译文、重试失败项或清除结果'
                          : !trEngineReady && !allowTrDemo
                            ? '请先准备模型，或勾选演示引擎'
                            : undefined
                      }
                    >
                      {trResult && trResult.status !== 'done' ? '继续翻译' : '开始翻译'}
                    </button>
                  )}
                  {!trBusy && trHasFailures ? (
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => void startTranslation(true)}
                    >
                      重试失败项（{trResult?.failedCount}）
                    </button>
                  ) : null}
                  {!trBusy && trResult ? (
                    <button
                      type="button"
                      className="button button-primary button-small"
                      onClick={() => void applyTranslations()}
                      disabled={trResult.lines.length === 0}
                    >
                      应用译文
                    </button>
                  ) : null}
                  {!trBusy && trResult ? (
                    <button type="button" className="button button-small" onClick={() => void clearTranslation()}>
                      清除结果
                    </button>
                  ) : null}
                </div>
              </section>

              {trResult && trResult.lines.length > 0 ? (
                <section className="ai-section">
                  <h3 className="ai-section-title">
                    翻译结果
                    <span className="badge">
                      {translationEngineLabel(trResult.engine, trResult.engineModel)}
                    </span>
                    <span className="badge">{trResult.lines.length} 行</span>
                    {trResult.failedCount > 0 ? (
                      <span className="badge badge-danger">{trResult.failedCount} 行失败</span>
                    ) : null}
                  </h3>
                  {trResult.engineReason ? (
                    <p className="hint small">引擎说明：{trResult.engineReason}</p>
                  ) : null}
                  <div className="ai-preview">
                    {trResult.lines.slice(0, 50).map((line) => (
                      <div key={line.id} className="ai-preview-row ai-preview-row-translate">
                        <span className="ai-preview-src">{sourceById.get(line.id) ?? '（字幕已删除）'}</span>
                        <span className="ai-preview-dst">
                          <textarea
                            className="textarea ai-preview-edit"
                            rows={2}
                            value={trEdits[line.id] ?? ''}
                            placeholder={
                              line.error ? '可手动填写译文，或重试失败项' : '译文'
                            }
                            onChange={(event) =>
                              setTrEdits((prev) => ({ ...prev, [line.id]: event.target.value }))
                            }
                          />
                          {line.error ? <span className="ai-preview-error">失败：{line.error}</span> : null}
                        </span>
                      </div>
                    ))}
                  </div>
                  {trResult.lines.length > 50 ? (
                    <p className="hint small">仅预览前 50 行；应用后可在字幕面板逐条校对与单条重译。</p>
                  ) : (
                    <p className="hint small">应用前可直接修改译文；清空会回退到本次翻译结果。</p>
                  )}
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmImport}
        title="替换现有字幕？"
        description={`将用识别结果替换当前 ${project.subtitles.length} 条字幕，原字幕会被移除。`}
        hint="V1 不提供撤销/重做，请确认后继续。"
        confirmText="确认替换"
        onCancel={() => setConfirmImport(false)}
        onConfirm={() => void doImportAsr()}
      />
    </>
  );
}
