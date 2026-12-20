import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import type { AppInfo } from '@shared/ipc';

/** 设置页骨架：展示运行环境与本地目录；模型管理、缓存清理在后续里程碑接入 */
export default function SettingsPage() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const { showToast } = useToast();
  const hasBridge = typeof window.qingjian !== 'undefined';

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
        <p className="hint">模型下载、缓存清理与预览副本管理分别在 M3 与 M1 接入。</p>
      </section>
    </div>
  );
}
