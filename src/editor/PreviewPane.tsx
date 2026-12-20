import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../components/Toast';
import { getQingJianApi } from '../lib/api';
import { projectDurationMs } from '@shared/project';
import { findAudioClipAt, findVideoClipAt, videoClipSpans } from '@shared/timeline';
import { frameToMs, msToTimecode } from '@shared/time';
import type { AudioClip, ProjectFile, VideoClip } from '@shared/types';

interface PreviewPaneProps {
  project: ProjectFile;
  playheadMs: number;
  thumbnails: Record<string, string>;
  missingAssetIds: string[];
  onSeek: (ms: number) => void;
  onRelocate: (assetId: string) => void;
}

type PlayableClip = VideoClip | AudioClip;
interface SpanLike {
  clip: PlayableClip;
  startMs: number;
  endMs: number;
}

/** 片段内淡化增益（0–1）：淡入按已播放时间、淡出按剩余时间线性插值 */
function fadeGain(clip: PlayableClip, localMs: number): number {
  const duration = clip.sourceOutMs - clip.sourceInMs;
  if (duration <= 0) return 1;
  let gain = 1;
  if (clip.fadeInMs > 0 && localMs < clip.fadeInMs) gain *= Math.max(0, localMs / clip.fadeInMs);
  const remain = duration - localMs;
  if (clip.fadeOutMs > 0 && remain < clip.fadeOutMs) gain *= Math.max(0, remain / clip.fadeOutMs);
  return Math.min(1, Math.max(0, gain));
}

/**
 * 预览区（PRV-01）
 *
 * - 固定 1080p 画布（不提供原始分辨率切换），视频通过 app-media:// 读取。
 * - 播放/暂停、逐帧、拖动定位；seek 去抖 140ms + “定位中”提示。
 * - 4K 源按 1080p 降采样展示；H.265 4K 源的预览副本在 M1 后续接入（当前直接读原片）。
 * - A1 与 V1 原声最多 2 路同时播放，音量与淡入淡出按片段参数应用。
 */
