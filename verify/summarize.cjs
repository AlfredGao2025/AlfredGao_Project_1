// 汇总各验收脚本的结果，生成 verify/acceptance-results.json
// 用法：node verify/summarize.cjs
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const ACC_DIR = process.env.QJ_ACC_DIR || '/tmp/qj-acc';
const RESULT_DIR = path.join(ACC_DIR, 'results');
const OUT = path.join(REPO, 'verify', 'acceptance-results.json');

/** 各类验收覆盖的 AC（用于完整性核对；来自 02 §3 AC-01~19） */
const AC_IDS = Array.from({ length: 19 }, (_, index) => `AC-${String(index + 1).padStart(2, '0')}`);

/** 非脚本证据（单测/静态核对/真实模型历史实测），明确标注来源，不与本次实测混淆 */
const MANUAL_EVIDENCE = [
  {
    ac: ['AC-04'],
    kind: '单元测试',
    detail: 'tests/timeline.test.ts 覆盖 V1 无空隙、波纹裁剪、分割 sourceIn 同步、重排、波纹删除、最短 1 帧；npm run test 11 文件 116 用例全部通过',
  },
  {
    ac: ['AC-11'],
    kind: '单元测试 + 导出实测',
    detail: 'tests/timeline.test.ts 覆盖 0–200% 音量、≤5s 且 ≤片段一半的淡入淡出、A1 不重叠；1080p 导出成片 AAC 48kHz 双声道（本次实测）',
  },
  {
    ac: ['AC-01', 'AC-13'],
    kind: '静态核对',
    detail: '渲染层检索“撤销/重做/画中画/转场/变速/调色/关键帧/蒙版/云同步/字体导入/large-v3/Qwen/软字幕/4K60/原始分辨率”，命中均为“不提供/不做”说明文案，无功能入口',
  },
  {
    ac: ['AC-14'],
    kind: '真实模型历史实测（README）',
    detail: 'whisper.cpp base 10 分钟 51.2s（应用内，WER 未测）；Opus-MT int8 200 行约 5s（含进程启动）；本次 4K 高复杂度源 0.40× 实时、1080p 4.10× 实时',
  },
  {
    ac: ['AC-09'],
    kind: '真实模型历史实测（README）',
    detail: 'Opus-MT int8 英→中 200 行实测与人工审阅（可读草稿级）；日→中未测',
  },
];

const suites = fs.existsSync(RESULT_DIR)
  ? fs
      .readdirSync(RESULT_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(fs.readFileSync(path.join(RESULT_DIR, name), 'utf8')))
  : [];

const cases = suites.flatMap((suite) =>
  suite.cases.map((item) => ({ suite: suite.suite, ...item })),
);

const acOf = (item) =>
  String(item.ac ?? '')
    .split('/')
    .map((part) => part.trim())
    .filter((part) => AC_IDS.includes(part));

const perAc = Object.fromEntries(AC_IDS.map((id) => [id, { passed: 0, failed: 0, blocked: 0, suites: new Set() }]));
for (const item of cases) {
  for (const id of acOf(item)) {
    if (item.blocked) perAc[id].blocked += 1;
    else if (item.pass) perAc[id].passed += 1;
    else perAc[id].failed += 1;
    perAc[id].suites.add(item.suite);
  }
}
for (const entry of MANUAL_EVIDENCE) {
  for (const id of entry.ac) perAc[id].suites.add(entry.kind);
}

const coverage = Object.fromEntries(
  AC_IDS.map((id) => {
    const stat = perAc[id];
    const verdict =
      stat.failed > 0 ? '失败' : stat.passed > 0 ? (stat.blocked > 0 ? '通过（含未验证子项）' : '通过') : '无自动用例';
    return [
      id,
      {
        verdict,
        passed: stat.passed,
        failed: stat.failed,
        blocked: stat.blocked,
        evidenceSources: [...stat.suites],
      },
    ];
  }),
);

