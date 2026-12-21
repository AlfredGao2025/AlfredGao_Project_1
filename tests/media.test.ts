import { describe, expect, it } from 'vitest';
import {
  estimateMaxSecondsFor10GB,
  evaluateCompatibility,
  exceedsFileLimit,
  formatBytes,
  is4kResolution,
  parseFfprobeJson,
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

describe('ffprobe 输出解析（真实探测统一口径）', () => {
  const videoStream = (overrides: Record<string, unknown> = {}) => ({
    codec_type: 'video',
    codec_name: 'h264',
    width: 3840,
    height: 2160,
    avg_frame_rate: '30/1',
    pix_fmt: 'yuv420p',
    ...overrides,
  });

  it('解析 4K H.264 8bit 视频（时长/帧率/码率/音轨）', () => {
    const probe = parseFfprobeJson(
      JSON.stringify({
        streams: [videoStream(), { codec_type: 'audio', codec_name: 'aac' }],
        format: { duration: '12.500000', bit_rate: '7500000' },
      }),
    );
    expect(probe).toMatchObject({
      kind: 'video',
      durationMs: 12_500,
      width: 3840,
      height: 2160,
      fps: 30,
      codec: 'h264',
      bitDepth: 8,
      hdr: false,
      bitrateBps: 7_500_000,
      hasAudio: true,
    });
  });

  it('解析非整数帧率 30000/1001', () => {
    const probe = parseFfprobeJson(
      JSON.stringify({
        streams: [videoStream({ width: 1920, height: 1080, avg_frame_rate: '30000/1001' })],
        format: { duration: '1.0' },
      }),
    );
    expect(probe.fps).toBeCloseTo(29.97, 2);
  });

  it('识别 H.265 10bit（pix_fmt 推断位深）并按规则拒绝', () => {
    const probe = parseFfprobeJson(
      JSON.stringify({
        streams: [videoStream({ codec_name: 'hevc', pix_fmt: 'yuv420p10le' })],
        format: { duration: '5.0' },
      }),
    );
    expect(probe.bitDepth).toBe(10);
    const compatibility = evaluateCompatibility(probe);
    expect(compatibility.ok).toBe(false);
    expect(compatibility.reason).toContain('10bit');
  });

  it('识别 HDR（PQ 传输特性 / BT.2020 色域）', () => {
    for (const color of [
      { color_transfer: 'smpte2084' },
      { color_primaries: 'bt2020' },
      { color_transfer: 'arib-std-b67' },
    ]) {
      const probe = parseFfprobeJson(
        JSON.stringify({ streams: [videoStream(color)], format: { duration: '5.0' } }),
      );
      expect(probe.hdr).toBe(true);
      expect(evaluateCompatibility(probe).ok).toBe(false);
    }
  });

  it('纯音频按音频素材处理，忽略封面图流', () => {
    const audioOnly = parseFfprobeJson(
      JSON.stringify({
        streams: [{ codec_type: 'audio', codec_name: 'mp3', duration: '8.0' }],
        format: { bit_rate: '192000' },
      }),
    );
    expect(audioOnly).toMatchObject({ kind: 'audio', durationMs: 8_000, codec: 'mp3' });

    const withCover = parseFfprobeJson(
      JSON.stringify({
        streams: [
          { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
          { codec_type: 'audio', codec_name: 'aac', duration: '3.0' },
        ],
        format: { duration: '3.0' },
      }),
    );
    expect(withCover.kind).toBe('audio');
    expect(withCover.codec).toBe('aac');
  });

  it('非法 JSON 给出可读错误', () => {
    expect(() => parseFfprobeJson('not-json')).toThrow('无法解析 ffprobe 输出');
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
});
