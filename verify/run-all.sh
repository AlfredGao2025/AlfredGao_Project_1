#!/usr/bin/env bash
# 一键运行 M5 全量验收（Linux 无 GUI 环境）
#
# 前置：npm run build（使用 dist-electron 产物）；bash verify/media.sh 生成测试媒体
# 结果：各套件 JSON 在 $QJ_ACC_DIR/results，汇总写入 verify/acceptance-results.json
set -uo pipefail
cd "$(dirname "$0")/.."

export QJ_ACC_DIR="${QJ_ACC_DIR:-/tmp/qj-acc}"
export ELECTRON_DISABLE_SECURITY_WARNINGS=1
RESULTS="$QJ_ACC_DIR/results"
mkdir -p "$RESULTS" "$QJ_ACC_DIR/media" "$QJ_ACC_DIR/out"
ELECTRON=(npx electron --no-sandbox --disable-gpu)

step() {
  local name="$1"
  shift
  echo "===== $name ====="
  "$@"
  echo "----- $name 退出码 $? -----"
}

if [ ! -f "$QJ_ACC_DIR/media/src-1080p30-h264-8bit.mp4" ]; then
  step "生成测试媒体" bash verify/media.sh "$QJ_ACC_DIR/media"
fi

step "纯函数 / ffprobe / 静态口径" node verify/pure-cases.cjs
step "主进程真实流程（导出/取消/预览副本/协议/项目）" "${ELECTRON[@]}" verify/main-flows.cjs

for phase in run1 run2 run3; do
  step "长音频 ASR · $phase" env QJ_ASR_PHASE="$phase" "${ELECTRON[@]}" verify/asr-resume.cjs
done

for phase in run1 run2 run3; do
  step "长字幕翻译 · $phase" env QJ_TR_PHASE="$phase" "${ELECTRON[@]}" verify/translate-resume.cjs
done

step "模型下载/取消/续传/校验" "${ELECTRON[@]}" verify/model-download.cjs
step "汇总" node verify/summarize.cjs
