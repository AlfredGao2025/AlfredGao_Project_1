import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import type { AppInfo, PreviewCopyEntry } from '@shared/ipc';
import { formatBytes } from '@shared/media';
import { formatDuration } from '@shared/time';

/** 设置页：运行环境、本地目录与预览副本缓存管理（MED-08） */
export default function SettingsPage() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [copies, setCopies] = useState<PreviewCopyEntry[]>([]);
  const [copiesLoading, setCopiesLoading] = useState(true);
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
        <h2 className="panel-title">存储与缓存</h2>
        <ul className="plain-list">
          <li>项目文件：单个 UTF-8 JSON（.qjproj），自动保存 + 1 个备份，删除前确认（V1 不提供撤销）。</li>
          <li>本地模型：首次使用下载，默认 ASR small + Opus-MT int8 约 350–500MB（以 POC-03 manifest 为准）。</li>
          <li>缓存：缩略图 / 波形 / H.265 4K 预览副本，可清理，不影响原始素材与项目。</li>
        </ul>
        <p className="hint">模型下载与模型缓存清理在 M3 接入。</p>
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
