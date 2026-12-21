#!/usr/bin/env bash
# M5 验收用测试媒体生成脚本（不提交媒体文件本身）
#
# 用法：bash verify/media.sh [输出目录]
# 默认输出到 /tmp/qj-acc/media；所有素材都由 ffmpeg 合成，不含第三方版权内容。
# 生成后由 verify/probe-cases.mjs 用真实 ffprobe 探测并跑兼容性判定。
set -euo pipefail

OUT_DIR="${1:-/tmp/qj-acc/media}"
mkdir -p "$OUT_DIR"
FFMPEG="${QINGJIAN_FFMPEG:-ffmpeg}"
COMMON=(-hide_banner -v error -y -nostdin)

echo "[1/7] 1080p30 H.264 8bit 30s（基础剪辑/1080p 导出）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=30" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=30" \
  -c:v libx264 -preset veryfast -crf 26 -pix_fmt yuv420p -profile:v high \
  -c:a aac -b:a 192k -shortest "$OUT_DIR/src-1080p30-h264-8bit.mp4"

echo "[2/7] 4K30 H.264 8bit 60s（4K 时间线 + 固定 1080p 画布降采样 + 4K 导出实测）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=3840x2160:rate=30:duration=60" \
  -f lavfi -i "sine=frequency=330:sample_rate=48000:duration=60" \
  -c:v libx264 -preset ultrafast -crf 30 -pix_fmt yuv420p -profile:v high \
  -c:a aac -b:a 128k -shortest "$OUT_DIR/src-4k30-h264-8bit.mp4"

echo "[3/7] 4K30 H.265 8bit SDR 30s（H.265 4K 预览副本生成/删除/重建）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=3840x2160:rate=30:duration=30" \
  -f lavfi -i "sine=frequency=550:sample_rate=48000:duration=30" \
  -c:v libx265 -preset ultrafast -crf 32 -pix_fmt yuv420p -tag:v hvc1 \
  -c:a aac -b:a 128k -shortest "$OUT_DIR/src-4k30-hevc-8bit-sdr.mp4"

echo "[4/7] 4K30 H.265 10bit HDR 5s（应被拒绝：10bit/HDR）"
# libx265 需要 x265-params 才会写入 HDR 静态元数据（仅有 -color_* 时 ffprobe 读不到 transfer/primaries）
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=3840x2160:rate=30:duration=5" \
  -c:v libx265 -preset ultrafast -crf 34 -pix_fmt yuv420p10le \
  -x265-params "colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400" \
  -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc \
  -tag:v hvc1 "$OUT_DIR/src-4k30-hevc-10bit-hdr.mp4"

echo "[5/7] 1080p30 H.264 10bit 5s（应被拒绝：H.264 10bit）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=5" \
  -c:v libx264 -preset ultrafast -crf 30 -pix_fmt yuv420p10le \
  -profile:v high10 "$OUT_DIR/src-1080p30-h264-10bit.mp4"

echo "[6/7] 1080p60 H.264 8bit 10s（应按 30fps 时间线处理并提示）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=1920x1080:rate=60:duration=10" \
  -f lavfi -i "sine=frequency=660:sample_rate=48000:duration=10" \
  -c:v libx264 -preset veryfast -crf 26 -pix_fmt yuv420p \
  -c:a aac -b:a 128k -shortest "$OUT_DIR/src-1080p60-h264-8bit.mp4"

echo "[7/8] 4K30 H.264 8bit 30s 高复杂度（噪声，接近真实素材的编码压力）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "testsrc2=size=3840x2160:rate=30:duration=30" \
  -vf "noise=alls=25:allf=t+u" \
  -c:v libx264 -preset ultrafast -crf 24 -pix_fmt yuv420p "$OUT_DIR/src-4k30-h264-noise-30s.mp4"

echo "[8/8] 25 分钟长音频素材（ASR 切块/断点续跑，画面仅占位）"
"$FFMPEG" "${COMMON[@]}" \
  -f lavfi -i "color=c=black:size=640x360:rate=5:duration=1500" \
  -f lavfi -i "sine=frequency=220:sample_rate=16000:duration=1500" \
  -c:v libx264 -preset ultrafast -crf 40 -pix_fmt yuv420p \
  -c:a aac -b:a 64k -shortest "$OUT_DIR/src-25min-audio.mp4"

ls -lh "$OUT_DIR"
