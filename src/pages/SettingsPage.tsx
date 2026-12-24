import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import type { AppInfo, LocalModelInfo, ModelOverview, ModelProgressEvent, PreviewCopyEntry } from '@shared/ipc';
import { formatBytes } from '@shared/media';
import { formatModelBytes } from '@shared/models';
import { formatDuration } from '@shared/time';

const MODEL_STATE_LABEL: Record<LocalModelInfo['state'], string> = {
  missing: '未下载',
  partial: '未完成',
  ready: '已就绪',
  corrupt: '损坏',
};

function modelBadgeClass(state: LocalModelInfo['state']): string {
  if (state === 'ready') return 'badge badge-ok';
  if (state === 'corrupt') return 'badge badge-danger';
  if (state === 'partial') return 'badge badge-warm';
  return 'badge';
}

/** 设置页：运行环境、本地模型、预览副本缓存管理 */
export default function SettingsPage() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [copies, setCopies] = useState<PreviewCopyEntry[]>([]);
  const [copiesLoading, setCopiesLoading] = useState(true);
  const [models, setModels] = useState<ModelOverview | null>(null);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelEvent, setModelEvent] = useState<ModelProgressEvent | null>(null);
  const [modelBusyId, setModelBusyId] = useState<string | null>(null);
  const { showToast } = useToast();
  const hasBridge = typeof window.qingjian !== 'undefined';

  const loadCopies = useCallback(async () => {
    if (!window.qingjian) {
      setCopiesLoading(false);
      return;
    }
    try {
      setCopies(await window.qingjian.listPreviewCopies());
    } catch (error: unknown) {
      showToast(`读取预览副本失败：${String(error)}`);
    } finally {
      setCopiesLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadCopies();
    if (!window.qingjian) return;
    // 生成/删除完成后刷新列表
    return window.qingjian.onPreviewEvent((event) => {
      if (event.state === 'ready' || event.state === 'failed' || event.state === 'missing') void loadCopies();
    });
  }, [loadCopies]);

  const loadInfo = useCallback(async () => {
    if (!window.qingjian) {
      setLoading(false);
      return;
    }
    try {
      setInfo(await window.qingjian.getAppInfo());
    } catch (error) {
      showToast(`读取运行环境失败：${String(error)}`);
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const loadModels = useCallback(async () => {
    if (!window.qingjian) {
      setModelsLoading(false);
      return;
    }
    try {
      setModels(await window.qingjian.listModels());
    } catch (error: unknown) {
      showToast(`读取本地模型失败：${String(error)}`);
    } finally {
      setModelsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadModels();
    if (!window.qingjian) return;
    return window.qingjian.onModelEvent((event) => {
      setModelEvent(event);
      if (event.state === 'ready' || event.state === 'failed' || event.state === 'canceled') void loadModels();
    });
  }, [loadModels]);

  const withModelBusy = useCallback(
    async (id: string, action: () => Promise<unknown>, successText?: string) => {
      setModelBusyId(id);
      try {
        await action();
        if (successText) showToast(successText, 'success');
      } catch (error: unknown) {
        const raw = error instanceof Error ? error.message : String(error);
        showToast(raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, ''));
      } finally {
        setModelBusyId(null);
        void loadModels();
      }
    },
    [loadModels, showToast],
  );

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">本地优先</p>
          <h1>设置</h1>
          <p className="lead">全部能力在本机完成：不上传音视频与文本、不需要账号与 API Key，仅模型下载需要联网。</p>
        </div>
        <button
          type="button"
          className="button"
          onClick={() => {
            setLoading(true);
            void loadInfo().then(() => showToast('运行环境已刷新', 'success'));
          }}
          disabled={!hasBridge || loading}
        >
          重新读取
        </button>
      </header>

      {!hasBridge ? (
        <section className="panel muted-panel">
          <h2 className="panel-title">未检测到桌面桥接</h2>
          <p>
            当前页面运行在浏览器中，preload 注入的 window.qingjian 不存在，因此无法读取主进程信息。
            请使用 <code>npm run dev</code> 启动 Electron 桌面端查看。
          </p>
        </section>
      ) : null}

      <section className="panel">
        <h2 className="panel-title">运行环境</h2>
        {loading && !info ? (
          <p className="muted">读取中…</p>
        ) : info ? (
          <dl className="kv kv-wide">
            <div>
              <dt>应用版本</dt>
              <dd>
                {info.appName} v{info.version}
              </dd>
            </div>
            <div>
              <dt>Electron / Chromium</dt>
              <dd>
                {info.electronVersion} / {info.chromeVersion}
              </dd>
            </div>
            <div>
              <dt>Node</dt>
              <dd>{info.nodeVersion}</dd>
            </div>
            <div>
              <dt>平台</dt>
              <dd>
                {info.platform} · {info.arch}
              </dd>
            </div>
            <div>
              <dt>ffprobe</dt>
              <dd>{info.ffprobeAvailable ? '可用（导入/探测就绪）' : '未检测到，请安装 FFmpeg 或设置 QINGJIAN_FFPROBE'}</dd>
            </div>
            <div>
              <dt>字幕字体</dt>
              <dd className={info.subtitleFont.available ? undefined : 'danger'}>
                {info.subtitleFont.resolved}
                {info.subtitleFont.available
                  ? '（Noto Sans SC 可用）'
                  : info.subtitleFont.fallback
                    ? '（Noto Sans SC 缺失，已回退）'
                    : '（缺失，烧录中文字幕可能缺字）'}
              </dd>
            </div>
            <div>
              <dt>用户数据目录</dt>
              <dd className="path">{info.userDataPath}</dd>
            </div>
            <div>
              <dt>模型目录</dt>
              <dd className="path">{info.modelsPath}</dd>
            </div>
            <div>
              <dt>缓存目录</dt>
              <dd className="path">{info.cachePath}</dd>
            </div>
          </dl>
        ) : (
          <p className="muted">暂无数据</p>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">本地模型（智能字幕）</h2>
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => void loadModels()}
            disabled={!hasBridge}
          >
            刷新
          </button>
        </div>
        <p className="hint">
          {modelsLoading && !models
            ? '读取模型状态…'
            : models?.builtinTotalBytes
              ? models.builtinNotice
              : '当前安装包未内置模型，首次使用按需下载或导入。'}
          模型目录独立于项目，删除不影响项目与字幕；识别与翻译完全本地，仅下载其他档位需要联网。
        </p>
        {modelsLoading && !models ? (
          <p className="muted">读取模型状态…</p>
        ) : models ? (
          <>
            <p className="muted small">
              默认组合：{models.totalHint}
              {` · 默认 ASR 档位 ${models.defaultAsrTier}`}
            </p>
            <p className={models.disk.ok ? 'hint small' : 'hint small danger'}>{models.disk.message}</p>
            <p className={models.memory.adequate ? 'hint small' : 'hint small danger'}>
              {models.memory.message}
            </p>
            <p className="hint small">
              引擎检测：whisper.cpp {models.asrEngineAvailable ? '可用' : '未检测到'} · Opus-MT{' '}
              {models.translateEngineAvailable ? '可用' : '未检测到'}。
              {!models.downloadSourceConfigured ? ` ${models.downloadSourceNote}` : ''}
            </p>
            <div className="copy-list">
              {models.models.map((model) => {
                const downloading = modelEvent?.id === model.id && modelEvent.state === 'downloading';
                return (
                  <div key={model.id} className="copy-row">
                    <div className="copy-info">
                      <p className="copy-name">
                        {model.label} <span className={modelBadgeClass(model.state)}>{MODEL_STATE_LABEL[model.state]}</span>
                        {model.required ? <span className="badge">默认组合</span> : null}
                        {model.builtinAvailable ? <span className="badge">安装包内置</span> : null}
                      </p>
                      <p className="muted small">
                        {model.approxLabel}
                        {model.sizeBytes > 0 ? ` · 占用 ${formatModelBytes(model.sizeBytes)}` : ''}
                        {model.partialBytes > 0 ? ` · .part ${formatModelBytes(model.partialBytes)}` : ''}
                        {model.state !== 'missing' ? ` · ${model.message}` : ''}
                      </p>
                      {downloading ? (
                        <div className="export-progress-bar">
                          <span style={{ width: `${Math.min(100, Math.max(0, modelEvent?.progress ?? 0))}%` }} />
                        </div>
                      ) : null}
                    </div>
                    <div className="copy-actions">
                      {downloading ? (
                        <button
                          type="button"
                          className="button button-small button-ghost"
                          onClick={() => void window.qingjian?.cancelModelDownload(model.id)}
                        >
                          取消
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="button button-small"
                          disabled={
                            modelBusyId !== null || !models.downloadSourceConfigured || model.state === 'ready'
                          }
                          title={
                            models.downloadSourceConfigured
                              ? '从配置的模型源下载（保留 .part 可续传）'
                              : '未配置下载源，可用“导入”离线安装'
                          }
                          onClick={() =>
                            void withModelBusy(model.id, () => window.qingjian!.downloadModel(model.id), '模型下载完成')
                          }
                        >
                          下载
                        </button>
                      )}
                      <button
                        type="button"
                        className="button button-small"
                        disabled={modelBusyId !== null}
                        onClick={() =>
                          void withModelBusy(model.id, () => window.qingjian!.importLocalModel(model.id), '模型已导入')
                        }
                      >
                        导入
                      </button>
                      {model.builtinAvailable ? (
                        <button
                          type="button"
                          className="button button-small"
                          disabled={modelBusyId !== null}
                          title="从安装包内置文件重建（按内置 SHA-256 校验，无需联网）"
                          onClick={() =>
                            void withModelBusy(
                              model.id,
                              () => window.qingjian!.restoreBuiltinModel(model.id),
                              '已从安装包恢复内置模型',
                            )
                          }
                        >
                          恢复内置
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="button button-small button-ghost"
                        disabled={modelBusyId !== null || (model.state !== 'ready' && model.partialBytes === 0)}
                        onClick={() => void withModelBusy(model.id, () => window.qingjian!.deleteModel(model.id), '模型已删除')}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="muted">暂无模型数据</p>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">本地与隐私</h2>
        <ul className="plain-list">
          <li>素材探测、预览、语音识别、翻译与导出全部在本机完成；不上传素材、字幕或项目，不使用云端 API / API Key。</li>
          <li>Windows 安装包内置 ASR small 与 Opus-MT int8 模型，首启无需联网；联网只发生在你主动下载其他档位模型时，也可“导入本地模型”完全离线使用。删除模型不影响项目与字幕。</li>
          <li>V1 不提供撤销/重做、云同步、账号登录与自动更新；删除项目/片段/字幕/模型均有二次确认。</li>
        </ul>
        <p className="hint">
          许可：FFmpeg（含 libx264，GPL）、whisper.cpp（MIT）、Whisper 模型（MIT）、Opus-MT（CC-BY-4.0）、Noto Sans SC（OFL）。
          本项目定位个人自用，不分发安装包、源码或项目文件。
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">存储与缓存</h2>
        <ul className="plain-list">
          <li>项目文件：单个 UTF-8 JSON（.qjproj），自动保存 + 1 个备份，删除前确认（V1 不提供撤销）。</li>
          <li>本地模型：安装包内置 ASR small + Opus-MT int8 + Qwen2.5-3B（合计约 2.4GB，首启复制到模型目录），其余档位按需下载；Qwen2.5-7B 为可选高质量模式（需单独获取，不随包内置）。</li>
          <li>缓存：缩略图 / 波形 / H.265 4K 预览副本，可清理，不影响原始素材与项目。</li>
        </ul>
        <p className="hint">
          模型下载、校验、删除与占用空间在“本地模型”面板管理；ASR/翻译检查点保留在缓存目录，可在编辑器“智能字幕”弹窗中清除。
        </p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">H.265 4K 预览副本</h2>
          <button type="button" className="button button-ghost button-small" onClick={() => void loadCopies()}>
            刷新
          </button>
        </div>
        <p className="hint">
          仅 H.265 4K 8bit 源需要 1080p H.264 预览副本（V1 唯一代理例外）。副本只用于预览，导出始终读原片；
          删除不影响原片与导出。H.264 4K 源直接降采样预览，不生成副本。
        </p>

        {copiesLoading ? (
          <p className="muted">读取缓存…</p>
        ) : copies.length === 0 ? (
          <div className="empty-block">
            <p>暂无预览副本</p>
            <small>导入 H.265 4K 8bit 素材后会自动生成，也可在素材库/检查器中手动重建。</small>
          </div>
        ) : (
          <div className="copy-list">
            {copies.map((copy) => (
              <div key={copy.assetId} className="copy-row">
                <div className="copy-info">
                  <p className="copy-name">{copy.fileName}</p>
                  <p className="muted small">
                    {copy.state === 'ready' ? formatBytes(copy.sizeBytes) : copy.state === 'generating' ? '生成中…' : '生成失败'}
                    {' · '}
                    {formatDuration(copy.durationMs)}
                    {copy.sourcePath ? ` · ${copy.sourcePath}` : ''}
                  </p>
                </div>
                <div className="copy-actions">
                  {copy.state === 'generating' ? (
                    <button
                      type="button"
                      className="button button-small button-ghost"
                      onClick={async () => {
                        await window.qingjian?.cancelPreview(copy.assetId);
                        await loadCopies();
                      }}
                    >
                      取消
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button-small"
                      disabled={!copy.sourcePath}
                      onClick={async () => {
                        try {
                          await window.qingjian?.generatePreview({
                            assetId: copy.assetId,
                            sourcePath: copy.sourcePath,
                            fileName: copy.fileName,
                            durationMs: copy.durationMs,
                          });
                          showToast('已开始重建预览副本');
                          await loadCopies();
                        } catch (error: unknown) {
                          showToast(`重建失败：${String(error)}`);
                        }
                      }}
                    >
                      重建
                    </button>
                  )}
                  <button
                    type="button"
                    className="button button-small button-ghost"
                    onClick={async () => {
                      await window.qingjian?.deletePreview(copy.assetId);
                      showToast('预览副本已删除（原片与导出不受影响）', 'success');
                      await loadCopies();
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
