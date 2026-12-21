#!/usr/bin/env node
/**
 * M5 全量验收：纯函数 / 真实 ffprobe / 静态口径核对（AC-01~19 中不依赖 GUI 的部分）
 *
 * 运行：node verify/pure-cases.cjs
 * 前置：npm run build（使用 dist-electron/shared 的编译产物）
 */
const fs = require('node:fs');
const path = require('node:path');
const { REPO, MEDIA_DIR, Recorder, ffprobeJson, ensureDirs } = require('./lib.cjs');

const repoPath = (...parts) => path.resolve(REPO, ...parts);
const DIST = repoPath('dist-electron', 'shared');

const shared = {
  constants: require(path.join(DIST, 'constants.js')),
  media: require(path.join(DIST, 'media.js')),
  project: require(path.join(DIST, 'project.js')),
  timeline: require(path.join(DIST, 'timeline.js')),
  ass: require(path.join(DIST, 'ass.js')),
  srt: require(path.join(DIST, 'srt.js')),
  exportRules: require(path.join(DIST, 'export.js')),
  models: require(path.join(DIST, 'models.js')),
  asr: require(path.join(DIST, 'asr.js')),
  translate: require(path.join(DIST, 'translate.js')),
};

const rec = new Recorder('pure');
ensureDirs();

const GB = 1024 ** 3;
const fmtGb = (bytes) => `${(bytes / GB).toFixed(2)}GB`;

// ---------- AC-02 / AC-19：真实 ffprobe 导入判定 ----------
const importCases = [
  ['src-1080p30-h264-8bit.mp4', { ok: true, is4k: false, preview: false }],
  ['src-4k30-h264-8bit.mp4', { ok: true, is4k: true, preview: false, note: /4K H\.264/ }],
  ['src-4k30-hevc-8bit-sdr.mp4', { ok: true, is4k: true, preview: true, note: /预览副本/ }],
  ['src-4k30-hevc-10bit-hdr.mp4', { ok: false, reason: /10bit|HDR/ }],
  ['src-1080p30-h264-10bit.mp4', { ok: false, reason: /10bit/ }],
  ['src-1080p60-h264-8bit.mp4', { ok: true, is4k: false, preview: false, note: /30fps/ }],
];

for (const [file, expected] of importCases) {
  const full = path.join(MEDIA_DIR, file);
  if (!fs.existsSync(full)) {
    rec.blocked({
      id: `media-${file}`,
      ac: 'AC-02',
      name: `导入判定：${file}`,
      reason: `测试媒体未生成（${full}），先运行 bash verify/media.sh`,
    });
    continue;
  }
  const probe = shared.media.parseFfprobeJson(JSON.stringify(ffprobeJson(full)));
  const compat = shared.media.evaluateCompatibility(probe);
  const checks = [compat.ok === expected.ok];
  if (expected.is4k !== undefined) checks.push(compat.is4k === expected.is4k);
  if (expected.preview !== undefined) checks.push(compat.needsPreviewCopy === expected.preview);
  if (expected.reason) checks.push(Boolean(compat.reason) && expected.reason.test(compat.reason));
  if (expected.note) checks.push(Boolean(compat.note) && expected.note.test(compat.note));
  rec.check({
    id: `media-${file}`,
    ac: 'AC-02 / AC-19',
    name: `真实 ffprobe 判定：${file}`,
    pass: checks.every(Boolean),
    detail: `codec=${probe.codec} ${probe.width}x${probe.height} ${probe.fps?.toFixed(1)}fps ${probe.bitDepth}bit hdr=${probe.hdr} → ok=${compat.ok} preview=${compat.needsPreviewCopy}${compat.reason ? ` reason=${compat.reason}` : ''}${compat.note ? ` note=${compat.note}` : ''}`,
  });
}

// 10bit/HDR 文件要能同时识别出 10bit 与 HDR（两条拒绝理由都成立）
{
  const probe = shared.media.parseFfprobeJson(
    JSON.stringify(ffprobeJson(path.join(MEDIA_DIR, 'src-4k30-hevc-10bit-hdr.mp4'))),
  );
  rec.check({
    id: 'media-10bit-hdr-flags',
    ac: 'AC-02 / AC-19',
    name: '10bit HDR 源同时识别 10bit 与 HDR 标记',
    pass: probe.bitDepth === 10 && probe.hdr === true,
    detail: `bitDepth=${probe.bitDepth} hdr=${probe.hdr}`,
  });
}

