import { describe, expect, it } from 'vitest';
import {
  estimateMaxSecondsFor10GB,
  evaluateCompatibility,
  exceedsFileLimit,
  formatBytes,
  guessKindByExtension,
  is4kResolution,
  isSupportedExtension,
} from '../shared/media';

describe('编码/位深/HDR 兼容性（MED-07）', () => {
  it('4K H.264 8bit 允许导入并提示降采样预览', () => {
    const result = evaluateCompatibility({
      kind: 'video',
      durationMs: 60_000,
      width: 3840,
      height: 2160,
      fps: 30,
      codec: 'h264',
      bitDepth: 8,
    });
    expect(result.ok).toBe(true);
    expect(result.is4k).toBe(true);
    expect(result.needsPreviewCopy).toBe(false);
    expect(result.note).toContain('1080p');
  });

  it('H.265 4K 8bit 允许导入但需要 1080p H.264 预览副本', () => {
    const result = evaluateCompatibility({
      kind: 'video',
      durationMs: 60_000,
      width: 3840,
      height: 2160,
      fps: 30,
      codec: 'hevc',
      bitDepth: 8,
    });
    expect(result.ok).toBe(true);
    expect(result.needsPreviewCopy).toBe(true);
    expect(result.note).toContain('预览副本');
  });

  it('10bit（H.265 或 H.264）被拒绝并提示转 SDR 8bit', () => {
    for (const codec of ['hevc', 'h264']) {
      const result = evaluateCompatibility({
        kind: 'video',
        durationMs: 60_000,
        width: 3840,
        height: 2160,
        codec,
        bitDepth: 10,
      });
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('10bit');
      expect(result.reason).toContain('SDR 8bit');
    }
  });

  it('HDR 源被拒绝', () => {
    const result = evaluateCompatibility({
      kind: 'video',
      durationMs: 60_000,
      width: 1920,
      height: 1080,
      codec: 'h264',
      bitDepth: 8,
      hdr: true,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('HDR');
  });

  it('非 H.264/H.265 编码被拒绝', () => {
    const result = evaluateCompatibility({
      kind: 'video',
      durationMs: 60_000,
      width: 1920,
      height: 1080,
      codec: 'prores',
      bitDepth: 8,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('H.264');
  });

  it('60fps 源提示按 30fps 时间线处理', () => {
    const result = evaluateCompatibility({
      kind: 'video',
      durationMs: 60_000,
      width: 1920,
      height: 1080,
      fps: 60,
      codec: 'h264',
      bitDepth: 8,
    });
    expect(result.ok).toBe(true);
    expect(result.note).toContain('30fps');
  });

  it('音频素材直接通过', () => {
    const result = evaluateCompatibility({ kind: 'audio', durationMs: 30_000, codec: 'mp3' });
    expect(result).toMatchObject({ ok: true, is4k: false, needsPreviewCopy: false });
  });
});

describe('上限与估算提示', () => {
  it('10GB 文件上限：等于上限允许，超出 1 字节阻止', () => {
    const max = 10 * 1024 * 1024 * 1024;
    expect(exceedsFileLimit(max)).toBe(false);
    expect(exceedsFileLimit(max + 1)).toBe(true);
  });

  it('按码率估算 10GB 时长（100Mbps ≈ 13 分钟）', () => {
    expect(Math.round((estimateMaxSecondsFor10GB(100_000_000) ?? 0) / 60)).toBe(13);
    expect(estimateMaxSecondsFor10GB(undefined)).toBeNull();
  });

  it('4K 判定与文件体积格式化', () => {
    expect(is4kResolution(3840, 2160)).toBe(true);
    expect(is4kResolution(1920, 1080)).toBe(false);
    expect(formatBytes(10 * 1024 * 1024 * 1024)).toBe('10.0 GB');
  });

  it('扩展名判定音频与支持范围', () => {
    expect(guessKindByExtension('a.MP3')).toBe('audio');
    expect(guessKindByExtension('b.mov')).toBe('video');
    expect(isSupportedExtension('c.MP4')).toBe(true);
    expect(isSupportedExtension('d.txt')).toBe(false);
  });
});
