import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';
import { createEmptyProject } from '@shared/project';
import { removeAsset } from '@shared/timeline';
import type { EditResult } from '@shared/timeline';
import type { MediaAsset, ProjectFile } from '@shared/types';

/**
 * 编辑器项目状态（DATA-02 自动保存 + TL-02 编辑入口）
 *
 * - 项目状态保存在 projectRef + state 双份：ref 用于在事件回调里读取最新值，
 *   state 驱动渲染，避免闭包拿到旧项目。
 * - 任何编辑成功后 800ms 防抖自动保存；保存前把 updatedAt 盖上时间戳。
 * - 不提供撤销/重做（V1 明确不做）：依赖自动保存、1 个备份与删除确认。
 */

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export interface EditorProject {
  project: ProjectFile | null;
  loading: boolean;
  loadError: string | null;
  thumbnails: Record<string, string>;
  waveforms: Record<string, string>;
  /** 磁盘上已找不到的素材 id（MED-02） */
  missingAssetIds: string[];
  /** 主文件损坏时是否从备份恢复 */
  restoredFromBackup: boolean;
  saveState: SaveState;
  lastSavedAt: string | null;
  /** 导入素材（打开系统文件选择框），返回本次新增的素材 */
  importMedia: () => Promise<MediaAsset[]>;
  /** 重新定位缺失素材 */
  relocateAsset: (assetId: string) => Promise<void>;
  /** 移除素材及引用片段 */
  removeMediaAsset: (assetId: string) => void;
  /** 统一编辑入口：纯函数结果直接落到项目状态 */
  applyEdit: (fn: (project: ProjectFile) => EditResult) => EditResult | undefined;
  /** 立即保存（供手动保存/退出前使用） */
  saveNow: () => Promise<void>;
}