// 单文件上限与 4K 时长估算
{
  const tenGb = 10 * GB;
  const bitrate = 32_000_000;
  const maxSeconds = shared.media.estimateMaxSecondsFor10GB(bitrate);
  rec.check({
    id: 'media-10gb-limit',
    ac: 'AC-02 / AC-15',
    name: '单文件 10GB 上限与 4K 时长估算',
    pass:
      shared.media.exceedsFileLimit(tenGb) === false &&
      shared.media.exceedsFileLimit(tenGb + 1) === true &&
      maxSeconds !== null &&
      maxSeconds > 30 * 60 &&
      maxSeconds < 60 * 60,
    detail: `10GB=importable? ${shared.media.exceedsFileLimit(tenGb)}；10GB+1B 阻止=${shared.media.exceedsFileLimit(tenGb + 1)}；32Mbps 源 10GB≈${(maxSeconds / 60).toFixed(1)} 分钟`,
  });
}

// ---------- AC-03 / AC-15：180 分钟项目上限 ----------
{
  const { createEmptyProject, projectDurationMs, exceedsProjectLimit, isLongProject } = shared.project;
  const { appendVideoClip, addAudioClip } = shared.timeline;
  const { LIMITS } = shared.constants;
  const minute = 60_000;

  const asset60 = {
    id: 'asset-60m',
    path: '/tmp/fake-60m.mp4',
    fileName: 'fake-60m.mp4',
    kind: 'video',
    durationMs: 60 * minute,
    sizeBytes: 1,
    mtimeMs: 0,
    width: 1920,
    height: 1080,
    fps: 30,
    codec: 'h264',
    bitDepth: 8,
    hdr: false,
    bitrateBps: 8_000_000,
    hasAudio: true,
  };

  let project = createEmptyProject('边界');
  project = { ...project, media: [asset60] };
  const 边界 = [];
  for (let i = 0; i < 3; i += 1) {
    边界.push(appendVideoClip(project, asset60));
    project = 边界[边界.length - 1].project ?? project;
  }
  const at180 = projectDurationMs(project);
  const fourth = appendVideoClip(project, asset60);
  const audioOver = addAudioClip(
    { ...project, media: [...project.media, { ...asset60, kind: 'audio', id: 'asset-audio' }] },
    { ...asset60, kind: 'audio', id: 'asset-audio' },
    179 * minute,
  );

  rec.check({
    id: 'project-180-boundary',
    ac: 'AC-03 / AC-15',
    name: '180 分钟正好可入轨，超出 1 秒阻止（V1 入轨路径）',
    pass:
      at180 === LIMITS.maxProjectMs &&
      exceedsProjectLimit(project) === false &&
      fourth.ok === false &&
      /180 分钟/.test(fourth.error ?? '') &&
      audioOver.ok === false,
    detail: `3×60min=${(at180 / minute).toFixed(0)}min，exceeds=${exceedsProjectLimit(project)}；追加第 4 段=${fourth.ok}（${fourth.error}）；A1 179min 起=${audioOver.ok}（${audioOver.error}）`,
  });

  rec.check({
    id: 'project-long-hint',
    ac: 'AC-03',
    name: '长项目阈值（>30 分钟）与 180 分钟上限判定',
    pass:
      isLongProject(30 * minute) === false &&
      isLongProject(30 * minute + 1) === true &&
      exceedsProjectLimit({ ...project, videoClips: [...project.videoClips, {
        id: 'x', assetId: asset60.id, sourceInMs: 0, sourceOutMs: 33, volume: 1, fadeInMs: 0, fadeOutMs: 0,
      }] }) === true,
    detail: `isLongProject(30min)=${isLongProject(30 * minute)}，isLongProject(30min+1ms)=${isLongProject(30 * minute + 1)}`,
  });
}

