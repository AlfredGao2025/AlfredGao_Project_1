import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';
import type { PreviewCopyStatus } from '@shared/ipc';
import type { MediaAsset, ProjectFile } from '@shared/types';

/**
 * H.265 4K 预览副本状态管理（MED-08 / PRV-02）
 *
 * - 只对 needsPreviewCopy 的素材（H.265 4K 8bit 源）订阅状态。
 * - 主进程通过 preview:event 推送进度；项目打开时主动查询一次。
 * - 导入后由编辑器自动触发生成；用户删除后不自动重建（遵循“缺失时提示重建”）。
 */
export interface PreviewCopyController {
  statuses: Record<string, PreviewCopyStatus>;
  generate: (asset: MediaAsset) => Promise<void>;
  cancel: (assetId: string) => Promise<void>;
  remove: (assetId: string) => Promise<void>;
}

export function usePreviewCopies(project: ProjectFile | null): PreviewCopyController {
  const { showToast } = useToast();
  const api = getQingJianApi();
  const [statuses, setStatuses] = useState<Record<string, PreviewCopyStatus>>({});

  const eligibleKey = useMemo(
    () =>
      (project?.media ?? [])
        .filter((asset) => asset.needsPreviewCopy)
        .map((asset) => asset.id)
        .sort()
        .join(','),
    [project?.media],
  );

  // 项目打开 / 素材变化时查询一次状态
  useEffect(() => {
    if (!api || !eligibleKey) return;
    let cancelled = false;
    void api
      .getPreviewStatuses(eligibleKey.split(','))
      .then((list) => {
        if (cancelled) return;
        setStatuses((prev) => {
          const next = { ...prev };
          for (const status of list) next[status.assetId] = status;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, eligibleKey]);

  // 订阅主进程进度事件
  useEffect(() => {
    if (!api) return;
    return api.onPreviewEvent((event) => {
      setStatuses((prev) => ({
        ...prev,
        [event.assetId]: {
          assetId: event.assetId,
          state: event.state,
          progress: event.progress,
          sizeBytes: event.sizeBytes,
          error: event.error,
          url: event.url,
        },
      }));
      if (event.state === 'ready') showToast('1080p H.264 预览副本已生成', 'success');
      if (event.state === 'failed') showToast(`预览副本生成失败：${event.error ?? '未知错误'}`);
    });
  }, [api, showToast]);

  const generate = useCallback(
    async (asset: MediaAsset) => {
      if (!api) {
        showToast('预览副本生成需要在桌面端运行');
        return;
      }
      try {
        const status = await api.generatePreview({
          assetId: asset.id,
          sourcePath: asset.path,
          fileName: asset.fileName,
          durationMs: asset.durationMs,
        });
        setStatuses((prev) => ({ ...prev, [asset.id]: status }));
        showToast('已开始生成 1080p H.264 预览副本（可取消）');
      } catch (error: unknown) {
        showToast(`生成预览副本失败：${String(error)}`);
      }
    },
    [api, showToast],
  );

  const cancel = useCallback(
    async (assetId: string) => {
      if (!api) return;
      try {
        await api.cancelPreview(assetId);
        setStatuses((prev) => ({ ...prev, [assetId]: { assetId, state: 'missing', progress: 0 } }));
        showToast('已取消预览副本生成');
      } catch (error: unknown) {
        showToast(`取消失败：${String(error)}`);
      }
    },
    [api, showToast],
  );

  const remove = useCallback(
    async (assetId: string) => {
      if (!api) return;
      try {
        await api.deletePreview(assetId);
        setStatuses((prev) => ({ ...prev, [assetId]: { assetId, state: 'missing', progress: 0 } }));
        showToast('预览副本已删除（原片与导出不受影响）', 'success');
      } catch (error: unknown) {
        showToast(`删除失败：${String(error)}`);
      }
    },
    [api, showToast],
  );

  return { statuses, generate, cancel, remove };
}
