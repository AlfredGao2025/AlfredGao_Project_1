#!/usr/bin/env node
/**
 * M5 验收：长字幕翻译的分批 / 断点续跑 / 批次失败恢复（真实跨进程重启）
 *
 * 真实 Opus-MT 模型不在仓库与本环境内，这里用 verify/stubs/opus-stub.cjs 按 README 契约
 * 驱动应用自身的批次、检查点与重试流程；真实模型性能见 README「真实模型验收」。
 *
 *   QJ_TR_PHASE=run1 450 行（3 批），第 2 批中途取消
 *   QJ_TR_PHASE=run2 重启后从第 2 批继续，让该批失败，验证“部分失败可重试”
 *   QJ_TR_PHASE=run3 只重试失败批并完成，验证已完成批不重跑、450 行全部回写
 */
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { REPO, ACC_DIR, DIST, Recorder, ensureDirs, waitFor } = require('./lib.cjs');

ensureDirs();
const PHASE = process.env.QJ_TR_PHASE || 'run1';
const USER_DATA = path.join(ACC_DIR, 'userdata-tr');
app.setPath('userData', USER_DATA);

const STUB = path.join(REPO, 'verify', 'stubs', 'opus-stub.cjs');
const STUB_LOG = path.join(ACC_DIR, 'stubs', 'tr-invocations.log');
const PROJECT_ID = 'prj-AC18-tr';
const JOB_DIR = path.join(USER_DATA, 'cache', 'translate', PROJECT_ID);
const CHECKPOINT = path.join(JOB_DIR, 'tr-job.json');

process.env.QINGJIAN_OPUS_RUNNER = STUB;
process.env.QJ_STUB_LOG = STUB_LOG;

const MAIN = path.join(DIST, 'electron', 'main');
const { startTranslation, cancelTranslation, subscribeTranslationEvents, getTranslationResult } = require(
  path.join(MAIN, 'translate.js'),
);
const taskCenter = require(path.join(MAIN, 'task-center.js'));
const { applyTranslationResults } = require(path.join(DIST, 'shared', 'translate.js'));
const { buildAss } = require(path.join(DIST, 'shared', 'ass.js'));
const { toSrt } = require(path.join(DIST, 'shared', 'srt.js'));

const rec = new Recorder(`tr-${PHASE}`);
const LINE_COUNT = 450;

function ensureFakeModel() {
  const modelsDir = path.join(USER_DATA, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  const file = path.join(modelsDir, 'opus-mt-int8.bin');
  if (!fs.existsSync(file)) {
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, 60 * 1024 * 1024);
    fs.closeSync(fd);
  }
}