/** 本环境无法验证的项（不替代结果，只写条件与步骤） */
const unverified = [
  {
    item: 'Windows 实机（AC-01~19 全量回归、taskkill /T /F 取消、NSIS 安装包、盘符/中文路径/跨卷检查）',
    reason: '当前为 Linux 无 GUI 环境，无法运行 Windows 专属分支与安装包',
    conditions: ['Windows 10/11 x64 实机（CPU 4 核以上、16GB 内存、≥100GB 空闲）', 'Node ≥20.19 + npm 10', 'ffmpeg/ffprobe 在 PATH 或 resources/bin'],
    steps: [
      'npm ci && npm run build && npm run test',
      'npm run dist 生成 NSIS 安装包，安装后启动',
      '导入含中文与空格的路径素材，执行导出 → 任务中心取消，确认任务管理器无 ffmpeg 子进程残留、.part 已清理（taskkill /T /F 分支）',
      '用 PowerShell Get-CimInstance 检查 FAT32/网络盘导出被阻止的提示',
      '按 docs 02 §3 逐条走 AC-01~AC-19',
    ],
  },
  {
    item: 'macOS 实机（DMG、未签名首次打开、Noto Sans SC 回退、磁盘卷检查）',
    reason: '无 macOS 设备',
    conditions: ['macOS 12+（Apple Silicon 与 Intel 各一台更佳）', 'Node ≥20.19', 'ffmpeg/ffprobe 通过 Homebrew 安装'],
    steps: [
      'npm ci && npm run build && npm run dist 生成 DMG',
      '未签名场景右键“打开”绕过 Gatekeeper；确认不请求签名/公证',
      '删除系统中文字体后验证设置页字体回退提示与烧录阻止提示',
      '在 exFAT/FAT32 移动盘上重复导出预检与取消清理用例',
    ],
  },
  {
    item: '官方模型下载源（真实 ggml/Opus-MT 下载、断点续传、SHA-256）',
    reason: '仓库与文档未提供官方下载地址与 POC-03 manifest，本环境仅用本地 HTTP 源验证同一代码路径',
    conditions: ['可访问的模型下载源（或镜像）', '官方 manifest 中每个文件的 SHA-256 与体积'],
    steps: [
      '设置 QINGJIAN_MODEL_BASE_URL 指向下载源',
      '设置 QINGJIAN_MODEL_SHA256_ASR_SMALL 等期望值',
      '设置页下载 small 与 Opus-MT，中途取消再继续，核对 .part 续传与最终 SHA-256',
      '断网后确认识别/翻译可用（模型已就绪），未下载时提示联网',
    ],
  },
  {
    item: '预览播放流畅度（1080p/4K 降采样/预览副本 ≥20fps）与 seek P95（普通 GOP ≤1.5s、长 GOP ≤3s）',
    reason: '无显示服务器（Xvfb 缺失），无法真实渲染视频与逐帧播放；本次仅验证 app-media Range、poster/去抖代码路径与预览副本生成',
    conditions: ['带 GPU 或纯 CPU 的桌面环境（Windows/macOS/Linux 桌面）', '真实 4K 与长 GOP 素材'],
    steps: [
      '导入 4K H.264、4K H.265 8bit、长 GOP 素材，播放 1 分钟并用控制台 [perf] seek 日志统计 P95',
      '连续拖动时间线 50 次，记录“定位中”出现与 poster 占位',
      '在设置页删除预览副本后重进编辑器，确认提示重建且不回退原片',
    ],
  },
  {
    item: '中/日 真实 ASR 与 日→中 真实翻译',
    reason: '本环境仅有历史英→中/英识别实测数据，无日/中模型与语料',
    conditions: ['whisper.cpp 支持 zh/ja 的模型（small/medium）', 'Opus-MT ja→zh int8 模型与 runner'],
    steps: [
      '按 README 设置 QINGJIAN_WHISPER/QINGJIAN_OPUS_RUNNER 与模型',
      '各准备 5 分钟中/日语音，分别用 auto 与手动指定语言识别，记录耗时与抽样准确率',
      '日→中翻译 200 行，人工审阅并记录失败行',
    ],
  },
  {
    item: '真实 180 分钟项目导出与 3 小时 4K 实测',
    reason: '3h 4K 预计 6–10 小时且需 40–65GB 临时空间，超出本次验收时长；已按 60s/30s 短片实测倍率与同码率换算（见 main 套件）',
    conditions: ['空闲 ≥80GB 的本地盘', '可连续运行 8 小时以上的机器'],
    steps: [
      '构造 180 分钟时间线（≥2 段真实素材），1080p 与 4K 各导出一次',
      '记录 wall time、.part 峰值、ffmpeg RSS、成片体积，与本次换算值比对',
      '导出中取消一次，确认 .part/ASS 清理与账本清空',
    ],
  },
];

const payload = {
  generatedAt: new Date().toISOString(),
  environment: suites[0]?.env ?? null,
  summary: {
    suites: suites.map((suite) => ({ suite: suite.suite, ...suite.summary })),
    totalCases: cases.length,
    passed: cases.filter((item) => item.pass === true).length,
    failed: cases.filter((item) => item.pass === false).length,
    blocked: cases.filter((item) => item.blocked).length,
  },
  coverage,
  manualEvidence: MANUAL_EVIDENCE,
  unverified,
  cases,
};

fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

console.log('AC 覆盖情况：');
for (const id of AC_IDS) {
  const item = coverage[id];
  console.log(
    `${id} ${item.verdict.padEnd(10, ' ')} 通过 ${item.passed} / 失败 ${item.failed} / 未验证 ${item.blocked}  来源：${item.evidenceSources.join('、')}`,
  );
}
const noCase = AC_IDS.filter((id) => coverage[id].verdict === '无自动用例');
if (noCase.length > 0) console.log(`未被任何用例覆盖：${noCase.join(', ')}`);
console.log(`汇总写入 ${OUT}`);
