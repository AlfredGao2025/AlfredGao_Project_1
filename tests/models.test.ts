import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ASR_TIER,
  MODEL_CATALOG,
  MODEL_DISK_RESERVE_BYTES,
  MODEL_TOTAL_HINT,
  assessModelDisk,
  asrSpecByTier,
  formatModelBytes,
  resolveModelState,
} from '../shared/models';

const MB = 1024 * 1024;

describe('本地模型目录（ASR-01/02）', () => {
  it('默认 small，提供 base/small/medium 三档，不包含 large 与 Qwen', () => {
    expect(DEFAULT_ASR_TIER).toBe('small');
    const asr = MODEL_CATALOG.filter((item) => item.kind === 'asr');
    expect(asr.map((item) => item.tier)).toEqual(['base', 'small', 'medium']);
    expect(asr.some((item) => item.tier === ('large' as never))).toBe(false);
    expect(MODEL_CATALOG.some((item) => /qwen/i.test(item.label))).toBe(false);
  });

  it('默认组合体积提示为 350–500MB 且注明 manifest 口径', () => {
    expect(MODEL_TOTAL_HINT).toContain('350–500MB');
    expect(MODEL_TOTAL_HINT).toContain('manifest');
    expect(asrSpecByTier('small').required).toBe(true);
  });

  it('状态判定：缺失 / 可续传 / 就绪 / 损坏 / manifest 不一致', () => {
    const spec = asrSpecByTier('small');
    expect(resolveModelState(spec, { exists: false }).state).toBe('missing');
    expect(resolveModelState(spec, { exists: false, partialBytes: 5 * MB }).state).toBe('partial');
    expect(
      resolveModelState(spec, { exists: true, sizeBytes: spec.approxBytes }).state,
    ).toBe('ready');
    expect(resolveModelState(spec, { exists: true, sizeBytes: 1024 }).state).toBe('corrupt');
    expect(
      resolveModelState(spec, {
        exists: true,
        sizeBytes: 12 * MB,
        manifest: { sizeBytes: 20 * MB, verified: true },
      }).state,
    ).toBe('corrupt');
    expect(
      resolveModelState(spec, {
        exists: true,
        sizeBytes: 20 * MB,
        manifest: { sizeBytes: 20 * MB, verified: true },
      }).message,
    ).toContain('校验通过');
  });

  it('磁盘检查：就绪模型不计入体积，并建议预留 ≥1GB', () => {
    const specs = [asrSpecByTier('small'), MODEL_CATALOG.find((item) => item.id === 'opus-mt-int8')!];
    const none = assessModelDisk(0, specs);
    expect(none.ok).toBe(false);
    expect(none.suggestedBytes).toBeGreaterThan(MODEL_DISK_RESERVE_BYTES);

    const enough = assessModelDisk(2 * 1024 * MB, specs);
    expect(enough.ok).toBe(true);

    const readyAll = assessModelDisk(0, specs, specs.map((spec) => spec.id));
    expect(readyAll.requiredBytes).toBe(0);
    expect(readyAll.ok).toBe(false);
  });

  it('体积格式化', () => {
    expect(formatModelBytes(260 * MB)).toBe('260MB');
    expect(formatModelBytes(1536 * MB)).toBe('1.5GB');
  });
});
