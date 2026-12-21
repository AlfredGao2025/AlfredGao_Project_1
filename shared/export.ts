import { LIMITS, type ExportPresetId } from './constants';
import type { ProjectFile } from './types';

/**
 * 导出规格与空间预检（EXP-01 / EXP-02 / EXP-06）
 *
 * 口径：
 * - 1080p 默认 / 4K30 可选；固定 16:9/30fps/H.264 8bit + AAC 192kbps MP4。
 * - 1080p：所需 = max(20GB, 成片×1.5)，且可用 ≥20GB；
 *   4K：所需 = max(40GB, 成片×1.3)，不足阻止 4K 但允许改用 1080p。
 * - 同卷、FAT32 阻止、默认不加 faststart。
 */

export const GB = 1024 ** 3;

export interface ExportSpec {
  id: ExportPresetId;
  label: string;
  width: number;
  height: number;
  fps: number;
  videoBitrateBps: number;
  audioBitrateBps: number;
  /** ASS 字幕比例（1080p=1，4K=2） */
  assScale: number;
}

/** 两档固定导出规格（不提供编码器/码率选项） */
export const EXPORT_SPECS: Record<ExportPresetId, ExportSpec> = {
  '1080p': {
    id: '1080p',
    label: '1080p',
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrateBps: 8_000_000,
    audioBitrateBps: 192_000,
    assScale: 1,
  },
  '4k30': {
    id: '4k30',
    label: '4K 30fps',
    width: 3840,
    height: 2160,
    fps: 30,
    videoBitrateBps: 30_000_000,
    audioBitrateBps: 192_000,
    assScale: 2,
  },
};

/** 按码率示意估算成片大小（含 2% 容器/波动余量） */
export function estimateExportBytes(durationMs: number, presetId: ExportPresetId): number {
  const spec = EXPORT_SPECS[presetId];
  const seconds = Math.max(0, durationMs) / 1000;
  const bytesPerSecond = (spec.videoBitrateBps + spec.audioBitrateBps) / 8;
  return Math.round(bytesPerSecond * seconds * 1.02);
}

/** 预检所需空间：1080p max(20GB, 成片×1.5)；4K max(40GB, 成片×1.3) */
export function requiredSpaceBytes(estimatedBytes: number, presetId: ExportPresetId): number {
  if (presetId === '4k30') return Math.max(40 * GB, Math.round(estimatedBytes * 1.3));
  return Math.max(20 * GB, Math.round(estimatedBytes * 1.5));
}

export interface SpaceAssessmentInput {
  durationMs: number;
  presetId: ExportPresetId;
  freeBytes: number;
  /** 文件系统类型（Linux 由 df -T 获取；未知时传 undefined） */
  fsType?: string;
  /** 临时目录与目标是否同卷 */
  sameVolume?: boolean;
}

export interface SpaceAssessment {
  allowed: boolean;
  presetId: ExportPresetId;
  estimatedBytes: number;
  requiredBytes: number;
  freeBytes: number;
  /** 阻止原因（任一条即阻止） */
  reasons: string[];
  /** 非阻止提示（长项目、4K 性能、1080p 源放大等） */
  warnings: string[];
  /** 4K 空间不足时是否建议改用 1080p */
  canUse1080p: boolean;
}

/** 文件系统是否为 FAT32（导出会因 4GB 单文件限制失败） */
export function isFat32(fsType?: string): boolean {
  if (!fsType) return false;
  return /fat32|vfat|msdos/i.test(fsType);
}

/** 空间预检：阻止条件 + 提示 */
export function assessExportSpace(input: SpaceAssessmentInput): SpaceAssessment {
  const { presetId, freeBytes } = input;
  const spec = EXPORT_SPECS[presetId];
  const estimatedBytes = estimateExportBytes(input.durationMs, presetId);
  const requiredBytes = requiredSpaceBytes(estimatedBytes, presetId);
  const reasons: string[] = [];
  const warnings: string[] = [];
  let canUse1080p = false;

  if (input.durationMs > LIMITS.maxProjectMs) {
    reasons.push('项目总时长超过 180 分钟上限，无法导出');
  }
  if (isFat32(input.fsType)) {
    reasons.push(`目标磁盘为 FAT32（${input.fsType}），单个文件不能超过 4GB，请更换磁盘或格式`);
  }
  if (input.sameVolume === false) {
    reasons.push('临时目录与导出目标不在同一磁盘卷，请更换导出位置');
  }
  if (freeBytes < requiredBytes) {
    reasons.push(
      `${spec.label} 需要至少 ${formatGb(requiredBytes)} 可用空间（当前 ${formatGb(freeBytes)}）`,
    );
    if (presetId === '4k30') canUse1080p = true;
  }

  if (presetId === '4k30') {
    warnings.push('4K 导出使用 x264 veryfast，约 0.3–0.5× 实时（3 小时约 6–10 小时）');
    warnings.push('3 小时 4K 成片约 20–50GB，导出需 40–65GB 可用空间（临时文件随时长增长）');
    warnings.push('4K 导出内存约 2–4GB，建议系统内存 16GB；请预留临时磁盘空间');
    warnings.push('默认不添加 faststart（个人本地播放，不追求网络秒开）');
  } else {
    warnings.push('1080p 导出按约 8Mbps 视频 + 192kbps 音频估算，实际大小随画面复杂度波动');
    if (input.durationMs > LIMITS.longProjectHintMs) {
      warnings.push(
        '长项目导出耗时较长（3 小时 1080p 成片约 9–13GB，临时磁盘占用随时长增长），可随时取消；取消后不留残片',
      );
    }
  }

  return {
    allowed: reasons.length === 0,
    presetId,
    estimatedBytes,
    requiredBytes,
    freeBytes,
    reasons,
    warnings,
    canUse1080p,
  };
}

function formatGb(bytes: number): string {
  const gb = bytes / GB;
  return `${gb >= 10 ? Math.round(gb) : gb.toFixed(1)}GB`;
}

/** 4K 预计耗时区间（仅 4K 有文档口径；1080p 不做承诺） */
export function estimateExportTimeMs(
  durationMs: number,
  presetId: ExportPresetId,
): { minMs: number; maxMs: number } | null {
  if (presetId !== '4k30') return null;
  // 0.5× 实时 → 耗时 = 时长/0.5；0.3× 实时 → 时长/0.3
  return { minMs: Math.round(durationMs * 2), maxMs: Math.round(durationMs / 0.3) };
}

/** 时间线是否包含非 4K 源（选择 4K 导出时需要提示放大画面） */
export function hasUpscaleSource(project: ProjectFile): boolean {
  const usedAssets = new Set(project.videoClips.map((clip) => clip.assetId));
  return project.media.some(
    (asset) => usedAssets.has(asset.id) && (asset.height ?? 0) > 0 && (asset.height ?? 0) < 2160,
  );
}

/** 导出文件名安全化（去掉路径分隔符与控制字符） */
export function sanitizeFileName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim();
  return clean.length > 0 ? clean.slice(0, 80) : '轻剪导出';
}
