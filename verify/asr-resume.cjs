#!/usr/bin/env node
/**
 * M5 验收：长音频 ASR 的分块 / 断点续跑 / 失败恢复（真实跨进程重启）
 *
 * 真实 whisper 模型不在仓库与本环境内，这里用 verify/stubs/whisper-stub.cjs 按
 * whisper-cli 契约驱动应用自身的流程；真实模型性能见 README「真实模型验收」。
 *
 * 三个阶段分别是一个新的 Electron 进程（模拟应用重启）：
 *   QJ_ASR_PHASE=run1 识别 25 分钟素材，在第 2 块识别中途取消，检查点保留
 *   QJ_ASR_PHASE=run2 重启后从第 2 块继续，但让该块失败，验证失败恢复
 *   QJ_ASR_PHASE=run3 再次重启并完成，验证第 1 块未重跑、结果去重入轨
 */
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { REPO, ACC_DIR, MEDIA_DIR, DIST, Recorder, ensureDirs, waitFor, sleep } = require('./lib.cjs');

ensureDirs();
const PHASE = process.env.QJ_ASR_PHASE || 'run1';
const USER_DATA = path.join(ACC_DIR, 'userdata-asr');
app.setPath('userData', USER_DATA);

const STUB = path.join(REPO, 'verify', 'stubs', 'whisper-stub.cjs');
const STUB_LOG = path.join(ACC_DIR, 'stubs', 'asr-invocations.log');
const JOB_DIR = path.join(USER_DATA, 'cache', 'asr', 'prj-AC18-asr');
const CHECKPOINT = path.join(JOB_DIR, 'asr-job.json');

process.env.QINGJIAN_WHISPER = STUB;
process.env.QJ_STUB_LOG = STUB_LOG;

const MAIN = path.join(DIST, 'electron', 'main');
const { probeMedia } = require(path.join(MAIN, 'media.js'));
const { startAsr, cancelAsr, subscribeAsrEvents, getAsrResult, getAsrStatus } = require(path.join(MAIN, 'asr.js'));
const taskCenter = require(path.join(MAIN, 'task-center.js'));

const rec = new Recorder(`asr-${PHASE}`);

/** 伪造 small 模型占位（体积 ≥ 估算 20% 即视为就绪），只用于驱动应用流程 */
function ensureFakeModel() {
  const modelsDir = path.join(USER_DATA, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  const file = path.join(modelsDir, 'ggml-small-q5_1.bin');
  if (!fs.existsSync(file)) {
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, 60 * 1024 * 1024);
    fs.closeSync(fd);
  }
}

async function buildProject() {
  const full = path.join(MEDIA_DIR, 'src-25min-audio.mp4');
  const probe = await probeMedia(full);
  const stat = fs.statSync(full);
  const video = {
    id: 'asset-long-video',
    path: full,
    fileName: path.basename(full),
    kind: 'video',
    durationMs: probe.durationMs,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    codec: probe.codec,
    bitDepth: probe.bitDepth,
    hdr: probe.hdr,
    bitrateBps: probe.bitrateBps,
    hasAudio: probe.hasAudio,
  };
  // A1 背景音乐（同一文件当音频素材），用于验证只识别 V1 原声
  const audio = { ...video, id: 'asset-bgm', kind: 'audio' };
  return {
    schemaVersion: 1,
    id: 'prj-AC18-asr',
    name: 'AC18-长音频识别',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    canvas: { width: 1920, height: 1080, fps: 30 },
    export: { width: 1920, height: 1080, fps: 30 },
    media: [video, audio],
    videoClips: [
      { id: 'clip-long', assetId: video.id, sourceInMs: 0, sourceOutMs: probe.durationMs, volume: 1, fadeInMs: 0, fadeOutMs: 0 },
    ],
    audioClips: [
      { id: 'clip-bgm', assetId: audio.id, startMs: 0, sourceInMs: 0, sourceOutMs: 60_000, volume: 0.5, fadeInMs: 0, fadeOutMs: 0 },
    ],
    subtitles: [{ id: 'sub-existing', startMs: 0, endMs: 3000, text: '已有字幕（取消不应破坏）', lang: 'zh' }],
    subtitleStyle: {
      fontSize: 48,
      color: '#FFFFFF',
      outlineColor: '#000000',
      outlineWidth: 3,
      position: 'bottom',
      backgroundBar: true,
    },
  };
}