// ---------- AC-12 / AC-17：导出规格与空间预检 ----------
{
  const { EXPORT_SPECS, estimateExportBytes, requiredSpaceBytes, assessExportSpace, estimateExportTimeMs } =
    shared.exportRules;
  const threeHours = 180 * 60 * 1000;
  const est1080 = estimateExportBytes(threeHours, '1080p');
  const est4k = estimateExportBytes(threeHours, '4k30');
  const req1080 = requiredSpaceBytes(est1080, '1080p');
  const req4k = requiredSpaceBytes(est4k, '4k30');
  const gb = (v) => v / GB;

  rec.check({
    id: 'export-specs',
    ac: 'AC-12 / AC-19',
    name: '两档导出规格固定 16:9/30fps/H.264+AAC，4K 有 2× ASS',
    pass:
      Object.keys(EXPORT_SPECS).length === 2 &&
      EXPORT_SPECS['1080p'].width === 1920 &&
      EXPORT_SPECS['1080p'].height === 1080 &&
      EXPORT_SPECS['4k30'].width === 3840 &&
      EXPORT_SPECS['4k30'].height === 2160 &&
      EXPORT_SPECS['1080p'].fps === 30 &&
      EXPORT_SPECS['4k30'].fps === 30 &&
      EXPORT_SPECS['1080p'].assScale === 1 &&
      EXPORT_SPECS['4k30'].assScale === 2,
    detail: Object.values(EXPORT_SPECS)
      .map((s) => `${s.label}:${s.width}x${s.height}@${s.fps} ${s.videoBitrateBps / 1e6}Mbps ass×${s.assScale}`)
      .join(' | '),
  });

  rec.check({
    id: 'export-estimate-3h',
    ac: 'AC-12 / AC-15 / AC-17',
    name: '3 小时成片估算与所需空间口径（1080p 9–13GB、4K 20–50GB、4K 需 40–65GB）',
    pass:
      gb(est1080) >= 9 &&
      gb(est1080) <= 13 &&
      gb(est4k) >= 20 &&
      gb(est4k) <= 50 &&
      req1080 === Math.max(20 * GB, Math.round(est1080 * 1.5)) &&
      req4k === Math.max(40 * GB, Math.round(est4k * 1.3)) &&
      gb(req4k) >= 40 &&
      gb(req4k) <= 65,
    detail: `1080p 成片 ${fmtGb(est1080)} / 所需 ${fmtGb(req1080)}；4K 成片 ${fmtGb(est4k)} / 所需 ${fmtGb(req4k)}`,
  });

  const fullDisk = 200 * GB;
  const ok1080 = assessExportSpace({ durationMs: threeHours, presetId: '1080p', freeBytes: fullDisk, sameVolume: true });
  const lowDisk = assessExportSpace({ durationMs: threeHours, presetId: '1080p', freeBytes: 19 * GB, sameVolume: true });
  const low4k = assessExportSpace({ durationMs: threeHours, presetId: '4k30', freeBytes: 30 * GB, sameVolume: true });
  const fat32 = assessExportSpace({ durationMs: threeHours, presetId: '1080p', freeBytes: fullDisk, fsType: 'vfat', sameVolume: true });
  const crossVolume = assessExportSpace({ durationMs: threeHours, presetId: '1080p', freeBytes: fullDisk, sameVolume: false });

  rec.check({
    id: 'export-space-rules',
    ac: 'AC-17',
    name: '空间预检分级：<20GB 阻止 1080p；4K 不足阻止但可改 1080p；FAT32/跨卷阻止',
    pass:
      ok1080.allowed === true &&
      lowDisk.allowed === false &&
      /1080p 需要至少 20GB/.test(lowDisk.reasons.join('；')) &&
      low4k.allowed === false &&
      low4k.canUse1080p === true &&
      fat32.allowed === false &&
      /FAT32/.test(fat32.reasons.join('；')) &&
      crossVolume.allowed === false,
    detail: `200GB 1080p=${ok1080.allowed}；19GB 1080p=${lowDisk.allowed}（${lowDisk.reasons[0]}）；30GB 4K=${low4k.allowed} canUse1080p=${low4k.canUse1080p}；FAT32=${fat32.allowed}；跨卷=${crossVolume.allowed}`,
  });

  const t4k = estimateExportTimeMs(threeHours, '4k30');
  rec.check({
    id: 'export-4k-time-hint',
    ac: 'AC-15 / AC-19',
    name: '4K 3h 预计耗时区间（0.3–0.5× 实时 → 6–10 小时）',
    pass:
      t4k !== null &&
      t4k.minMs === 6 * 3600 * 1000 &&
      Math.abs(t4k.maxMs - 10 * 3600 * 1000) < 1000,
    detail: `min=${(t4k.minMs / 3600000).toFixed(1)}h max=${(t4k.maxMs / 3600000).toFixed(1)}h`,
  });

  // 1080p 源导 4K 的放大提示
  const project = shared.project.createEmptyProject('放大');
  const asset1080 = {
    id: 'a1080', path: '/tmp/a.mp4', fileName: 'a.mp4', kind: 'video', durationMs: 10_000,
    sizeBytes: 1, mtimeMs: 0, width: 1920, height: 1080, fps: 30, codec: 'h264',
    bitDepth: 8, hdr: false, bitrateBps: 8_000_000, hasAudio: true,
  };
  rec.check({
    id: 'export-upscale-hint',
    ac: 'AC-12 / AC-19',
    name: '1080p 源导 4K 有放大提示且不阻止',
    pass:
      shared.exportRules.hasUpscaleSource({
        ...project,
        media: [asset1080],
        videoClips: [{ id: 'c', assetId: 'a1080', sourceInMs: 0, sourceOutMs: 10_000, volume: 1, fadeInMs: 0, fadeOutMs: 0 }],
      }) === true,
    detail: 'hasUpscaleSource(1080p 源)=true；空间足够时仅提示不阻止（见 main-flows 4K 导出）',
  });
}