export function useEditorProject(projectId: string | null): EditorProject {
  const { showToast } = useToast();
  const [project, setProject] = useState<ProjectFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [waveforms, setWaveforms] = useState<Record<string, string>>({});
  const [missingAssetIds, setMissingAssetIds] = useState<string[]>([]);
  const [restoredFromBackup, setRestoredFromBackup] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const projectRef = useRef<ProjectFile | null>(null);
  const dirtyRef = useRef(false);

  /** 就地更新引用与渲染状态，保证事件回调总能读到最新项目 */
  const commitProject = useCallback((next: ProjectFile) => {
    projectRef.current = next;
    setProject(next);
    dirtyRef.current = true;
  }, []);

  // 加载项目；无 id 时创建内存草稿（首次编辑后才落盘）
  useEffect(() => {
    let cancelled = false;
    const api = getQingJianApi();

    if (!projectId) {
      const draft = createEmptyProject('未命名项目');
      projectRef.current = draft;
      dirtyRef.current = false;
      setProject(draft);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    if (!api) {
      setLoadError('当前运行在浏览器预览中，缺少桌面桥接，无法读取本地项目文件');
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setLoadError(null);

    void api
      .loadProject(projectId)
      .then(async (loaded) => {
        if (cancelled) return;
        projectRef.current = loaded.project;
        dirtyRef.current = false;
        setProject(loaded.project);
        setThumbnails(loaded.thumbnails);
        setWaveforms(loaded.waveforms);
        setRestoredFromBackup(loaded.restoredFromBackup);
        if (loaded.restoredFromBackup) {
          showToast('主项目文件读取失败，已从最近一次备份恢复', 'success');
        }

        const missing = await api.checkMissingAssets(
          loaded.project.media.map((asset) => ({ id: asset.id, path: asset.path })),
        );
        if (!cancelled) setMissingAssetIds(missing);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(`打开项目失败：${String(error)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, showToast]);

  // 自动保存：800ms 防抖；失败只提示，不阻塞编辑
  useEffect(() => {
    if (!project || !dirtyRef.current) return;
    const api = getQingJianApi();
    if (!api) return;

    setSaveState('saving');
    const timer = window.setTimeout(() => {
      const stamped: ProjectFile = { ...project, updatedAt: new Date().toISOString() };
      void api
        .saveProject(stamped)
        .then((result) => {
          if (projectRef.current) projectRef.current = { ...projectRef.current, updatedAt: stamped.updatedAt };
          dirtyRef.current = false;
          setSaveState('saved');
          setLastSavedAt(result.savedAt);
        })
        .catch((error: unknown) => {
          setSaveState('error');
          showToast(`自动保存失败：${String(error)}`);
        });
    }, 800);

    return () => window.clearTimeout(timer);
  }, [project, showToast]);

  const applyEdit = useCallback(
    (fn: (current: ProjectFile) => EditResult): EditResult | undefined => {
      const current = projectRef.current;
      if (!current) return undefined;
      const result = fn(current);
      if (!result.ok) {
        showToast(result.error);
        return result;
      }
      if (result.message) showToast(result.message, 'success');
      commitProject({ ...result.project, updatedAt: new Date().toISOString() });
      return result;
    },
    [commitProject, showToast],
  );

  const importMedia = useCallback(async (): Promise<MediaAsset[]> => {
    const api = getQingJianApi();
    if (!api) {
      showToast('素材导入需要在桌面端运行（npm run dev 或打包后启动）');
      return [];
    }

    let result;
    try {
      result = await api.importMedia();
    } catch (error: unknown) {
      showToast(`导入失败：${String(error)}`);
      return [];
    }

    const current = projectRef.current;
    if (!current) return [];

    const existingPaths = new Set(current.media.map((asset) => asset.path));
    const fresh = result.assets.filter((asset) => !existingPaths.has(asset.path));
    const duplicates = result.assets.length - fresh.length;

    if (fresh.length > 0) {
      if (result.thumbnails) setThumbnails((prev) => ({ ...prev, ...result.thumbnails }));
      if (result.waveforms) setWaveforms((prev) => ({ ...prev, ...result.waveforms }));
      commitProject({ ...current, media: [...current.media, ...fresh] });
      showToast(`已导入 ${fresh.length} 个素材`, 'success');
    }
    if (duplicates > 0) showToast(`${duplicates} 个素材已在素材库中，已跳过`);
    for (const rejected of result.rejected) {
      showToast(`${rejected.fileName}：${rejected.reason}`);
    }
    return fresh;
  }, [commitProject, showToast]);

  const relocateAsset = useCallback(
    async (assetId: string) => {
      const api = getQingJianApi();
      if (!api) {
        showToast('重新定位需要在桌面端运行');
        return;
      }
      try {
        const relocated = await api.relocateMedia(assetId);
        if (!relocated) return;
        const current = projectRef.current;
        if (!current) return;
        commitProject({
          ...current,
          media: current.media.map((asset) => (asset.id === assetId ? { ...relocated.asset, id: assetId } : asset)),
        });
        if (relocated.thumbnail) setThumbnails((prev) => ({ ...prev, [assetId]: relocated.thumbnail as string }));
        if (relocated.waveform) setWaveforms((prev) => ({ ...prev, [assetId]: relocated.waveform as string }));
        setMissingAssetIds((prev) => prev.filter((id) => id !== assetId));
        showToast('素材已重新定位', 'success');
      } catch (error: unknown) {
        showToast(`重新定位失败：${String(error)}`);
      }
    },
    [commitProject, showToast],
  );

  const removeMediaAsset = useCallback(
    (assetId: string) => {
      applyEdit((current) => removeAsset(current, assetId));
    },
    [applyEdit],
  );

  const saveNow = useCallback(async () => {
    const api = getQingJianApi();
    const current = projectRef.current;
    if (!api || !current) return;
    setSaveState('saving');
    try {
      const stamped = { ...current, updatedAt: new Date().toISOString() };
      const result = await api.saveProject(stamped);
      projectRef.current = stamped;
      dirtyRef.current = false;
      setSaveState('saved');
      setLastSavedAt(result.savedAt);
    } catch (error: unknown) {
      setSaveState('error');
      showToast(`保存失败：${String(error)}`);
    }
  }, [showToast]);

  return {
    project,
    loading,
    loadError,
    thumbnails,
    waveforms,
    missingAssetIds,
    restoredFromBackup,
    saveState,
    lastSavedAt,
    importMedia,
    relocateAsset,
    removeMediaAsset,
    applyEdit,
    saveNow,
  };
}

/** 保存状态文案（编辑器顶部展示） */
export function saveStateText(state: SaveState, lastSavedAt: string | null): string {
  if (state === 'saving') return '自动保存中…';
  if (state === 'error') return '自动保存失败';
  if (state === 'saved') {
    if (!lastSavedAt) return '已保存';
    const time = new Date(lastSavedAt);
    return `已保存 ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
  }
  return '尚未修改';
}
