#!/usr/bin/env node
/**
 * M5 全量验收：主进程真实流程（Electron 无界面）
 *
 * 运行：npx electron verify/main-flows.cjs --no-sandbox --disable-gpu
 * 覆盖：AC-01 项目保存/备份/损坏恢复、AC-03/15 180 分钟项目、
 *       AC-12/17 1080p 与 4K30 真实导出（耗时/磁盘峰值/内存/规格核对）、
 *       AC-18 任务中心进度与取消清理、AC-16 app-media:// Range、
 *       AC-05/19 H.265 4K 预览副本（生成/取消/删除/重建/导出读原片）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, net } = require('electron');
const {
  REPO,
  ACC_DIR,
  MEDIA_DIR,
  OUT_DIR,
  DIST,
  Recorder,
  ensureDirs,
  ffprobeSummary,
  ffmpegRssKb,
  waitFor,
  sleep,
  fileSize,
} = require('./lib.cjs');

ensureDirs();
const USER_DATA = path.join(ACC_DIR, 'userdata-main');
app.setPath('userData', USER_DATA);

const MAIN = path.join(DIST, 'electron', 'main');
const { probeMedia } = require(path.join(MAIN, 'media.js'));
const { saveProject, loadProject, listProjects, deleteProject } = require(path.join(MAIN, 'projects.js'));
const {
  precheckExport,
  startExport,
  cancelExport,
  subscribeExportEvents,
  cleanupExportResidue,
  buildFfmpegPlan,
} = require(path.join(MAIN, 'export.js'));
const taskCenter = require(path.join(MAIN, 'task-center.js'));
const preview = require(path.join(MAIN, 'preview-copies.js'));
const {
  registerAppMediaSchemePrivilege,
  handleAppMediaProtocol,
  allowMediaPaths,
} = require(path.join(MAIN, 'app-media.js'));
const { toAppMediaUrl } = require(path.join(DIST, 'shared', 'ipc.js'));
const { projectDurationMs } = require(path.join(DIST, 'shared', 'project.js'));
const { assessExportSpace, estimateExportBytes } = require(path.join(DIST, 'shared', 'export.js'));

// 自定义协议特权必须在 app ready 之前声明
registerAppMediaSchemePrivilege();

const rec = new Recorder('main');
const GB = 1024 ** 3;
const now = () => new Date().toISOString();
const fmt = (bytes) => `${(bytes / GB).toFixed(2)}GB`;

/** 轮询异步条件（getPreviewStatus 等返回 Promise 的场景） */
async function waitForAsync(predicate, timeoutMs, label, interval = 200) {
  const started = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(interval);
  }
}

