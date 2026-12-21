import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CANVAS, LIMITS } from '@shared/constants';
import { createEmptyProject } from '@shared/project';
import { formatDuration } from '@shared/time';
import type { ProjectSummary } from '@shared/ipc';
import ConfirmDialog from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';

const M2_DONE = [
  '素材导入：ffprobe 探测、10GB 上限、4K/编码/位深/HDR 兼容判定',
  '素材库：缩略图/波形、筛选搜索、4K 标识、缺失素材重新定位/移除',
  '时间线：V1 无空隙入轨、波纹裁剪、分割、波纹删除、前移/后移/拖拽重排',
  'A1 音频：自由起点、不重叠、音量 0–200%、淡入淡出 0–5s',
  '预览：固定 1080p 画布、播放/暂停、逐帧、拖动定位、app-media:// 读取',
  'H.265 4K：自动生成 1080p H.264 预览副本（进度/取消/删除/重建 + 设置页缓存管理）',
  '长 GOP：seek 首帧 poster 占位与「定位中」提示，输出 seek 性能日志',
  '手动字幕：新建 3s、编辑（空值恢复）、删除确认、0.1s 微调、合并/拆分、不重叠',
  '字幕样式：字号 36–72、颜色/描边/位置/背景条，预览与 ASS 共用参数（4K 2×）',
  'SRT 导出：UTF-8、按开始时间、不写样式；ASS 默认烧录，可关闭输出无字幕视频',
  '导出：1080p 默认 / 4K30 可选，空间预检、进度/取消/完成、.part 原子替换与残留清理',
  '任务中心：导出/识别/翻译/模型下载/预览副本统一进度、分片批次、预计剩余与取消',
  '全局导出入口：侧栏显示进度/取消，完成后打开所在文件夹',
  '字幕字体：Noto Sans SC 检测与中文回退；长项目输入去重 + 滤镜脚本',
  '数据：自动保存、1 个备份与恢复、删除二次确认、项目列表',
];

const NEXT_STEPS = [
  'M5 余项：Windows/macOS 实机验证（取消进程树、字体检测、文件系统预检）',
  'V1.1：撤销/重做、波形 peaks 交互、large-v3 档、Qwen 翻译评估',
];

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 首页：项目列表 + 新建/打开/删除（DATA-02 删除确认） */
export default function HomePage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const api = getQingJianApi();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingDelete, setPendingDelete] = useState<ProjectSummary | null>(null);

  const refresh = useCallback(async () => {
    if (!api) {
      setLoading(false);
      return;
    }
    try {
      setProjects(await api.listProjects());
    } catch (error: unknown) {
      showToast(`读取项目列表失败：${String(error)}`);
    } finally {
      setLoading(false);
    }
  }, [api, showToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createProject = useCallback(async () => {
    if (!api) {
      showToast('新建项目需要在桌面端运行');
      return;
    }
    const project = createEmptyProject(`未命名项目 ${new Date().toLocaleDateString('zh-CN')}`);
    try {
      await api.saveProject(project);
      navigate(`/editor?project=${project.id}`);
    } catch (error: unknown) {
      showToast(`新建项目失败：${String(error)}`);
    }
  }, [api, navigate, showToast]);

  const confirmDelete = useCallback(async () => {
    if (!api || !pendingDelete) return;
    try {
      await api.deleteProject(pendingDelete.id);
      showToast('项目已删除（不删除原始素材）', 'success');
      setPendingDelete(null);
      await refresh();
    } catch (error: unknown) {
      showToast(`删除项目失败：${String(error)}`);
    }
  }, [api, pendingDelete, refresh, showToast]);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">M2 · 字幕与导出</p>
          <h1>轻剪</h1>
          <p className="lead">
            个人自用、本地优先的桌面视频剪辑工具：导入素材 → 单轨时间线剪辑 → 固定 1080p 画布预览 → 导出。
            全部处理在本机完成，不上传音视频、不需要账号与 API Key。
          </p>
        </div>
        <div className="spec-chips" aria-label="V1 固定规格">
          <span className="chip">
            画布 {CANVAS.width}×{CANVAS.height}
          </span>
          <span className="chip">{CANVAS.fps}fps · 16:9</span>
          <span className="chip">单项目 ≤ {formatDuration(LIMITS.maxProjectMs)}</span>
          <span className="chip">单文件 ≤ 10GB</span>
        </div>
      </header>

      {!api ? (
        <section className="panel muted-panel">
          <h2 className="panel-title">未检测到桌面桥接</h2>
          <p>
            当前页面运行在浏览器中，无法读取本地项目文件与导入素材。请使用 <code>npm run dev</code> 启动 Electron
            桌面端，或启动构建后的应用。
          </p>
          <p className="hint">仍可直接进入编辑器查看界面（数据仅存在内存中）。</p>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">我的项目</h2>
          <div className="panel-actions">
            <button type="button" className="button button-ghost button-small" onClick={() => void refresh()}>
              刷新
            </button>
            <button type="button" className="button button-primary" onClick={() => void createProject()}>
              新建项目
            </button>
          </div>
        </div>

        {loading ? (
          <p className="muted">读取项目列表…</p>
        ) : projects.length === 0 ? (
          <div className="empty-block">
            <p>还没有项目</p>
            <small>点击“新建项目”创建空时间线，然后导入本地视频或音频。</small>
          </div>
        ) : (
          <div className="project-grid">
            {projects.map((project) => (
              <article key={project.id} className="project-card">
                <div className="project-body">
                  <h3 className="project-name">{project.name}</h3>
                  <p className="project-meta">
                    {formatDuration(project.durationMs)} · V1 {project.videoClipCount} 段 · A1 {project.audioClipCount} 段
                  </p>
                  <p className="project-meta muted">更新于 {formatUpdatedAt(project.updatedAt)}</p>
                  <div className="media-badges">
                    {project.hasBackup ? <span className="badge">有备份</span> : null}
                    <span className="badge">{new Date(project.createdAt).toLocaleDateString('zh-CN')}</span>
                  </div>
                </div>
                <div className="project-actions">
                  <Link className="button button-small button-primary" to={`/editor?project=${project.id}`}>
                    打开
                  </Link>
                  <button
                    type="button"
                    className="button button-small button-ghost"
                    onClick={() => setPendingDelete(project)}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
        <p className="hint">项目以单个 JSON（.qjproj）保存在用户数据目录，自动保存并保留 1 个备份；删除项目不会删除原始素材。</p>
      </section>

      <div className="two-column">
        <section className="panel">
          <h2 className="panel-title">M2 已实现</h2>
          <ul className="check-list">
            {M2_DONE.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>

        <section className="panel">
          <h2 className="panel-title">后续里程碑</h2>
          <ul className="plain-list">
            {NEXT_STEPS.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除项目？"
        description={
          pendingDelete
            ? `将删除项目「${pendingDelete.name}」的项目文件与备份；不会删除磁盘上的原始素材。`
            : ''
        }
        hint="V1 不提供撤销/重做，请确认后再删除。"
        confirmText="确认删除"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