function readCheckpoint() {
  try {
    return JSON.parse(fs.readFileSync(CHECKPOINT, 'utf8'));
  } catch {
    return null;
  }
}

function wavFiles() {
  try {
    return fs.readdirSync(JOB_DIR).filter((item) => item.endsWith('.wav'));
  } catch {
    return [];
  }
}

function logLines() {
  try {
    return fs.readFileSync(STUB_LOG, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function waitEvent(jobId, timeoutMs, label) {
  const events = [];
  const off = subscribeAsrEvents((event) => events.push(event));
  return {
    off,
    done: waitFor(() => events.find((event) => event.jobId === jobId && event.done), timeoutMs, label).then(
      (event) => ({ event, events }),
    ),
  };
}

async function main() {
  ensureFakeModel();
  taskCenter.initializeTaskCenter();
  const project = await buildProject();

  if (PHASE === 'run1') {
    fs.rmSync(JOB_DIR, { recursive: true, force: true });
    fs.rmSync(STUB_LOG, { force: true });
    process.env.QJ_STUB_SLOW_CHUNK = '1';
    process.env.QJ_STUB_SLOW_MS = '60000';

    const started = await startAsr({ project, tier: 'small', language: 'auto', allowDemo: false });
    const waiting = waitEvent(started.jobId, 5 * 60 * 1000, '取消事件');
    await waitFor(() => logLines().some((line) => line.startsWith('chunk=1')), 5 * 60 * 1000, '第 2 块开始识别', 200);
    cancelAsr(started.jobId);
    const canceledAt = Date.now();
    const { event } = await waiting.done;
    waiting.off();
    const cancelWallMs = Date.now() - canceledAt;
    const checkpoint = readCheckpoint();
    const task = taskCenter.listTasks().find((item) => item.id === started.jobId);
    const stubLines = logLines();

    rec.check({
      id: 'asr-chunk-plan-runtime',
      ac: 'AC-18',
      name: '25 分钟片段运行时切 3 块，只处理 V1 原声（A1 不参与）',
      pass:
        started.chunkCount === 3 &&
        started.engine === 'whisper' &&
        checkpoint?.chunks.length === 3 &&
        checkpoint.chunks.every((chunk) => chunk.assetId === 'asset-long-video'),
      detail: `chunkCount=${started.chunkCount} engine=${started.engine}；块素材=${checkpoint?.chunks.map((c) => c.assetId).join(',')}`,
    });

    rec.check({
      id: 'asr-cancel-checkpoint',
      ac: 'AC-08 / AC-18',
      name: '识别中途取消：检查点保留、当前块 WAV 清理、不改动已有字幕',
      pass:
        event.canceled === true &&
        checkpoint?.status === 'canceled' &&
        checkpoint.chunks[0].status === 'done' &&
        checkpoint.chunks[1].status !== 'done' &&
        wavFiles().length === 0 &&
        project.subtitles.length === 1 &&
        task?.state === 'canceled' &&
        /检查点/.test(task?.message ?? ''),
      detail: `取消事件 canceled=${event.canceled}；检查点 status=${checkpoint?.status} 块状态=${checkpoint?.chunks.map((c) => c.status).join('/')}；WAV 残留=${wavFiles().length}；任务中心=${task?.state}/${task?.message}；取消到清理完成 ${(cancelWallMs / 1000).toFixed(1)}s`,
    });

    rec.check({
      id: 'asr-task-center-progress',
      ac: 'AC-18',
      name: '任务中心显示分块、进度与 out_time',
      pass:
        task?.kind === 'asr' &&
        /第 \d\/3 块/.test(task?.detail ?? '') &&
        typeof task?.progress === 'number' &&
        typeof task?.outTimeMs === 'number',
      detail: `detail=${task?.detail} progress=${task?.progress}% out_time=${task?.outTimeMs}ms`,
    });

    rec.check({
      id: 'asr-checkpoint-no-abs-path',
      ac: 'AC-18',
      name: '检查点分块只记录 assetId（不含素材绝对路径，签名除外）',
      pass: Boolean(checkpoint) && !JSON.stringify(checkpoint.chunks).includes(MEDIA_DIR),
      detail: `检查点大小=${fs.statSync(CHECKPOINT).size}B，chunks 含素材路径=${JSON.stringify(checkpoint.chunks).includes(MEDIA_DIR)}（signature 存路径用于检测源变化）`,
    });

    rec.save({ stubInvocations: stubLines, checkpoint });
    app.exit(rec.summary().failed > 0 ? 1 : 0);
    return;
  }

  if (PHASE === 'run2') {
    const before = await getAsrStatus(project.id);
    const checkpointBefore = readCheckpoint();
    process.env.QJ_STUB_FAIL_CHUNK = '1';
    const started = await startAsr({ project, tier: 'small', language: 'auto', allowDemo: false });
    const waiting = waitEvent(started.jobId, 5 * 60 * 1000, '失败事件');
    const { event } = await waiting.done;
    waiting.off();
    const checkpoint = readCheckpoint();
    const task = taskCenter.listTasks().find((item) => item.id === started.jobId);

    rec.check({
      id: 'asr-resume-after-restart',
      ac: 'AC-18',
      name: '应用重启后续跑：已完成块不重跑，从第 2 块继续',
      pass:
        before.checkpoint?.completedChunks === 1 &&
        checkpointBefore?.chunks[0].status === 'done' &&
        started.resumed === true,
      detail: `重启后已完成块=${before.checkpoint?.completedChunks}，startAsr resumed=${started.resumed}`,
    });

    rec.check({
      id: 'asr-failure-recovery',
      ac: 'AC-10 / AC-18',
      name: '识别引擎失败：检查点标记失败并保留已完成块，可再次续跑',
      pass:
        Boolean(event.error) &&
        /退出码 1/.test(event.error ?? '') &&
        checkpoint?.status === 'failed' &&
        checkpoint.chunks[0].status === 'done' &&
        checkpoint.chunks[1].status !== 'done' &&
        checkpoint.chunks[2].status !== 'done' &&
        wavFiles().length === 0 &&
        task?.state === 'failed',
      detail: `error=${event.error}；检查点 status=${checkpoint?.status} 块状态=${checkpoint?.chunks.map((c) => c.status).join('/')}；WAV 残留=${wavFiles().length}`,
    });

    rec.save({ checkpoint });
    app.exit(rec.summary().failed > 0 ? 1 : 0);
    return;
  }

  // run3：再次重启并完成
  const startedAt = Date.now();
  const started = await startAsr({ project, tier: 'small', language: 'auto', allowDemo: false });
  const waiting = waitEvent(started.jobId, 10 * 60 * 1000, '完成事件');
  const { event } = await waiting.done;
  waiting.off();
  const wallMs = Date.now() - startedAt;
  const checkpoint = readCheckpoint();
  const result = await getAsrResult(project.id);
  const stubLines = logLines();
  const chunk0Runs = stubLines.filter((line) => line.startsWith('chunk=0')).length;
  const task = taskCenter.listTasks().find((item) => item.id === started.jobId);
  const segments = result?.segments ?? [];
  const sorted = segments.every((item, index) => index === 0 || item.startMs >= segments[index - 1].endMs);

  rec.check({
    id: 'asr-resume-complete',
    ac: 'AC-08 / AC-18',
    name: '再次重启后完成识别：3 块全部完成、第 1 块只调用 1 次、结果按时间线去重',
    pass:
      started.resumed === true &&
      checkpoint?.status === 'done' &&
      checkpoint.chunks.every((chunk) => chunk.status === 'done') &&
      chunk0Runs === 1 &&
      segments.length === 6 &&
      sorted &&
      wavFiles().length === 0 &&
      task?.state === 'done',
      detail: `resumed=${started.resumed} 检查点=${checkpoint?.status} 块状态=${checkpoint?.chunks.map((c) => c.status).join('/')}；第 1 块调用次数=${chunk0Runs}；合并后 ${segments.length} 段（有序不重叠=${sorted}）；总耗时 ${(wallMs / 1000).toFixed(1)}s（stub 引擎，仅验证流程）`,
  });

  rec.check({
    id: 'asr-result-mapping',
    ac: 'AC-08',
    name: '识别结果映射回时间线（块起点累加）且只覆盖视频轨',
    pass:
      segments[0]?.startMs === 5_000 &&
      segments[2]?.startMs === 600_000 &&
      segments[4]?.startMs === 1_195_000 &&
      segments.every((item) => item.text.startsWith('第 ')),
    detail: segments.map((item) => `${item.startMs}-${item.endMs}`).join(' / '),
  });

  rec.save({ wallMs, stubInvocations: stubLines, checkpoint });
  app.exit(rec.summary().failed > 0 ? 1 : 0);
}

app.whenReady().then(main).catch((error) => {
  console.error('ASR 验收异常', error);
  app.exit(1);
});