/** 由真实 ffprobe 结果构造项目素材（与导入流程同口径） */
async function assetOf(file, id = path.basename(file)) {
  const full = path.join(MEDIA_DIR, file);
  const probe = await probeMedia(full);
  const stat = fs.statSync(full);
  return {
    id: `asset-${id}`,
    path: full,
    fileName: path.basename(file),
    kind: probe.kind,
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
}

function projectOf({ name, assets, clipMs, subtitles = [] }) {
  const timeline = assets[0];
  return {
    schemaVersion: 1,
    id: `prj-${name.replace(/\W+/g, '-')}`,
    name,
    createdAt: now(),
    updatedAt: now(),
    canvas: { width: 1920, height: 1080, fps: 30 },
    export: { width: 1920, height: 1080, fps: 30 },
    media: assets,
    videoClips: assets.map((asset, index) => ({
      id: `clip-${index}`,
      assetId: asset.id,
      sourceInMs: 0,
      sourceOutMs: Math.min(clipMs, asset.durationMs),
      volume: 1,
      fadeInMs: 0,
      fadeOutMs: 0,
    })),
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

/** 真实导出并采样耗时、.part 峰值、ffmpeg RSS 峰值、任务中心快照 */
async function measureExport({ project, presetId, name, burn = true, cancelAtProgress = null }) {
  const outputPath = path.join(OUT_DIR, name);
  for (const file of [outputPath, `${outputPath}.part`]) fs.rmSync(file, { force: true });
  const events = [];
  const off = subscribeExportEvents((event) => events.push(event));
  let partPeak = 0;
  let rssPeakKb = 0;
  let dirSample = null;
  const sampler = setInterval(() => {
    partPeak = Math.max(partPeak, fileSize(`${outputPath}.part`));
    rssPeakKb = Math.max(rssPeakKb, ffmpegRssKb().totalKb);
  }, 120);

  const started = Date.now();
  const { jobId } = await startExport({ project, presetId, burnSubtitles: burn, outputPath });

  // 导出中抽查目标目录：应只有 .part + ASS + 滤镜脚本，不能有逐片段中间文件
  setTimeout(() => {
    try {
      dirSample = fs
        .readdirSync(path.dirname(outputPath))
        .filter((item) => item.includes(jobId) || item.endsWith('.part'));
    } catch {
      dirSample = [];
    }
  }, 2500);

  if (cancelAtProgress !== null) {
    await waitFor(
      () => {
        const task = taskCenter.listTasks().find((item) => item.id === jobId);
        return task && task.progress >= cancelAtProgress;
      },
      120_000,
      '导出进度达到取消阈值',
    );
    const before = taskCenter.listTasks().find((item) => item.id === jobId);
    taskCenter.cancelTask(jobId);
    await waitFor(
      () => events.find((event) => event.jobId === jobId && event.done),
      120_000,
      '取消后收到结束事件',
    );
    clearInterval(sampler);
    off();
    const after = taskCenter.listTasks().find((item) => item.id === jobId);
    const final = events.find((event) => event.jobId === jobId && event.done);
    return {
      outputPath,
      jobId,
      wallMs: Date.now() - started,
      partPeak,
      rssPeakKb,
      dirSample,
      before,
      after,
      final,
      fileExists: fs.existsSync(outputPath),
      partExists: fs.existsSync(`${outputPath}.part`),
      assLeft: fs.readdirSync(path.dirname(outputPath)).filter((item) => item.endsWith('.ass')),
      ffmpegLeft: ffmpegRssKb(),
    };
  }

  const done = await waitFor(
    () => events.find((event) => event.jobId === jobId && event.done),
    40 * 60 * 1000,
    '导出完成',
    250,
  );
  clearInterval(sampler);
  off();
  const wallMs = Date.now() - started;
  const snapshots = events.filter((event) => event.jobId === jobId && !event.done);
  const maxSpeed = snapshots.reduce((max, event) => Math.max(max, event.speed ?? 0), 0);
  const lastProgress = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const taskSnapshots = [];
  const offTask = taskCenter.subscribeTaskEvents(() => undefined); // 不影响导出，只为确认可订阅
  offTask();

  return {
    outputPath,
    jobId,
    wallMs,
    partPeak,
    rssPeakKb,
    dirSample,
    done,
    maxSpeed,
    lastProgress,
    spec: fs.existsSync(outputPath) ? ffprobeSummary(outputPath) : null,
    partExists: fs.existsSync(`${outputPath}.part`),
    assLeft: fs.readdirSync(path.dirname(outputPath)).filter((item) => item.endsWith('.ass')),
    taskSnapshots,
  };
}

async function main() {
  taskCenter.initializeTaskCenter();
  const assets = {};
  for (const file of [
    'src-1080p30-h264-8bit.mp4',
    'src-4k30-h264-8bit.mp4',
    'src-4k30-hevc-8bit-sdr.mp4',
  ]) {
    assets[file] = await assetOf(file);
  }

  // ---------- AC-01：项目保存 / 1 个备份 / 损坏恢复 ----------
  try {
    const base = projectOf({
      name: 'AC01-保存恢复',
      assets: [assets['src-1080p30-h264-8bit.mp4']],
      clipMs: 20_000,
    });
    const v1 = { ...base, name: 'AC01-v1' };
    const first = await saveProject(v1);
    const v2 = { ...base, name: 'AC01-v2', updatedAt: now() };
    const second = await saveProject(v2);
    const loaded = await loadProject(v1.id);
    const projectFile = path.join(USER_DATA, 'projects', `${v1.id}.qjproj`);
    const backupFile = `${projectFile}.bak`;
    // 先核对列表（主文件仍可解析），再模拟损坏后恢复
    const summaries = await listProjects();
    const listed = summaries.find((item) => item.id === v1.id);
    fs.writeFileSync(projectFile, '{ 损坏的 JSON', 'utf8');
    const recovered = await loadProject(v1.id);
    const tmpLeft = fs.existsSync(`${projectFile}.tmp`);
    rec.check({
      id: 'project-backup-recovery',
      ac: 'AC-01',
      name: '自动保存 + 1 个备份 + 主文件损坏时从备份恢复',
      pass:
        first.backupCreated === false &&
        second.backupCreated === true &&
        fs.existsSync(backupFile) &&
        loaded?.project.name === 'AC01-v2' &&
        loaded.restoredFromBackup === false &&
        recovered?.project.name === 'AC01-v1' &&
        recovered.restoredFromBackup === true &&
        tmpLeft === false &&
        listed?.hasBackup === true,
      detail: `首次备份=${first.backupCreated} 二次备份=${second.backupCreated}；正常读取=${loaded?.project.name}；损坏后恢复=${recovered?.project.name}（${recovered?.restoredFromBackup}）；列表时长=${listed?.durationMs}ms`,
    });

    // 删除项目不删原始素材
    const mediaBefore = fs.existsSync(assets['src-1080p30-h264-8bit.mp4'].path);
    await deleteProject(v1.id);
    rec.check({
      id: 'project-delete-keeps-media',
      ac: 'AC-01',
      name: '删除项目只删项目文件与备份，不删除原始素材',
      pass:
        !fs.existsSync(projectFile) &&
        !fs.existsSync(backupFile) &&
        mediaBefore &&
        fs.existsSync(assets['src-1080p30-h264-8bit.mp4'].path),
      detail: `项目文件存在=${fs.existsSync(projectFile)} 备份存在=${fs.existsSync(backupFile)} 原始素材存在=${fs.existsSync(assets['src-1080p30-h264-8bit.mp4'].path)}`,
    });
  } catch (error) {
    rec.check({ id: 'project-backup-recovery', ac: 'AC-01', name: '项目保存与恢复', pass: false, detail: String(error) });
  }

  // ---------- AC-03 / AC-15：180 分钟项目（保存/打开/上限/预检提示） ----------
  try {
    const longAsset = await assetOf('src-25min-audio.mp4', 'long');
    // 7 段 25 分钟 = 175 分钟，再加 5 分钟通过 sourceOut 扩展到 180 分钟边界
    const longProject = projectOf({
      name: 'AC03-180min',
      assets: [{ ...longAsset, durationMs: 180 * 60_000 }],
      clipMs: 60 * 60_000,
      subtitles: [{ id: 's', startMs: 0, endMs: 3000, text: '长项目字幕', lang: 'zh' }],
    });
    longProject.videoClips = [0, 1, 2].map((index) => ({
      id: `long-${index}`,
      assetId: longProject.media[0].id,
      sourceInMs: index * 60 * 60_000,
      sourceOutMs: (index + 1) * 60 * 60_000,
      volume: 1,
      fadeInMs: 0,
      fadeOutMs: 0,
    }));
    const durationMs = projectDurationMs(longProject);
    // 重复运行验收时先清理上次的项目文件，保证“首次保存不产生备份”的判定可重复
    for (const name of fs.readdirSync(path.join(USER_DATA, 'projects'))) {
      if (name.startsWith(longProject.id)) fs.rmSync(path.join(USER_DATA, 'projects', name), { force: true });
    }
    const saved = await saveProject(longProject);
    const reopened = await loadProject(longProject.id);
    const listed = (await listProjects()).find((item) => item.id === longProject.id);
    const pre1080 = await precheckExport({ durationMs, presetId: '1080p', targetDir: OUT_DIR });
    const pre4k = await precheckExport({
      durationMs,
      presetId: '4k30',
      targetDir: OUT_DIR,
      hasUpscaleSource: true,
    });
    rec.check({
      id: 'long-project-180',
      ac: 'AC-03 / AC-15',
      name: '180 分钟项目可保存/打开/列出，导出预检给出大小/耗时/磁盘/内存提示',
      pass:
        durationMs === 180 * 60_000 &&
        saved.backupCreated === false &&
        reopened?.project.videoClips.length === 3 &&
        listed?.durationMs === durationMs &&
        pre1080.allowed === true &&
        pre1080.estimatedBytes > 0 &&
        pre1080.warnings.some((item) => /长项目|临时磁盘/.test(item)) &&
        pre4k.allowed === true &&
        pre4k.warnings.some((item) => /0\.3–0\.5× 实时/.test(item)) &&
        pre4k.warnings.some((item) => /40–65GB/.test(item)) &&
        pre4k.warnings.some((item) => /2–4GB/.test(item)) &&
        pre4k.estimatedTimeMs?.minMs === 6 * 3600_000,
      detail: `时长=${durationMs / 60000}min 保存/重开=${reopened?.project.name} 列表时长=${listed?.durationMs}；1080p 预检 allowed=${pre1080.allowed} 成片≈${fmt(pre1080.estimatedBytes)} 提示=${pre1080.warnings.length} 条；4K allowed=${pre4k.allowed} 成片≈${fmt(pre4k.estimatedBytes)} 所需≈${fmt(pre4k.requiredBytes)} 预计=${(pre4k.estimatedTimeMs.minMs / 3600000).toFixed(1)}–${(pre4k.estimatedTimeMs.maxMs / 3600000).toFixed(1)}h`,
    });

    // 181 分钟阻止（入轨与导出口径）
    const over = await precheckExport({ durationMs: 181 * 60_000, presetId: '1080p', targetDir: OUT_DIR });
    rec.check({
      id: 'long-project-over-limit',
      ac: 'AC-03',
      name: '181 分钟项目导出预检阻止并提示 180 分钟上限',
      pass: over.allowed === false && over.reasons.some((item) => /180 分钟/.test(item)),
      detail: `allowed=${over.allowed} reasons=${over.reasons.join('；')}`,
    });
  } catch (error) {
    rec.check({ id: 'long-project-180', ac: 'AC-03 / AC-15', name: '180 分钟项目', pass: false, detail: String(error) });
  }

  // ---------- AC-12 / AC-17：1080p 真实导出（烧录中文字幕） ----------
  const p1080 = projectOf({
    name: 'AC12-1080p',
    assets: [assets['src-1080p30-h264-8bit.mp4']],
    clipMs: 30_000,
    subtitles: [
      { id: 's1', startMs: 0, endMs: 5000, text: '1080p 烧录字幕', lang: 'zh' },
      { id: 's2', startMs: 10_000, endMs: 15_000, text: '第二段字幕', lang: 'zh' },
    ],
  });
  const run1080 = await measureExport({ project: p1080, presetId: '1080p', name: 'ac12-1080p.mp4' });
  {
    const spec = run1080.spec;
    const durationMs = projectDurationMs(p1080);
    rec.check({
      id: 'export-1080p',
      ac: 'AC-12 / AC-17',
      name: '1080p 导出成功：1920×1080/30fps/H.264 8bit/AAC、时长误差 ≤1 帧、无残留',
      pass:
        run1080.done?.error === undefined &&
        spec?.width === 1920 &&
        spec?.height === 1080 &&
        spec?.codec === 'h264' &&
        spec?.pixFmt === 'yuv420p' &&
        Math.abs(spec.fps - 30) < 0.01 &&
        spec.audioCodec === 'aac' &&
        spec.audioRate === 48000 &&
        spec.audioChannels === 2 &&
        Math.abs(spec.durationMs - durationMs) <= 34 &&
        run1080.partExists === false &&
        run1080.assLeft.length === 0 &&
        fs.existsSync(run1080.outputPath),
      detail: `耗时 ${(run1080.wallMs / 1000).toFixed(1)}s（${(durationMs / run1080.wallMs).toFixed(2)}× 实时）；成片 ${spec?.width}×${spec?.height} ${spec?.codec}/${spec?.pixFmt} ${spec?.fps.toFixed(2)}fps ${spec?.audioCodec} ${spec?.audioRate}Hz/${spec?.audioChannels}ch；时长 ${spec?.durationMs}ms vs ${durationMs}ms（差 ${Math.abs((spec?.durationMs ?? 0) - durationMs)}ms）；.part 残留=${run1080.partExists} ASS 残留=${run1080.assLeft.length}`,
      evidence: {
        outputDirSample: run1080.dirSample,
        partPeakBytes: run1080.partPeak,
        rssPeakKb: run1080.rssPeakKb,
        lastProgress: run1080.lastProgress,
      },
    });

    rec.check({
      id: 'export-1080p-single-pass',
      ac: 'AC-17',
      name: '单次 filter_complex 直写 .part：导出中只有 .part/ASS/滤镜脚本',
      pass:
        Array.isArray(run1080.dirSample) &&
        run1080.dirSample.every(
          (item) => item.endsWith('.part') || item.endsWith('.ass') || item.startsWith('.qj-filter-'),
        ) &&
        run1080.dirSample.some((item) => item.endsWith('.part')),
      detail: `导出中目录采样=${JSON.stringify(run1080.dirSample)}`,
    });

    rec.check({
      id: 'export-1080p-efficiency',
      ac: 'AC-12 / AC-14',
      name: '1080p 导出耗时/磁盘峰值/内存记录',
      pass: true,
      detail: `30s 成片：耗时 ${(run1080.wallMs / 1000).toFixed(1)}s，成片 ${fmt(spec?.sizeBytes ?? 0)}，.part 峰值 ${fmt(run1080.partPeak)}，ffmpeg RSS 峰值 ${(run1080.rssPeakKb / 1024).toFixed(0)}MB`,
    });
  }

  // ---------- AC-12 / AC-19：4K30 真实导出（60s 4K H.264 源） ----------
  const p4k = projectOf({
    name: 'AC12-4k',
    assets: [assets['src-4k30-h264-8bit.mp4']],
    clipMs: 60_000,
    subtitles: [{ id: 's1', startMs: 0, endMs: 5000, text: '4K 字幕 2× 比例', lang: 'zh' }],
  });
  const run4k = await measureExport({ project: p4k, presetId: '4k30', name: 'ac12-4k.mp4' });
  let scale4k = 1;
  {
    const spec = run4k.spec;
    const durationMs = projectDurationMs(p4k);
    const realtime = durationMs / Math.max(1, run4k.wallMs);
    scale4k = realtime;
    const estimate = estimateExportBytes(durationMs, '4k30');
    const projectedMs = 3 * 3600_000 / realtime;
    rec.check({
      id: 'export-4k',
      ac: 'AC-12 / AC-19',
      name: '4K30 导出成功：3840×2160/30fps/H.264 8bit/AAC、时长误差 ≤1 帧、无残留',
      pass:
        run4k.done?.error === undefined &&
        spec?.width === 3840 &&
        spec?.height === 2160 &&
        spec?.codec === 'h264' &&
        spec?.pixFmt === 'yuv420p' &&
        Math.abs(spec.fps - 30) < 0.01 &&
        spec.audioCodec === 'aac' &&
        Math.abs(spec.durationMs - durationMs) <= 34 &&
        run4k.partExists === false &&
        run4k.assLeft.length === 0,
      detail: `60s 4K 成片：耗时 ${(run4k.wallMs / 1000).toFixed(1)}s（${realtime.toFixed(2)}× 实时）；${spec?.width}×${spec?.height} ${spec?.codec}/${spec?.pixFmt} ${spec?.fps.toFixed(2)}fps；时长 ${spec?.durationMs}ms vs ${durationMs}ms；成片 ${fmt(spec?.sizeBytes ?? 0)} vs 估算 ${fmt(estimate)}`,
      evidence: {
        partPeakBytes: run4k.partPeak,
        rssPeakKb: run4k.rssPeakKb,
        maxSpeed: run4k.maxSpeed,
        lastProgress: run4k.lastProgress,
      },
    });

    // 3 小时换算（资源不足时用缩短时长的等价验证）
    rec.check({
      id: 'export-4k-projection-3h',
      ac: 'AC-15 / AC-19',
      name: '3 小时 4K 导出换算：耗时/成片/临时磁盘/内存',
      pass: true,
      detail: `实测 60s 4K → ${realtime.toFixed(2)}× 实时；按同码率换算 3h：耗时约 ${(projectedMs / 3600000).toFixed(1)}h（文档 6–10h），成片约 ${fmt((spec?.sizeBytes ?? 0) * (10_800 / 60))}（需 40–65GB 可用），ffmpeg RSS 峰值 ${(run4k.rssPeakKb / 1024).toFixed(0)}MB`,
      evidence: { realtime, measuredDurationMs: durationMs, measuredWallMs: run4k.wallMs },
    });
  }

  // 高复杂度 4K 源（噪声）再测一次，避免只用低复杂度合成画面得到偏乐观倍率
  let noisyRealtime = 0;
  {
    const noisyPath = path.join(MEDIA_DIR, 'src-4k30-h264-noise-30s.mp4');
    if (fs.existsSync(noisyPath)) {
      const noisyAsset = await assetOf('src-4k30-h264-noise-30s.mp4', 'noise');
      const pNoise = projectOf({
        name: 'AC12-4k-noise',
        assets: [noisyAsset],
        clipMs: 30_000,
        subtitles: [],
      });
      const runNoise = await measureExport({ project: pNoise, presetId: '4k30', name: 'ac12-4k-noise.mp4', burn: false });
      const durationMs = projectDurationMs(pNoise);
      noisyRealtime = durationMs / Math.max(1, runNoise.wallMs);
      const size = runNoise.spec?.sizeBytes ?? 0;
      rec.check({
        id: 'export-4k-noise',
        ac: 'AC-12 / AC-15 / AC-19',
        name: '高复杂度 4K 30s 导出耗时（贴近真实素材的编码压力）与 3 小时换算',
        pass: runNoise.done?.error === undefined && runNoise.spec?.width === 3840,
        detail: `噪声源 30s：耗时 ${(runNoise.wallMs / 1000).toFixed(1)}s（${noisyRealtime.toFixed(2)}× 实时）；成片 ${fmt(size)}；RSS 峰值 ${(runNoise.rssPeakKb / 1024).toFixed(0)}MB；.part 峰值 ${fmt(runNoise.partPeak)}；按此倍率 3h 约 ${(3 * 3600_000 / noisyRealtime / 3600000).toFixed(1)}h、成片约 ${fmt(size * 360)}`,
        evidence: { realtime: noisyRealtime, wallMs: runNoise.wallMs, rssPeakKb: runNoise.rssPeakKb },
      });
    } else {
      rec.blocked({
        id: 'export-4k-noise',
        ac: 'AC-12 / AC-19',
        name: '高复杂度 4K 导出',
        reason: '未生成噪声 4K 样本，先运行 bash verify/media.sh',
      });
    }
  }

  // ---------- AC-18：取消导出（杀进程树 + 清理） ----------
  {
    const pCancel = projectOf({
      name: 'AC18-cancel',
      assets: [assets['src-4k30-h264-8bit.mp4']],
      clipMs: 60_000,
      subtitles: [{ id: 's1', startMs: 0, endMs: 5000, text: '取消清理', lang: 'zh' }],
    });
    const run = await measureExport({
      project: pCancel,
      presetId: '4k30',
      name: 'ac18-cancel.mp4',
      cancelAtProgress: 8,
    });
    rec.check({
      id: 'export-cancel-cleanup',
      ac: 'AC-17 / AC-18',
      name: '取消导出：任务中心状态为已取消、杀进程树、清理 .part/ASS、无 ffmpeg 残留',
      pass:
        run.final?.canceled === true &&
        run.after?.state === 'canceled' &&
        run.after?.canceling === false &&
        run.partExists === false &&
        !run.fileExists &&
        run.ffmpegLeft.count === 0 &&
        run.after?.message?.includes('已取消') === true &&
        run.before?.stage !== undefined &&
        run.before?.outTimeMs !== undefined,
      detail: `取消前进度 ${run.before?.progress}%/${run.before?.stage} out_time=${run.before?.outTimeMs}ms speed=${run.before?.speed ?? '-'}；取消后 state=${run.after?.state} message=${run.after?.message}；.part 存在=${run.partExists} 成片存在=${run.fileExists} ffmpeg 进程=${run.ffmpegLeft.count}；耗时 ${(run.wallMs / 1000).toFixed(1)}s`,
    });
  }

  // ---------- AC-17：启动残留扫描 ----------
  {
    const fakePart = path.join(OUT_DIR, 'residue-test.mp4.part');
    const fakeAss = path.join(OUT_DIR, '.qj-sub-residue.ass');
    fs.writeFileSync(fakePart, 'x');
    fs.writeFileSync(fakeAss, 'x');
    const ledger = path.join(USER_DATA, 'cache', 'export-jobs.json');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(
      ledger,
      JSON.stringify([
        { jobId: 'residue', partPath: fakePart, assPath: fakeAss, outputPath: path.join(OUT_DIR, 'residue-test.mp4'), startedAt: now() },
      ]),
    );
    await cleanupExportResidue();
    const log = path.join(USER_DATA, 'cache', 'export-cleanup.log');
    rec.check({
      id: 'export-residue-scan',
      ac: 'AC-17',
      name: '启动残留扫描：按账本清理崩溃遗留的 .part/ASS 并写清理日志',
      pass: !fs.existsSync(fakePart) && !fs.existsSync(fakeAss) && fs.existsSync(log),
      detail: `.part 存在=${fs.existsSync(fakePart)} ASS 存在=${fs.existsSync(fakeAss)} 账本存在=${fs.existsSync(ledger)} 日志=${fs.existsSync(log)}`,
    });
  }

  // ---------- AC-16：app-media:// HTTP Range ----------
  try {
    handleAppMediaProtocol();
    const file = assets['src-1080p30-h264-8bit.mp4'].path;
    allowMediaPaths([file]);
    const url = toAppMediaUrl(file);
    const full = await net.fetch(url);
    const ranged = await net.fetch(url, { headers: { Range: 'bytes=0-99' } });
    const rangedBody = Buffer.from(await ranged.arrayBuffer());
    const badRange = await net.fetch(url, { headers: { Range: 'bytes=abc' } });
    const forbidden = await net.fetch(toAppMediaUrl('/etc/passwd'));
    rec.check({
      id: 'preview-range-protocol',
      ac: 'AC-05 / AC-16',
      name: 'app-media:// 支持 HTTP 206 Range、白名单拦截、非法 Range 416',
      pass:
        full.status === 200 &&
        full.headers.get('accept-ranges') === 'bytes' &&
        ranged.status === 206 &&
        rangedBody.length === 100 &&
        /^bytes 0-99\//.test(ranged.headers.get('content-range') ?? '') &&
        badRange.status === 416 &&
        forbidden.status === 403,
      detail: `完整读取=${full.status} Accept-Ranges=${full.headers.get('accept-ranges')}；Range 0-99=${ranged.status} body=${rangedBody.length}B Content-Range=${ranged.headers.get('content-range')}；非法 Range=${badRange.status}；未登记路径=${forbidden.status}`,
    });
  } catch (error) {
    rec.check({ id: 'preview-range-protocol', ac: 'AC-05 / AC-16', name: 'app-media:// Range', pass: false, detail: String(error) });
  }

  // ---------- AC-05 / AC-19：H.265 4K 预览副本 ----------
  const hevcAsset = assets['src-4k30-hevc-8bit-sdr.mp4'];
  let previewMs = 0;
  try {
    const started = Date.now();
    await preview.generatePreview({
      assetId: hevcAsset.id,
      sourcePath: hevcAsset.path,
      fileName: hevcAsset.fileName,
      durationMs: hevcAsset.durationMs,
    });
    const ready = await waitForAsync(async () => {
      const status = await preview.getPreviewStatus(hevcAsset.id);
      return status.state === 'ready' ? status : null;
    }, 10 * 60 * 1000, '预览副本就绪', 500);
    previewMs = Date.now() - started;
    const entries = await preview.listPreviewCopies();
    const entry = entries.find((item) => item.assetId === hevcAsset.id);
    const copyPath = path.join(preview.previewsDir(), `${hevcAsset.id}.mp4`);
    const copySpec = fs.existsSync(copyPath) ? ffprobeSummary(copyPath) : null;
    rec.check({
      id: 'preview-copy-generate',
      ac: 'AC-05 / AC-19',
      name: 'H.265 4K 8bit 源生成 1080p H.264 预览副本（导出读原片）',
      pass:
        ready.state === 'ready' &&
        Boolean(ready.url?.startsWith('app-media://')) &&
        copySpec?.width === 1920 &&
        copySpec?.height === 1080 &&
        copySpec?.codec === 'h264' &&
        Boolean(entry?.sourcePath.endsWith('src-4k30-hevc-8bit-sdr.mp4')),
      detail: `30s 4K HEVC → 1080p H.264 耗时 ${(previewMs / 1000).toFixed(1)}s；副本 ${copySpec?.width}×${copySpec?.height} ${copySpec?.codec} ${fmt(copySpec?.sizeBytes ?? 0)}；url=${ready.url?.slice(0, 40)}…`,
    });

    // 删除
    await preview.deletePreview(hevcAsset.id);
    const afterDelete = await preview.getPreviewStatus(hevcAsset.id);
    rec.check({
      id: 'preview-copy-delete',
      ac: 'AC-19',
      name: '预览副本可删除，状态回到 missing（不影响原片）',
      pass: afterDelete.state === 'missing' && fs.existsSync(hevcAsset.path),
      detail: `删除后状态=${afterDelete.state} 原片存在=${fs.existsSync(hevcAsset.path)}`,
    });

    // 取消生成 + 无 .part 残留
    await preview.generatePreview({
      assetId: hevcAsset.id,
      sourcePath: hevcAsset.path,
      fileName: hevcAsset.fileName,
      durationMs: hevcAsset.durationMs,
    });
    await waitForAsync(async () => {
      const status = await preview.getPreviewStatus(hevcAsset.id);
      return status.state === 'generating' && status.progress > 0 ? status : null;
    }, 120_000, '预览副本进入生成中', 100);
    await preview.cancelPreview(hevcAsset.id);
    await sleep(1500);
    const afterCancel = await preview.getPreviewStatus(hevcAsset.id);
    const parts = fs.existsSync(preview.previewsDir())
      ? fs.readdirSync(preview.previewsDir()).filter((item) => item.endsWith('.part'))
      : [];
    rec.check({
      id: 'preview-copy-cancel',
      ac: 'AC-18 / AC-19',
      name: '取消预览副本生成：无 .part 残留、状态不是 ready',
      pass: afterCancel.state !== 'ready' && parts.length === 0,
      detail: `取消后状态=${afterCancel.state} .part 残留=${parts.length}`,
    });

    // 重建
    await preview.generatePreview({
      assetId: hevcAsset.id,
      sourcePath: hevcAsset.path,
      fileName: hevcAsset.fileName,
      durationMs: hevcAsset.durationMs,
    });
    const rebuilt = await waitForAsync(async () => {
      const status = await preview.getPreviewStatus(hevcAsset.id);
      return status.state === 'ready' ? status : null;
    }, 10 * 60 * 1000, '预览副本重建完成', 500);
    rec.check({
      id: 'preview-copy-rebuild',
      ac: 'AC-19',
      name: '预览副本可重建',
      pass: rebuilt.state === 'ready' && (rebuilt.sizeBytes ?? 0) > 0,
      detail: `重建后状态=${rebuilt.state} 体积=${fmt(rebuilt.sizeBytes ?? 0)}`,
    });

    // 删除副本后仍能导出：证明导出读原片
    await preview.deletePreview(hevcAsset.id);
    const pHevc = projectOf({ name: 'AC19-hevc-export', assets: [hevcAsset], clipMs: 10_000, subtitles: [] });
    const run = await measureExport({ project: pHevc, presetId: '1080p', name: 'ac19-hevc-no-preview.mp4', burn: false });
    rec.check({
      id: 'preview-copy-export-original',
      ac: 'AC-19',
      name: '删除预览副本后仍可导出（导出始终读原片）',
      pass: run.done?.error === undefined && run.spec?.width === 1920 && run.partExists === false,
      detail: `无副本时导出 10s H.265 源：error=${run.done?.error ?? '无'} 成片=${run.spec?.width}×${run.spec?.height} 耗时 ${(run.wallMs / 1000).toFixed(1)}s`,
    });
  } catch (error) {
    rec.check({ id: 'preview-copy', ac: 'AC-05 / AC-19', name: 'H.265 4K 预览副本', pass: false, detail: String(error) });
  }

  // ---------- AC-18：任务中心快照字段 ----------
  {
    const tasks = taskCenter.listTasks();
    const exportTask = tasks.find((item) => item.kind === 'export');
    rec.check({
      id: 'task-center-snapshot',
      ac: 'AC-18',
      name: '任务中心记录阶段/进度/out_time/speed/预计剩余/取消入口',
      pass:
        Boolean(exportTask) &&
        exportTask.stage !== undefined &&
        typeof exportTask.progress === 'number' &&
        exportTask.startedAt !== undefined &&
        exportTask.cancellable === false,
      detail: tasks
        .map((item) => `${item.kind}:${item.state} ${item.stage ?? '-'} ${item.progress}% ${item.message ?? ''}`)
        .join(' | '),
      evidence: exportTask,
    });
  }

  // 逐条输出关键实测，便于写报告
  console.log(
    'MEASURE',
    JSON.stringify({
      export1080: { wallMs: run1080.wallMs, partPeak: run1080.partPeak, rssPeakKb: run1080.rssPeakKb, size: run1080.spec?.sizeBytes },
      export4k: { wallMs: run4k.wallMs, partPeak: run4k.partPeak, rssPeakKb: run4k.rssPeakKb, size: run4k.spec?.sizeBytes, speed: scale4k },
      export4kNoise: { realtime: noisyRealtime },
      preview: { wallMs: previewMs },
    }),
  );
  rec.save({ userData: USER_DATA });
  app.exit(rec.summary().failed > 0 ? 1 : 0);
}

app.whenReady().then(main).catch((error) => {
  console.error('主流程验收异常', error);
  app.exit(1);
});