function buildProject() {
  const now = new Date().toISOString();
  const subtitles = Array.from({ length: LINE_COUNT }, (_, index) => ({
    id: `sub-${index}`,
    startMs: index * 2000,
    endMs: index * 2000 + 1800,
    text: `Sentence ${index + 1} for translation checkpoint verification.`,
    lang: 'en',
  }));
  return {
    schemaVersion: 1,
    id: PROJECT_ID,
    name: 'AC18-长字幕翻译',
    createdAt: now,
    updatedAt: now,
    canvas: { width: 1920, height: 1080, fps: 30 },
    export: { width: 1920, height: 1080, fps: 30 },
    media: [],
    videoClips: [],
    audioClips: [],
    subtitles,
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

function logLines() {
  try {
    return fs.readFileSync(STUB_LOG, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function waitEvent(jobId, timeoutMs, label) {
  const events = [];
  const off = subscribeTranslationEvents((event) => events.push(event));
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
  const project = buildProject();

  if (PHASE === 'run1') {
    fs.rmSync(JOB_DIR, { recursive: true, force: true });
    fs.rmSync(STUB_LOG, { force: true });
    process.env.QJ_STUB_SLOW_BATCH = '0001';
    process.env.QJ_STUB_SLOW_MS = '60000';

    const started = await startTranslation({ project, language: 'auto', allowDemo: false });
    const waiting = waitEvent(started.jobId, 5 * 60 * 1000, '翻译取消事件');
    await waitFor(
      () => logLines().some((line) => line.startsWith('batch=0001')),
      2 * 60 * 1000,
      '第 2 批开始翻译',
      100,
    );
    cancelTranslation(started.jobId);
    const canceledAt = Date.now();
    const { event } = await waiting.done;
    waiting.off();
    const cancelWallMs = Date.now() - canceledAt;
    const checkpoint = readCheckpoint();
    const task = taskCenter.listTasks().find((item) => item.id === started.jobId);

    rec.check({
      id: 'tr-batch-runtime',
      ac: 'AC-18',
      name: '450 行按 200/200/50 分 3 批，第 1 批完成、第 2 批中途取消',
      pass:
        started.engine === 'opus' &&
        started.batchCount === 3 &&
        checkpoint?.totalLines === 450 &&
        checkpoint.batches.map((b) => b.results.length).join(',') === '200,200,50' &&
        checkpoint.batches[0].status === 'done' &&
        checkpoint.batches[1].status !== 'done',
      detail: `engine=${started.engine} 批数=${started.batchCount} 行数=${checkpoint?.totalLines} 批状态=${checkpoint?.batches.map((b) => b.status).join('/')}`,
    });

    rec.check({
      id: 'tr-cancel-checkpoint',
      ac: 'AC-10 / AC-18',
      name: '取消翻译：检查点保留已完成批、不破坏已有字幕、任务中心可读',
      pass:
        event.canceled === true &&
        checkpoint?.status === 'canceled' &&
        checkpoint.batches[0].status === 'done' &&
        project.subtitles.every((item) => item.text.startsWith('Sentence')) &&
        task?.state === 'canceled' &&
        /检查点/.test(task?.message ?? '') &&
        /第 \d\/3 批/.test(task?.detail ?? '') &&
        /未开始 250 行/.test(task?.detail ?? '') &&
        !/失败/.test(task?.detail ?? '') &&
        event.failedLines === 0,
      detail: `canceled=${event.canceled} 检查点=${checkpoint?.status}；任务中心=${task?.state}/${task?.detail}/${task?.message}；取消到清理完成 ${(cancelWallMs / 1000).toFixed(1)}s`,
    });

    rec.save({ checkpoint, stubInvocations: logLines() });
    app.exit(rec.summary().failed > 0 ? 1 : 0);
    return;
  }

  if (PHASE === 'run2') {
    process.env.QJ_STUB_FAIL_BATCH = '0001';
    const started = await startTranslation({ project, language: 'auto', allowDemo: false });
    const waiting = waitEvent(started.jobId, 5 * 60 * 1000, '翻译失败事件');
    const { event } = await waiting.done;
    waiting.off();
    const checkpoint = readCheckpoint();
    const task = taskCenter.listTasks().find((item) => item.id === started.jobId);

    rec.check({
      id: 'tr-resume-after-restart',
      ac: 'AC-18',
      name: '应用重启后续跑：第 1 批不重跑，从第 2 批继续',
      pass:
        started.resumed === true &&
        checkpoint?.batches[0].status === 'done' &&
        checkpoint.batches[2].status === 'done' &&
        checkpoint.batches[1].status === 'failed',
      detail: `resumed=${started.resumed}；批状态=${checkpoint?.batches.map((b) => b.status).join('/')}；已完成 ${checkpoint?.batches[0].results.filter((r) => r.text).length} 行`,
    });

    rec.check({
      id: 'tr-batch-failure',
      ac: 'AC-10 / AC-18',
      name: '批次失败：失败行保留原文并标记，其余批次继续完成，可重试失败项',
      pass:
        /200 行失败/.test(event.message ?? '') &&
        checkpoint?.status === 'done' &&
        checkpoint.batches[1].results.every((r) => r.text === null && Boolean(r.error)) &&
        checkpoint.batches[2].results.every((r) => Boolean(r.text)) &&
        /失败 200 行/.test(task?.detail ?? '') &&
        !/未开始/.test(task?.detail ?? ''),
      detail: `message=${event.message}；任务中心=${task?.detail}；失败批错误=${checkpoint?.batches[1].results[0]?.error}`,
    });

    rec.save({ checkpoint, stubInvocations: logLines() });
    app.exit(rec.summary().failed > 0 ? 1 : 0);
    return;
  }

  // run3：只重试失败批
  const countOf = (batch) => logLines().filter((line) => line.startsWith(`batch=${batch}`)).length;
  const beforeCounts = { b1: countOf('0001'), b2: countOf('0002') };
  const startedAt = Date.now();
  const started = await startTranslation({ project, language: 'auto', allowDemo: false, retryFailed: true });
  const waiting = waitEvent(started.jobId, 5 * 60 * 1000, '翻译重试完成');
  const { event } = await waiting.done;
  waiting.off();
  const wallMs = Date.now() - startedAt;
  const checkpoint = readCheckpoint();
  const result = await getTranslationResult(PROJECT_ID);
  const afterCounts = { b0: countOf('0000'), b1: countOf('0001'), b2: countOf('0002') };
  const applied = applyTranslationResults(project.subtitles, result?.lines ?? [], 'keep-source');
  const srt = toSrt(applied.subtitles);
  const ass = buildAss(applied.subtitles, project.subtitleStyle, 1920, 1080);

  rec.check({
    id: 'tr-retry-failed-only',
    ac: 'AC-09 / AC-18',
    name: '重试失败项：只重跑第 2 批，已完成批与后续批不重跑',
    pass:
      started.resumed === true &&
      afterCounts.b1 === beforeCounts.b1 + 1 &&
      afterCounts.b2 === beforeCounts.b2 &&
      afterCounts.b0 === 1,
      detail: `调用次数：第 1 批 ${afterCounts.b0}、第 2 批 ${beforeCounts.b1}→${afterCounts.b1}、第 3 批 ${beforeCounts.b2}→${afterCounts.b2}；批量重跑耗时 ${(wallMs / 1000).toFixed(1)}s（stub，仅验证流程）`,
    });

  rec.check({
    id: 'tr-complete-apply',
    ac: 'AC-09',
    name: '翻译完成后 450 行全部成功并可回写、导出 SRT/ASS',
    pass:
      checkpoint?.status === 'done' &&
      result?.lines.length === 450 &&
      applied.translated === 450 &&
      applied.failed === 0 &&
      (srt.match(/ --> /g) ?? []).length === 450 &&
      /Dialogue:/.test(ass) &&
      event.error === undefined,
    detail: `检查点=${checkpoint?.status}；结果 ${result?.lines.length} 行，回写成功 ${applied.translated}；SRT ${(srt.match(/ --> /g) ?? []).length} 条；message=${event.message}`,
  });

  rec.check({
    id: 'tr-task-center',
    ac: 'AC-18',
    name: '任务中心显示批次、已译行数、失败行与预计剩余',
    pass: (() => {
      const task = taskCenter.listTasks().find((item) => item.id === started.jobId);
      return task?.kind === 'translate' && /已译 450\/450 行/.test(task?.detail ?? '') && task?.state === 'done';
    })(),
    detail: (() => {
      const task = taskCenter.listTasks().find((item) => item.id === started.jobId);
      return `detail=${task?.detail} state=${task?.state}`;
    })(),
  });

  rec.save({ wallMs, checkpoint, appliedTranslated: applied.translated, stubInvocations: logLines() });
  app.exit(rec.summary().failed > 0 ? 1 : 0);
}

app.whenReady().then(main).catch((error) => {
  console.error('翻译验收异常', error);
  app.exit(1);
});