export default function PreviewPane({
  project,
  playheadMs,
  thumbnails,
  missingAssetIds,
  onSeek,
  onRelocate,
}: PreviewPaneProps) {
  const { showToast } = useToast();
  const api = getQingJianApi();
  const [playing, setPlaying] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playheadRef = useRef(playheadMs);

  useEffect(() => {
    playheadRef.current = playheadMs;
  }, [playheadMs]);

  const durationMs = projectDurationMs(project);
  const videoSpans = useMemo(() => videoClipSpans(project), [project]);
  const videoSpan = useMemo(() => findVideoClipAt(project, playheadMs), [project, playheadMs]);
  const audioSpan = useMemo(() => findAudioClipAt(project, playheadMs), [project, playheadMs]);

  const videoAsset = videoSpan ? project.media.find((asset) => asset.id === videoSpan.clip.assetId) : undefined;
  const audioAsset = audioSpan ? project.media.find((asset) => asset.id === audioSpan.clip.assetId) : undefined;

  const videoMissing = videoAsset ? missingAssetIds.includes(videoAsset.id) : false;
  const videoUrl = videoAsset && api ? api.toAppMediaUrl(videoAsset.path) : undefined;
  const audioUrl = audioAsset && api ? api.toAppMediaUrl(audioAsset.path) : undefined;

  const videoGain = videoSpan
    ? Math.min(1, Math.max(0, videoSpan.clip.volume * fadeGain(videoSpan.clip, playheadMs - videoSpan.startMs)))
    : 0;
  const audioGain = audioSpan
    ? Math.min(1, Math.max(0, audioSpan.clip.volume * fadeGain(audioSpan.clip, playheadMs - audioSpan.startMs)))
    : 0;

  const seekVideo = (span: SpanLike, ms: number) => {
    const video = videoRef.current;
    if (!video) return;
    const target = Math.max(0, (span.clip.sourceInMs + (ms - span.startMs)) / 1000);
    if (Math.abs(video.currentTime - target) < 0.05) {
      setSeeking(false);
      return;
    }
    setSeeking(true);
    video.currentTime = target;
  };

  // 非播放状态下定位视频（去抖 + 定位中）
  useEffect(() => {
    if (playing || !videoSpan) {
      setSeeking(false);
      return;
    }
    const timer = window.setTimeout(() => seekVideo(videoSpan, playheadMs), 140);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playheadMs, videoSpan?.clip.id, playing, videoUrl]);

  // 播放/暂停：切换片段时重新定位并继续播放
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playing && videoSpan && videoUrl && !videoMissing) {
      const target = Math.max(
        0,
        (videoSpan.clip.sourceInMs + (playheadRef.current - videoSpan.startMs)) / 1000,
      );
      if (Math.abs(video.currentTime - target) > 0.15) video.currentTime = target;
      void video.play().catch(() => {
        setPlaying(false);
        showToast('浏览器阻止了自动播放，请点击播放按钮');
      });
    } else {
      video.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, videoSpan?.clip.id, videoUrl, videoMissing]);

  // A1 音频：跟随播放状态，按播放头定位
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing && audioSpan && audioUrl) {
      const target = Math.max(0, (audioSpan.clip.sourceInMs + (playheadRef.current - audioSpan.startMs)) / 1000);
      if (Math.abs(audio.currentTime - target) > 0.2) audio.currentTime = target;
      void audio.play().catch(() => undefined);
    } else {
      audio.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, audioSpan?.clip.id, audioUrl]);

  // 定位 A1（非播放状态）
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || playing || !audioSpan) return;
    const target = Math.max(0, (audioSpan.clip.sourceInMs + (playheadMs - audioSpan.startMs)) / 1000);
    const timer = window.setTimeout(() => {
      if (Math.abs(audio.currentTime - target) > 0.05) audio.currentTime = target;
    }, 140);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playheadMs, audioSpan?.clip.id, playing, audioUrl]);

  // 音量与淡化（预览中 >100% 只能按 100% 播放）
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = videoGain;
    if (audioRef.current) audioRef.current.volume = audioGain;
  }, [videoGain, audioGain]);

  // 播放尾帧：自动切到下一片段或停在末尾回到开头
  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !playing || !videoSpan) return;
    const next = videoSpan.startMs + (video.currentTime * 1000 - videoSpan.clip.sourceInMs);
    if (next >= videoSpan.endMs - 8) {
      const nextSpan = videoSpans[videoSpan.index + 1];
      if (nextSpan) {
        onSeek(nextSpan.startMs);
      } else {
        setPlaying(false);
        onSeek(0);
      }
      return;
    }
    if (next > playheadRef.current + 60) onSeek(Math.min(next, durationMs));
  };

  const togglePlay = () => {
    if (videoSpans.length === 0) {
      showToast('时间线没有视频，请先把视频添加到 V1 轨');
      return;
    }
    if (playing) {
      setPlaying(false);
      return;
    }
    if (durationMs > 0 && playheadMs >= durationMs - 10) onSeek(0);
    setPlaying(true);
  };

  const stepFrame = (frames: number) => {
    setPlaying(false);
    const next = playheadMs + frames * frameToMs(1);
    onSeek(Math.max(0, Math.min(next, Math.max(0, durationMs))));
  };

  const resetToStart = () => {
    setPlaying(false);
    onSeek(0);
    setSeeking(false);
  };

  const is4k = (videoAsset?.width ?? 0) >= 3840 || (videoAsset?.height ?? 0) >= 2160;
  const previewLabel = is4k
    ? videoAsset?.needsPreviewCopy
      ? '4K H.265 源 · 播放 1080p 画布（预览副本在 M1 后续接入，当前读原片）'
      : '4K H.264 源 · 固定 1080p 画布降采样预览'
    : null;

  return (
    <section className="preview-pane">
      <div className="preview-stage">
        <div className="preview-canvas">
          {videoUrl && !videoMissing ? (
            <video
              ref={videoRef}
              key={videoUrl}
              src={videoUrl}
              poster={videoAsset ? thumbnails[videoAsset.id] : undefined}
              className="preview-video"
              playsInline
              preload="auto"
              onSeeked={() => setSeeking(false)}
              onTimeUpdate={handleTimeUpdate}
              onError={() => setMediaError('当前片段无法解码，请检查编码或尝试转码为 H.264 8bit')}
              onLoadedData={() => setMediaError(null)}
            />
          ) : (
            <div className="preview-empty">
              {videoMissing ? (
                <>
                  <p>素材缺失，无法预览</p>
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => videoAsset && onRelocate(videoAsset.id)}
                  >
                    重新定位
                  </button>
                </>
              ) : videoSpans.length === 0 ? (
                <>
                  <span className="preview-badge">固定 1080p 画布 · 16:9</span>
                  <p>先把视频拖入 V1 轨</p>
                  <small>导入素材后点击“＋ 入轨”，V1 会自动紧凑追加。</small>
                </>
              ) : (
                <>
                  <span className="preview-badge">固定 1080p 画布 · 16:9</span>
                  <p>播放头不在视频片段上</p>
                  <small>点击时间线或拖动播放头定位到片段。</small>
                </>
              )}
            </div>
          )}

          {previewLabel ? <span className="preview-label">{previewLabel}</span> : null}
          {seeking ? <span className="preview-seek">定位中…</span> : null}
          {mediaError ? <span className="preview-error">{mediaError}</span> : null}
        </div>
      </div>

      <div className="transport-bar">
        <div className="transport-controls">
          <button type="button" className="icon-button" onClick={() => stepFrame(-1)} title="逐帧后退">
            上一帧
          </button>
          <button type="button" className="icon-button icon-button-primary" onClick={togglePlay}>
            {playing ? '暂停' : '播放'}
          </button>
          <button type="button" className="icon-button" onClick={() => stepFrame(1)} title="逐帧前进">
            下一帧
          </button>
          <button type="button" className="icon-button" onClick={resetToStart} title="回到开头">
            回到开头
          </button>
        </div>

        <input
          className="seek-slider"
          type="range"
          min={0}
          max={Math.max(0, durationMs)}
          step={frameToMs(1)}
          value={Math.min(playheadMs, Math.max(0, durationMs))}
          onChange={(event) => {
            setPlaying(false);
            onSeek(Number(event.target.value));
          }}
          aria-label="播放进度"
        />

        <div className="transport-meta">
          <span className="timecode">{msToTimecode(playheadMs)}</span>
          <span className="muted small">/ {msToTimecode(durationMs)}</span>
        </div>
      </div>

      <div className="preview-status">
        {audioSpan && audioAsset ? (
          <span>
            A1 播放中：{audioAsset.fileName} · 音量 {Math.round(audioSpan.clip.volume * 100)}%
            {audioSpan.clip.fadeInMs > 0 ? ` · 淡入 ${(audioSpan.clip.fadeInMs / 1000).toFixed(1)}s` : ''}
            {audioSpan.clip.fadeOutMs > 0 ? ` · 淡出 ${(audioSpan.clip.fadeOutMs / 1000).toFixed(1)}s` : ''}
          </span>
        ) : (
          <span className="muted">A1 空闲（起点前静音，不循环）</span>
        )}
        {videoSpan ? (
          <span className="muted small">
            当前片段：{msToTimecode(videoSpan.startMs)} – {msToTimecode(videoSpan.endMs)}
          </span>
        ) : null}
      </div>

      {audioUrl ? <audio key={audioUrl} ref={audioRef} src={audioUrl} preload="auto" /> : null}
    </section>
  );
}
