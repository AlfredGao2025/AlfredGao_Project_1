import { describe, expect, it } from 'vitest';
import {
  BUILTIN_MODELS,
  DEFAULT_ASR_TIER,
  MODEL_CATALOG,
  MODEL_DISK_RESERVE_BYTES,
  MODEL_TOTAL_HINT,
  assessModelDisk,
  asrSpecByTier,
  builtinModelSpecById,
  builtinModelsTotalBytes,
  formatModelBytes,
  modelSpecById,
  resolveModelState,
} from '../shared/models';

const MB = 1024 * 1024;

describe('本地模型目录（ASR-01/02）', () => {
  it('默认 small，提供 base/small/medium 三档；日→中包含 Qwen2.5 3B/7B', () => {
    expect(DEFAULT_ASR_TIER).toBe('small');
    const asr = MODEL_CATALOG.filter((item) => item.kind === 'asr');
    expect(asr.map((item) => item.tier)).toEqual(['base', 'small', 'medium']);
    expect(asr.some((item) => item.tier === ('large' as never))).toBe(false);
    const qwen = MODEL_CATALOG.filter((item) => /qwen/i.test(item.label));
    expect(qwen.map((item) => item.id).sort()).toEqual(['qwen-ja-zh-3b', 'qwen-ja-zh-7b']);
  });

  it('默认组合体积提示为 2.3–2.4GB 且注明 manifest 口径', () => {
    expect(MODEL_TOTAL_HINT).toContain('2.3–2.4GB');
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

  it('安装包内置模型：只含默认组合，哈希/体积与目录条目一致', () => {
    expect(BUILTIN_MODELS.map((item) => item.id).sort()).toEqual([
      'asr-small',
      'opus-mt-int8',
      'opus-mt-ja-zh-int8',
      'qwen-ja-zh-3b',
    ]);
    for (const builtin of BUILTIN_MODELS) {
      const spec = modelSpecById(builtin.id);
      expect(spec, builtin.id).toBeDefined();
      // 内置文件名必须与应用查找的文件名一致，否则首启播种的模型引擎读不到
      expect(builtin.fileName).toBe(spec!.fileName);
      expect(builtin.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(builtin.sizeBytes).toBeGreaterThan(10 * MB);
      expect(builtin.license).toBeTruthy();
      expect(builtin.upstream).toBeTruthy();
    }
    expect(builtinModelSpecById('asr-small')?.license).toBe('MIT');
    expect(builtinModelSpecById('opus-mt-int8')?.license).toBe('CC-BY-4.0');
    expect(builtinModelSpecById('asr-base')).toBeUndefined();
    expect(builtinModelsTotalBytes()).toBe(
      BUILTIN_MODELS.reduce((sum, item) => sum + item.sizeBytes, 0),
    );
  });

  it('内置播种后的状态文案与来源标记', () => {
    const spec = asrSpecByTier('small');
    const size = builtinModelSpecById('asr-small')!.sizeBytes;
    const status = resolveModelState(spec, {
      exists: true,
      sizeBytes: size,
      manifest: { sizeBytes: size, sha256: 'x', verified: true, source: 'builtin' },
    });
    expect(status.state).toBe('ready');
    expect(status.message).toContain('安装包内置');

    const downloaded = resolveModelState(spec, {
      exists: true,
      sizeBytes: size,
      manifest: { sizeBytes: size, verified: true, source: 'https://example.com/model.bin' },
    });
    expect(downloaded.message).toBe('已下载并校验通过');
  });
});
