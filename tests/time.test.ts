import { describe, expect, it } from 'vitest';
import {
  clampMs,
  formatDuration,
  frameToMs,
  MS_PER_FRAME,
  msToFrame,
  msToTimecode,
  snapMsToFrame,
} from '../shared/time';

describe('时间对齐（1/30s 帧）', () => {
  it('单帧长度约 33.333ms', () => {
    expect(MS_PER_FRAME).toBeCloseTo(1000 / 30, 6);
  });

  it('帧边界对齐：0ms 与整秒不变', () => {
    expect(snapMsToFrame(0)).toBe(0);
    expect(snapMsToFrame(1000)).toBe(1000);
    expect(snapMsToFrame(5000)).toBe(5000);
  });

  it('非帧边界向最近帧取整', () => {
    expect(snapMsToFrame(40)).toBe(33);
    expect(snapMsToFrame(50)).toBe(67);
    expect(snapMsToFrame(16)).toBe(0);
    expect(snapMsToFrame(17)).toBe(33);
  });

  it('对齐后误差不超过半帧', () => {
    for (let ms = 0; ms <= 2000; ms += 7) {
      expect(Math.abs(snapMsToFrame(ms) - ms)).toBeLessThanOrEqual(MS_PER_FRAME / 2 + 0.5);
    }
  });

  it('帧与毫秒互转', () => {
    expect(frameToMs(30)).toBe(1000);
    expect(msToFrame(1000)).toBe(30);
    expect(msToFrame(-10)).toBe(0);
  });
});

describe('时间码与时长格式', () => {
  it('HH:MM:SS:FF', () => {
    expect(msToTimecode(0)).toBe('00:00:00:00');
    expect(msToTimecode(33)).toBe('00:00:00:01');
    expect(msToTimecode(1000)).toBe('00:00:01:00');
    expect(msToTimecode(3_600_000)).toBe('01:00:00:00');
    expect(msToTimecode(3_723_500)).toBe('01:02:03:15');
  });

  it('可读时长：分钟以内补零，超过 1 小时带小时', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65_000)).toBe('01:05');
    expect(formatDuration(3_600_000 + 5_000)).toBe('1:00:05');
  });

  it('clampMs 处理非法输入', () => {
    expect(clampMs(50, 0, 100)).toBe(50);
    expect(clampMs(-5, 0, 100)).toBe(0);
    expect(clampMs(500, 0, 100)).toBe(100);
    expect(clampMs(Number.NaN, 0, 100)).toBe(0);
  });
});