// ---------- AC-06 / AC-12 / AC-19：ASS 两套比例、SRT ----------
{
  const style = { fontSize: 48, color: '#FFFFFF', outlineColor: '#000000', outlineWidth: 3, position: 'bottom', backgroundBar: true };
  const subs = [
    { id: 's1', startMs: 0, endMs: 2000, text: '第一行', lang: 'zh' },
    { id: 's2', startMs: 2000, endMs: 4000, text: 'Second line', lang: 'en' },
  ];
  const ass1080 = shared.ass.buildAss(subs, style, 1920, 1080);
  const ass4k = shared.ass.buildAss(subs, style, 3840, 2160);
  // ASS 的 Style 行是逗号分隔字段（不是 key=value），按 Format 顺序取
  const styleOf = (text) => {
    const line = text.split('\n').find((item) => item.startsWith('Style: ')) ?? '';
    const f = line.replace(/^Style: /, '').split(',');
    return {
      fontSize: Number(f[2]),
      outline: Number(f[16]),
      alignment: Number(f[18]),
      marginL: Number(f[19]),
      marginV: Number(f[21]),
    };
  };
  const s1080 = styleOf(ass1080);
  const s4k = styleOf(ass4k);
  const ok =
    s1080.fontSize === 48 &&
    s4k.fontSize === 96 &&
    s1080.outline === 3 &&
    s4k.outline === 6 &&
    s1080.marginV === 60 &&
    s4k.marginV === 120 &&
    s1080.marginL === 40 &&
    s4k.marginL === 80 &&
    s1080.alignment === 2 &&
    s4k.alignment === 2 &&
    /PlayResX: 3840/.test(ass4k) &&
    /PlayResX: 1920/.test(ass1080);
  rec.check({
    id: 'ass-two-scales',
    ac: 'AC-06 / AC-12 / AC-19',
    name: 'ASS 1080p 与 4K 两套比例（字号/描边/边距 2×，位置与 PlayRes 一致）',
    pass: ok,
    detail: `1080p F=${s1080.fontSize} O=${s1080.outline} MV=${s1080.marginV} ML=${s1080.marginL}；4K F=${s4k.fontSize} O=${s4k.outline} MV=${s4k.marginV} ML=${s4k.marginL}`,
  });

  const srt = shared.srt.toSrt(subs);
  rec.check({
    id: 'srt-format',
    ac: 'AC-06 / AC-09',
    name: 'SRT：按开始时间、UTF-8 无 BOM、标准时间码、不写样式',
    pass:
      /^1\r?\n00:00:00,000 --> 00:00:02,000\r?\n第一行/.test(srt) &&
      /2\r?\n00:00:02,000 --> 00:00:04,000\r?\nSecond line/.test(srt) &&
      !/[{]/.test(srt) &&
      !srt.startsWith('\uFEFF'),
    detail: `首行=${srt.split(/\r?\n/)[1]}`,
  });
}

// ---------- AC-07 / AC-18：模型目录与状态 ----------
{
  const { MODEL_CATALOG, MODEL_TOTAL_HINT, DEFAULT_ASR_TIER, MODEL_EXCLUDED_NOTICE, resolveModelState, modelSpecById } =
    shared.models;
  const ids = MODEL_CATALOG.map((m) => m.id);
  const small = modelSpecById('asr-small');
  const ok =
    ids.join(',') === 'asr-base,asr-small,asr-medium,opus-mt-int8' &&
    DEFAULT_ASR_TIER === 'small' &&
    /350–500MB/.test(MODEL_TOTAL_HINT) &&
    /large-v3/.test(MODEL_EXCLUDED_NOTICE) &&
    /Qwen/.test(MODEL_EXCLUDED_NOTICE);
  rec.check({
    id: 'model-catalog',
    ac: 'AC-07 / AC-18',
    name: '模型目录仅 base/small/medium + Opus-MT int8，默认 small，提示 350–500MB',
    pass: ok,
    detail: `${ids.join(', ')}；默认=${DEFAULT_ASR_TIER}；提示=${MODEL_TOTAL_HINT.slice(0, 40)}…`,
  });

  const states = {
    missing: resolveModelState(small, { exists: false }).state,
    partial: resolveModelState(small, { exists: false, partialBytes: 1024 }).state,
    corruptSmall: resolveModelState(small, { exists: true, sizeBytes: 1024 }).state,
    corruptManifest: resolveModelState(small, { exists: true, sizeBytes: 300 * 1024 * 1024, manifest: { sizeBytes: 260 * 1024 * 1024, verified: true } }).state,
    ready: resolveModelState(small, { exists: true, sizeBytes: 260 * 1024 * 1024 }).state,
  };
  rec.check({
    id: 'model-states',
    ac: 'AC-07 / AC-10',
    name: '模型状态：缺失/续传/过小损坏/manifest 不一致/就绪',
    pass:
      states.missing === 'missing' &&
      states.partial === 'partial' &&
      states.corruptSmall === 'corrupt' &&
      states.corruptManifest === 'corrupt' &&
      states.ready === 'ready',
    detail: JSON.stringify(states),
  });
}

// ---------- AC-18：ASR 分块计划与耗时估算 ----------
{
  const { planAsrChunks, ASR_CHUNK_MS, ASR_CHUNK_OVERLAP_MS, estimateAsrTimeMs, importAsrSegments, mergeChunkSegments } =
    shared.asr;
  const asset = {
    id: 'a25', path: '/tmp/a25.mp4', fileName: 'a25.mp4', kind: 'video', durationMs: 25 * 60_000,
    sizeBytes: 1, mtimeMs: 0, width: 640, height: 360, fps: 5, codec: 'h264', bitDepth: 8,
    hdr: false, bitrateBps: 1_000_000, hasAudio: true,
  };
  const clip = { id: 'c25', assetId: 'a25', sourceInMs: 0, sourceOutMs: 25 * 60_000, volume: 1, fadeInMs: 0, fadeOutMs: 0 };
  const plans = planAsrChunks([clip], [asset]);
  rec.check({
    id: 'asr-chunk-plan',
    ac: 'AC-18',
    name: 'ASR 25 分钟单片段切 3 块（10 分钟/块、5 秒重叠、时间线映射）',
    pass:
      plans.length === 3 &&
      plans[0].sourceStartMs === 0 &&
      plans[0].sourceEndMs === ASR_CHUNK_MS &&
      plans[1].sourceStartMs === ASR_CHUNK_MS - ASR_CHUNK_OVERLAP_MS &&
      plans[1].overlapMs === ASR_CHUNK_OVERLAP_MS &&
      plans[2].sourceEndMs === 25 * 60_000 &&
      plans[2].timelineEndMs === 25 * 60_000,
    detail: plans.map((p) => `#${p.index} ${p.sourceStartMs}–${p.sourceEndMs} (overlap ${p.overlapMs})`).join('；'),
  });

  const estimate = estimateAsrTimeMs(180 * 60_000, 'small');
  rec.check({
    id: 'asr-estimate-180',
    ac: 'AC-18',
    name: '180 分钟 small 预计耗时提示（约 3 小时，文档 3–4.5h 区间下界）',
    pass: estimate >= 3 * 3600_000 && estimate <= 4.5 * 3600_000,
    detail: `estimateAsrTimeMs(180min, small)=${(estimate / 3600000).toFixed(1)}h；超出预估 2× 时提示切换 base`,
  });

  // 重叠区去重（沿用单测口径，这里用真实接口再核一次）
  const merged = mergeChunkSegments(plans, {
    0: [{ startMs: 595_000, endMs: 600_000, text: '重叠区内容' }],
    1: [{ startMs: 0, endMs: 5_000, text: '重叠区内容。' }],
  });
  rec.check({
    id: 'asr-overlap-dedupe',
    ac: 'AC-18',
    name: '重叠区按时间窗口 + 文本归一化去重',
    pass: merged.filter((s) => /重叠区内容/.test(s.text)).length === 1,
    detail: `合并后 ${merged.length} 段：${merged.map((s) => `${s.startMs}-${s.endMs} ${s.text}`).join('；')}`,
  });

  // 导入模式：替换/追加、1 帧最短、不重叠
  const asset10 = {
    id: 'a10', path: '/tmp/a10.mp4', fileName: 'a10.mp4', kind: 'video', durationMs: 10_000,
    sizeBytes: 1, mtimeMs: 0, width: 1920, height: 1080, fps: 30, codec: 'h264',
    bitDepth: 8, hdr: false, bitrateBps: 8_000_000, hasAudio: true,
  };
  const withSubs = {
    ...shared.project.createEmptyProject('asr'),
    media: [asset10],
    videoClips: [{ id: 'c10', assetId: 'a10', sourceInMs: 0, sourceOutMs: 10_000, volume: 1, fadeInMs: 0, fadeOutMs: 0 }],
    subtitles: [{ id: 'old', startMs: 0, endMs: 2000, text: '已有字幕', lang: 'zh' }],
  };
  const replaced = importAsrSegments(withSubs, [{ startMs: 0, endMs: 1000, text: '新字幕' }], 'replace', 'zh');
  const appended = importAsrSegments(withSubs, [{ startMs: 2000, endMs: 4000, text: '追加字幕' }], 'append', 'zh');
  rec.check({
    id: 'asr-import-modes',
    ac: 'AC-08 / AC-09',
    name: '识别结果导入：replace 覆盖、append 跳过重叠并计数',
    pass:
      replaced.ok === true &&
      replaced.project.subtitles.length === 1 &&
      replaced.project.subtitles[0].text === '新字幕' &&
      appended.ok === true &&
      appended.project.subtitles.some((s) => s.text === '已有字幕') &&
      appended.project.subtitles.some((s) => s.text === '追加字幕'),
    detail: `replace→${replaced.project?.subtitles.length} 条；append→${appended.project?.subtitles.map((s) => s.text).join('/')}（跳过 ${appended.skipped ?? 0}）`,
  });
}

// ---------- AC-04：V1 无空隙、波纹裁剪、分割与重排 ----------
{
  const { appendVideoClip, trimVideoClip, splitClipsAt, rippleDeleteClip, moveVideoClipToIndex, videoClipSpans } =
    shared.timeline;
  const asset = {
    id: 'a60', path: '/tmp/a60.mp4', fileName: 'a60.mp4', kind: 'video', durationMs: 60_000,
    sizeBytes: 1, mtimeMs: 0, width: 1920, height: 1080, fps: 30, codec: 'h264', bitDepth: 8,
    hdr: false, bitrateBps: 8_000_000, hasAudio: true,
  };
  let project = { ...shared.project.createEmptyProject('AC04'), media: [asset] };
  project = appendVideoClip(project, asset, { sourceInMs: 0, sourceOutMs: 10_000 }).project;
  project = appendVideoClip(project, asset, { sourceInMs: 10_000, sourceOutMs: 20_000 }).project;
  const before = videoClipSpans(project);

  const trimmed = trimVideoClip(project, before[0].clip.id, 'end', 2000);
  const afterTrim = videoClipSpans(trimmed.project);
  const noGap =
    afterTrim[0].endMs === afterTrim[1].startMs &&
    afterTrim[1].startMs === 8000 &&
    afterTrim[1].endMs === 18_000;

  const split = splitClipsAt(project, 5000);
  const splitSpans = videoClipSpans(split.project);
  const right = splitSpans[1];
  const splitOk =
    split.ok === true &&
    splitSpans.length === 3 &&
    right.clip.sourceInMs === 5000 &&
    splitSpans[2].clip.assetId === project.videoClips[1].assetId &&
    splitSpans[0].endMs === 5000;

  const deleted = rippleDeleteClip(split.project, { kind: 'video', id: splitSpans[0].clip.id });
  const afterDelete = videoClipSpans(deleted.project);
  const deleteOk =
    deleted.ok === true &&
    afterDelete[0].startMs === 0 &&
    afterDelete.every((span, index) => index === 0 || span.startMs === afterDelete[index - 1].endMs);

  const reordered = moveVideoClipToIndex(project, before[0].clip.id, 1);
  const reorderOk =
    reordered.ok === true &&
    reordered.project.videoClips[1].id === before[0].clip.id &&
    videoClipSpans(reordered.project).every((span, index) => index === 0 || span.startMs === videoClipSpans(reordered.project)[index - 1].endMs);

  // 裁到极限仍保留 1 帧（33ms），不会产生空隙或 0 时长片段
  const minTrim = trimVideoClip(project, before[0].clip.id, 'end', 1_000_000);
  const minDuration = shared.project.clipDurationMs(videoClipSpans(minTrim.project)[0].clip);

  rec.check({
    id: 'timeline-no-gap',
    ac: 'AC-04',
    name: 'V1 无空隙：波纹裁剪后自动前移、分割右段 sourceIn 同步、波纹删除、重排',
    pass: noGap && splitOk && deleteOk && reorderOk && minDuration >= 33,
    detail: `裁剪后片段 2 起点=${afterTrim[1].startMs}ms；分割=${splitSpans.length} 段（右段 sourceIn=${right.clip.sourceInMs}）；删除后首段起点=${afterDelete[0].startMs}ms 连续=${deleteOk}；重排=${reorderOk}；裁到极限时长=${minDuration}ms`,
  });
}

// ---------- AC-11：音量/淡入淡出与 A1 不重叠 ----------
{
  const { appendVideoClip, addAudioClip, updateClipAudio } = shared.timeline;
  const video = {
    id: 'a10v', path: '/tmp/a.mp4', fileName: 'a.mp4', kind: 'video', durationMs: 60_000,
    sizeBytes: 1, mtimeMs: 0, width: 1920, height: 1080, fps: 30, codec: 'h264', bitDepth: 8,
    hdr: false, bitrateBps: 8_000_000, hasAudio: true,
  };
  const audio = { ...video, id: 'a10a', kind: 'audio', durationMs: 20_000 };
  let project = { ...shared.project.createEmptyProject('AC11'), media: [video, audio] };
  project = appendVideoClip(project, video, { sourceInMs: 0, sourceOutMs: 10_000 }).project;
  // 10 秒片段：淡化上限 = min(5s, 一半=5s)
  const patched = updateClipAudio(project, { kind: 'video', id: project.videoClips[0].id }, {
    volume: 3,
    fadeInMs: 6000,
    fadeOutMs: 6000,
  });
  const clip = patched.project.videoClips[0];

  let a1 = addAudioClip(project, audio, 0);
  a1 = addAudioClip(a1.project, audio, 5000);
  // 第一段落 0–20s，第二段 20–40s：自由起点但不重叠（A1 不循环）
  const placements = a1.project.audioClips.map((item) => `${item.startMs}-${item.startMs + shared.project.clipDurationMs(item)}`);

  rec.check({
    id: 'audio-mix-limits',
    ac: 'AC-11',
    name: '音量 0–200%、淡化 ≤5s 且 ≤片段一半、A1 自由起点不重叠',
    pass:
      clip.volume === 2 &&
      clip.fadeInMs === 5000 &&
      clip.fadeOutMs === 5000 &&
      placements.join(',') === '0-20000,20000-40000' &&
      a1.ok === true,
    detail: `音量=${clip.volume} 淡入=${clip.fadeInMs}ms 淡出=${clip.fadeOutMs}ms；A1 片段=${placements.join(',')}`,
  });
}

// ---------- AC-18：翻译批次与续跑 ----------
{
  const { planTranslationBatches, createTranslationCheckpoint, resumeTranslation, pendingLineIndexes, applyTranslationResults, flattenCheckpointResults } =
    shared.translate;

  const plans = planTranslationBatches(450);
  rec.check({
    id: 'tr-batch-plan',
    ac: 'AC-18',
    name: '翻译 450 行切 3 批（200/200/50）',
    pass:
      plans.length === 3 &&
      plans[0].lineCount === 200 &&
      plans[1].lineCount === 200 &&
      plans[2].lineCount === 50,
    detail: plans.map((b) => `#${b.index} ${b.startLine}-${b.endLine}`).join('；'),
  });

  const subtitles = Array.from({ length: 450 }, (_, i) => ({
    id: `sub-${i}`,
    startMs: i * 1000,
    endMs: i * 1000 + 900,
    text: `Line number ${i + 1} for batch verification.`,
    lang: 'en',
  }));
  const lines = shared.translate.buildTranslationLines(subtitles);
  const checkpoint = createTranslationCheckpoint({
    jobId: 'tr-test',
    projectId: 'prj-test',
    lines,
    engine: 'opus',
    language: 'auto',
  });
  // 模拟：第 1 批完成，第 2 批部分完成、3 行失败，第 3 批未开始，随后取消
  checkpoint.batches[0].results = checkpoint.batches[0].results.map((r, i) => ({ text: `译 ${i}` }));
  checkpoint.batches[0].status = 'done';
  checkpoint.batches[1].results = checkpoint.batches[1].results.map((r, i) =>
    i % 67 === 0 ? { text: null, error: '模拟失败' } : { text: `译 ${i}` },
  );
  checkpoint.batches[1].status = 'partial';
  checkpoint.status = 'canceled';
  const resume = resumeTranslation(checkpoint);
  const pending = pendingLineIndexes(checkpoint.batches[1]);

  rec.check({
    id: 'tr-resume',
    ac: 'AC-18',
    name: '翻译续跑：从第一个未完成批继续、已完成批不重跑、失败行可重试',
    pass:
      resume.nextBatchIndex === 1 &&
      resume.completedBatches === 1 &&
      resume.doneLines === 200 + 200 - 3 &&
      resume.failedLines === 3 &&
      resume.notStartedLines === 50 &&
      resume.hasFailures === true &&
      resume.finished === false &&
      pending.length === 3,
    detail: `nextBatch=${resume.nextBatchIndex} completed=${resume.completedBatches} done=${resume.doneLines} failed=${resume.failedLines} 未开始=${resume.notStartedLines} 待重跑行=${pending.length}`,
  });

  const flat = flattenCheckpointResults(checkpoint);
  const applied = applyTranslationResults(subtitles, flat, 'keep-source');
  // 已完成批 200 行 + 部分完成批 200 行（其中 3 行失败）进入结果；未开始的第 3 批不标记失败
  rec.check({
    id: 'tr-apply',
    ac: 'AC-09 / AC-18',
    name: '译文回写：成功行写译文、失败行保留原文并标记可重试',
    pass:
      flat.length === 400 &&
      applied.translated === 397 &&
      applied.failed === 3 &&
      applied.subtitles.filter((s) => s.text.startsWith('译 ')).length === 397 &&
      applied.subtitles.filter((s) => s.text.startsWith('Line number')).length === 53 &&
      applied.subtitles.filter((s) => s.translationFailed === true).length === 3,
    detail: `结果行 ${flat.length}；已译 ${applied.translated}；失败标记 ${applied.failed}；未参与/保留原文 ${applied.unchanged + applied.failed}`,
  });
}

// ---------- 静态口径核对（AC-05 / AC-13 / AC-15） ----------
{
  const srcRoot = repoPath('src');
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  const files = walk(srcRoot);
  const lines = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8')
      .split('\n')
      .forEach((text, index) => lines.push({ file: path.relative(repoPath(), file), line: index + 1, text }));
  }

  const forbidden = [
    ['多轨/画中画', /画中画|多轨/],
    ['转场', /转场/],
    ['变速', /变速/],
    ['调色', /调色/],
    ['关键帧', /关键帧/],
    ['蒙版', /蒙版/],
    ['云同步', /云同步/],
    ['字体导入入口', /字体导入/],
    ['large ASR 档', /large-v3/],
    ['Qwen', /Qwen/],
    ['软字幕封装', /软字幕/],
    ['4K60', /4K60/],
    ['原始分辨率切换', /原始分辨率/],
    ['撤销/重做入口', /撤销|重做|undo|redo/i],
  ];
  const allowContext = /不提供|不做|无撤销|不支持|不涉及|V1\.1|不能超过|不写|不是/;
  const report = [];
  let hasEntry = false;
  for (const [label, pattern] of forbidden) {
    const hits = lines.filter((item) => pattern.test(item.text));
    const allowed = hits.filter((item) => allowContext.test(item.text));
    const suspicious = hits.filter((item) => !allowContext.test(item.text));
    if (suspicious.length > 0) hasEntry = true;
    report.push({ label, hits: hits.length, allowed: allowed.length, suspicious });
  }
  rec.check({
    id: 'scope-audit',
    ac: 'AC-13',
    name: '渲染层无禁止功能入口（命中均为“不提供/不做”等说明文案）',
    pass: !hasEntry,
    detail: report.map((r) => `${r.label}:${r.hits} 命中/${r.allowed} 说明`).join('；'),
    evidence: report.filter((r) => r.suspicious.length > 0).map((r) => ({ label: r.label, suspicious: r.suspicious })),
  });

  const uiChecks = [
    ['固定 1080p 画布提示', /固定 1080p/],
    ['预览 app-media://', /app-media:/],
    ['导出页预计成片/所需/耗时', /预计成片/],
    ['导出页 4K 临时磁盘与内存提示', /40–65GB/],
    ['长项目提示', /长项目/],
    ['任务中心', /任务中心/],
  ];
  for (const [name, pattern] of uiChecks) {
    const hit = lines.find((item) => pattern.test(item.text));
    rec.check({
      id: `ui-${name}`,
      ac: 'AC-05 / AC-12 / AC-15',
      name: `界面文案：${name}`,
      pass: Boolean(hit),
      detail: hit ? `${hit.file}:${hit.line}` : '未找到',
    });
  }

  const fileProtocol = lines.filter((item) => /['"`]file:\/\//.test(item.text));
  rec.check({
    id: 'preview-no-file-protocol',
    ac: 'AC-05 / AC-16',
    name: '渲染层不直接用 file:// 读取素材（统一 app-media://）',
    pass: fileProtocol.length === 0,
    detail: fileProtocol.length === 0 ? '未发现 file:// 素材地址' : JSON.stringify(fileProtocol.slice(0, 3)),
  });
}

rec.save();
const summary = rec.summary();
if (summary.failed > 0) process.exitCode = 1;
