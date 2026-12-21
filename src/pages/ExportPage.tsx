import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DEFAULT_EXPORT_PRESET_ID, EXPORT_PRESETS, LIMITS, type ExportPresetId } from '@shared/constants';
import { projectDurationMs } from '@shared/project';
import { formatBytes } from '@shared/media';
import { hasUpscaleSource, sanitizeFileName } from '@shared/export';
import { formatDuration, msToTimecode } from '@shared/time';
import type { ExportPrecheckResult, ExportProgressEvent } from '@shared/ipc';
import type { ProjectFile } from '@shared/types';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';

type ExportStatus = 'idle' | 'prechecking' | 'ready' | 'exporting' | 'done' | 'failed';

/** 取父目录（兼容 Windows 与 POSIX 分隔符） */
function dirname(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return index > 0 ? filePath.slice(0, index) : filePath;
}

const STAGE_LABELS: Record<ExportProgressEvent['stage'], string> = {
  preparing: '准备中',
  rendering: '合成中',
  finalizing: '封装中',
};

/** 导出页（M2 / EXP-01~06）：规格、烧录开关、空间预检、进度/取消/完成 */
export default function ExportPage() {
  const [searchParams] = useSearchParams();
  const projectId = searchParams.get('project');
  const { showToast } = useToast();
  const api = getQingJianApi();

  const [project, setProject] = useState<ProjectFile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [presetId, setPresetId] = useState<ExportPresetId>(DEFAULT_EXPORT_PRESET_ID);
  const [burnIn, setBurnIn] = useState(true);
  const [precheck, setPrecheck] = useState<ExportPrecheckResult | null>(null);
  const [precheckError, setPrecheckError] = useState<string | null>(null);
  const [outputPath, setOutputPath] = useState<string | null>(null);
  const [status, setStatus] = useState<ExportStatus>('idle');
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [result, setResult] = useState<ExportProgressEvent | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const jobIdRef = useRef<string | null>(null);

  const durationMs = project ? projectDurationMs(project) : 0;
  const defaultName = useMemo(() => {
    const base = sanitizeFileName(project?.name ?? '轻剪导出');
    return `${base}_${presetId === '4k30' ? '4K30' : '1080p'}.mp4`;
  }, [project?.name, presetId]);

  // 读取项目
  useEffect(() => {
    if (!projectId) {
      setLoadError('缺少项目参数，请从编辑器点击“导出”进入');
      return;
    }
    if (!api) {
      setLoadError('导出需要在桌面端运行（npm run dev 或打包后启动）');
      return;
    }
    let cancelled = false;
    void api
      .loadProject(projectId)
      .then((loaded) => {
        if (!cancelled) setProject(loaded.project);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(`读取项目失败：${String(error)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, api]);

  // 空间预检：项目/档位/目标目录变化时重算
  const runPrecheck = useCallback(
    async (preset: ExportPresetId, targetPath: string | null) => {
      if (!api || !project) return;
      setStatus('prechecking');
      setPrecheckError(null);
      try {
        const next = await api.precheckExport({
          durationMs,
          presetId: preset,
          targetDir: targetPath ? dirname(targetPath) : undefined,
          hasUpscaleSource: hasUpscaleSource(project),
        });
        setPrecheck(next);
        setStatus('ready');
      } catch (error: unknown) {
        setPrecheck(null);
        setPrecheckError(`空间预检失败：${String(error)}`);
        setStatus('idle');
      }
    },
    [api, project, durationMs],
  );

  useEffect(() => {
    if (!project) return;
    void runPrecheck(presetId, outputPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, presetId]);

  // 订阅导出进度
  useEffect(() => {
    if (!api) return;
    return api.onExportEvent((event) => {
      if (event.jobId !== jobIdRef.current) return;
      setProgress(event);
      if (event.canceled) {
        setStatus('idle');
        setFailure(null);
        setProgress(null);
        jobIdRef.current = null;
        showToast('导出已取消，临时文件已清理');
        return;
      }
      if (event.error) {
        setStatus('failed');
        setFailure(event.error);
        setProgress(null);
        jobIdRef.current = null;
        return;
      }
      if (event.done) {
        setStatus('done');
        setResult(event);
        setProgress(null);
        jobIdRef.current = null;
      }
    });
  }, [api, showToast]);

  const chooseTarget = useCallback(async (): Promise<string | null> => {
    if (!api) return null;
    try {
      const chosen = await api.chooseExportTarget({ defaultName });
      if (chosen.canceled || !chosen.path) return null;
      setOutputPath(chosen.path);
      await runPrecheck(presetId, chosen.path);
      return chosen.path;
    } catch (error: unknown) {
      showToast(`选择导出位置失败：${String(error)}`);
      return null;
    }
  }, [api, defaultName, presetId, runPrecheck, showToast]);

  const startExport = useCallback(async () => {
    if (!api || !project) return;
    let target = outputPath;
    let check = precheck;
    if (!target) {
      target = await chooseTarget();
      if (!target) return;
      // 选择位置后立即按该目录重算预检（避免用到旧的 targetDir）
      try {
        check = await api.precheckExport({
          durationMs,
          presetId,
          targetDir: dirname(target),
          hasUpscaleSource: hasUpscaleSource(project),
        });
        setPrecheck(check);
      } catch (error: unknown) {
        setStatus('failed');
        setFailure(`空间预检失败：${String(error)}`);
        return;
      }
    }
    if (!check?.allowed) {
      setStatus('ready');
      showToast('空间预检未通过，请先处理阻止项');
      return;
    }

    setFailure(null);
    setResult(null);
    setStatus('exporting');
    setProgress(null);
    try {
      const started = await api.startExport({
        project,
        presetId,
        burnSubtitles: burnIn,
        outputPath: target,
      });
      jobIdRef.current = started.jobId;
    } catch (error: unknown) {
      setStatus('failed');
      setFailure(String(error));
    }
  }, [api, project, outputPath, chooseTarget, precheck, presetId, burnIn, showToast, durationMs]);

  const cancelExport = useCallback(async () => {
    if (!api || !jobIdRef.current) return;
    try {
      await api.cancelExport(jobIdRef.current);
    } catch (error: unknown) {
      showToast(`取消失败：${String(error)}`);
    }
  }, [api, showToast]);

  const reveal = useCallback(async () => {
    if (!api || !result?.outputPath) return;
    await api.revealExport(result.outputPath);
  }, [api, result]);

  // 完成后再次导出：清空目标，重新选择，避免覆盖同名成片
  const exportAgain = useCallback(() => {
    setStatus('idle');
    setResult(null);
    setProgress(null);
    setFailure(null);
    setOutputPath(null);
    void runPrecheck(presetId, null);
  }, [presetId, runPrecheck]);

  if (loadError) {
    return (
      <div className="page">
        <section className="panel">
          <h2 className="panel-title">无法进入导出</h2>
          <p>{loadError}</p>
          <Link className="button" to="/">
            返回首页
          </Link>
        </section>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="page">
        <p className="muted">正在读取项目…</p>
      </div>
    );
  }

  const is4K = presetId === '4k30';
  const exporting = status === 'exporting';
  const canStart = Boolean(precheck?.allowed) && status !== 'exporting' && status !== 'prechecking';
  const etaText =
    progress?.etaMs !== null && progress?.etaMs !== undefined
      ? `约剩 ${formatDuration(progress.etaMs)}`
      : '估算中…';

  return (
    <div className="page export-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">导出</p>
          <h1>{project.name}</h1>
          <p className="lead">
            固定 16:9 / 30fps / H.264 8bit + AAC 192kbps MP4；不提供编码器、码率、封装与帧率选项。
          </p>
        </div>
        <div className="export-header-meta">
          <span className="badge">时长 {formatDuration(durationMs)}</span>
          <Link className="button button-small" to={`/editor?project=${project.id}`}>
            返回编辑器
          </Link>
        </div>
      </header>

      <div className="two-column">
        <section className="panel">
          <h2 className="panel-title">输出分辨率</h2>
          <div className="option-list">
            {EXPORT_PRESETS.map((preset) => (
              <label
                key={preset.id}
                className={presetId === preset.id ? 'option is-selected' : 'option'}
              >
                <input
                  type="radio"
                  name="export-preset"
                  value={preset.id}
                  checked={presetId === preset.id}
                  disabled={exporting}
                  onChange={() => setPresetId(preset.id)}
                />
                <span className="option-main">
                  <strong>{preset.label}</strong>
                  <small>
                    {preset.width} × {preset.height} · {preset.fps}fps · H.264 8bit
                  </small>
                </span>
                {preset.isDefault ? <span className="tag">默认</span> : null}
              </label>
            ))}
          </div>
          <p className="hint">
            4K 导出固定 3840×2160 / 30fps，需约 40–65GB 可用空间；不做 4K60、H.265 输出、10bit/HDR。
          </p>
          {is4K && precheck?.upscaleWarning ? (
            <div className="inline-warning">
              <span>时间线包含 1080p 源，4K 导出会放大画面，清晰度不会提升。</span>
            </div>
          ) : null}
        </section>

        <section className="panel">
          <h2 className="panel-title">字幕</h2>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={burnIn}
              disabled={exporting}
              onChange={(event) => setBurnIn(event.target.checked)}
            />
            <span>
              <strong>烧录字幕</strong>
              <small>按项目级样式生成 ASS 并烧入画面；关闭后输出无字幕视频，可另行导出 SRT</small>
            </span>
          </label>
          <p className="hint">
            V1 只做烧录 + SRT，不做软字幕封装与字体导入。
            {project.subtitles.length === 0 ? ' 当前项目没有字幕。' : ` 当前 ${project.subtitles.length} 条字幕。`}
          </p>
        </section>
      </div>

      <section className="panel">
        <div className="pane-head">
          <h2 className="panel-title">空间预检</h2>
          <span className={precheck?.allowed ? 'badge badge-ok' : 'badge badge-warm'}>
            {status === 'prechecking' ? '检查中…' : precheck?.allowed ? '可以导出' : '未通过'}
          </span>
        </div>

        {durationMs > LIMITS.longProjectHintMs ? (
          <div className="inline-warning">
            <span>
              长项目（{formatDuration(durationMs)}）：导出耗时与临时磁盘占用随时长增长（3 小时 1080p 成片约
              9–13GB、4K 约 20–50GB）；导出中可随时取消，取消会清理临时文件。
            </span>
          </div>
        ) : null}

        <dl className="kv kv-wide">
          <div>
            <dt>预计成片</dt>
            <dd>{precheck ? formatBytes(precheck.estimatedBytes) : '—'}</dd>
          </div>
          <div>
            <dt>预计所需</dt>
            <dd>{precheck ? formatBytes(precheck.requiredBytes) : '—'}</dd>
          </div>
          <div>
            <dt>可用空间</dt>
            <dd>{precheck ? formatBytes(precheck.freeBytes) : '—'}</dd>
          </div>
          <div>
            <dt>目标目录</dt>
            <dd className="path-cell" title={precheck?.targetDir}>
              {precheck?.targetDir ?? '—'}
            </dd>
          </div>
          <div>
            <dt>文件系统</dt>
            <dd>{precheck?.fsType ?? '未识别'} · 临时文件与目标同卷</dd>
          </div>
          <div>
            <dt>字幕字体</dt>
            <dd className={precheck && !precheck.subtitleFont.available ? 'danger' : undefined}>
              {precheck ? precheck.subtitleFont.resolved : '—'}
              {precheck
                ? precheck.subtitleFont.available
                  ? '（Noto Sans SC 可用）'
                  : precheck.subtitleFont.fallback
                    ? '（回退字体）'
                    : '（缺失）'
                : ''}
            </dd>
          </div>
          {is4K && precheck?.estimatedTimeMs ? (
            <div>
              <dt>预计耗时</dt>
              <dd>
                {formatDuration(precheck.estimatedTimeMs.minMs)} – {formatDuration(precheck.estimatedTimeMs.maxMs)}
              </dd>
            </div>
          ) : null}
        </dl>

        {precheckError ? <p className="inline-error">{precheckError}</p> : null}
        {precheck?.reasons.map((reason) => (
          <p key={reason} className="inline-error">
            {reason}
          </p>
        ))}
        {precheck?.warnings.map((warning) => (
          <p key={warning} className="hint small">
            {warning}
          </p>
        ))}
        {precheck && !precheck.subtitleFont.cjkSupported && burnIn && project.subtitles.length > 0 ? (
          <p className="inline-error">
            系统缺少中文字幕字体，烧录会被阻止；请安装 Noto Sans SC，或关闭“烧录字幕”后导出。
          </p>
        ) : null}
        {precheck && !precheck.allowed && precheck.canUse1080p ? (
          <button type="button" className="button button-small" onClick={() => setPresetId('1080p')}>
            改用 1080p 导出
          </button>
        ) : null}

        <div className="action-row">
          <button type="button" className="button" disabled={exporting} onClick={() => void chooseTarget()}>
            {outputPath ? '更换导出位置' : '选择导出位置'}
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={!canStart}
            onClick={() => void startExport()}
          >
            开始导出
          </button>
          {exporting ? (
            <button type="button" className="button button-danger-ghost" onClick={() => void cancelExport()}>
              取消导出
            </button>
          ) : null}
        </div>
        {outputPath ? (
          <p className="hint small path-cell" title={outputPath}>
            目标文件：{outputPath}
          </p>
        ) : (
          <p className="hint small">未选择位置时，点击“开始导出”会先弹出保存对话框；同名文件不会被覆盖。</p>
        )}
      </section>

      {status === 'exporting' ? (
        <section className="panel export-progress">
          <div className="pane-head">
            <h2 className="panel-title">
              {STAGE_LABELS[progress?.stage ?? 'preparing']} · {Math.round(progress?.progress ?? 0)}%
            </h2>
            <span className="muted small">
              {progress
                ? `${msToTimecode(progress.outTimeMs)} / ${msToTimecode(durationMs)}${
                    progress.speed ? ` · ${progress.speed.toFixed(2)}×` : ''
                  }`
                : '正在启动 FFmpeg…'}
            </span>
          </div>
          <div className="export-progress-bar">
            <span style={{ width: `${Math.min(100, Math.max(0, progress?.progress ?? 0))}%` }} />
          </div>
          <p className="hint small">
            {etaText} · 导出期间请勿关闭应用；取消会终止 FFmpeg 并清理 .part 与 ASS 临时文件。
          </p>
        </section>
      ) : null}

      {status === 'done' && result ? (
        <section className="panel export-result is-done">
          <h2 className="panel-title">导出完成</h2>
          <dl className="kv kv-wide">
            <div>
              <dt>成片大小</dt>
              <dd>{result.sizeBytes ? formatBytes(result.sizeBytes) : '—'}</dd>
            </div>
            <div>
              <dt>实际时长</dt>
              <dd>{result.durationMs !== undefined ? msToTimecode(result.durationMs) : '—'}</dd>
            </div>
            <div>
              <dt>规格</dt>
              <dd>{is4K ? '4K 30fps' : '1080p 30fps'} · H.264 8bit + AAC</dd>
            </div>
            <div>
              <dt>文件</dt>
              <dd className="path-cell" title={result.outputPath}>
                {result.outputPath}
              </dd>
            </div>
          </dl>
          <div className="action-row">
            <button type="button" className="button button-primary" onClick={() => void reveal()}>
              打开所在文件夹
            </button>
            <button type="button" className="button" onClick={exportAgain}>
              再次导出
            </button>
          </div>
        </section>
      ) : null}

      {status === 'failed' && failure ? (
        <section className="panel export-result is-failed">
          <h2 className="panel-title">导出失败</h2>
          <p className="inline-error">{failure}</p>
          <p className="hint small">.part 与 ASS 临时文件已清理；可调整参数后重试。</p>
          <div className="action-row">
            <button type="button" className="button button-primary" onClick={() => void startExport()}>
              重试
            </button>
            <button type="button" className="button" onClick={exportAgain}>
              重新选择位置
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
