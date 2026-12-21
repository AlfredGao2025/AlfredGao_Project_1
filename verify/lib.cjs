// M5 验收脚本公共函数（Node CJS，供 pure/main/asr/translate/model 各脚本复用）
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const ACC_DIR = process.env.QJ_ACC_DIR || '/tmp/qj-acc';
const MEDIA_DIR = path.join(ACC_DIR, 'media');
const OUT_DIR = path.join(ACC_DIR, 'out');
const RESULT_DIR = path.join(ACC_DIR, 'results');
const DIST = path.join(REPO, 'dist-electron');

function ensureDirs() {
  for (const dir of [MEDIA_DIR, OUT_DIR, RESULT_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** 真实 ffprobe 输出（验收不依赖文件名推断） */
function ffprobeJson(file) {
  const raw = execFileSync(
    process.env.QINGJIAN_FFPROBE || 'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(raw);
}

/** 成片规格核对用的关键字段 */
function ffprobeSummary(file) {
  const json = ffprobeJson(file);
  const video = (json.streams || []).find((s) => s.codec_type === 'video');
  const audio = (json.streams || []).find((s) => s.codec_type === 'audio');
  const rate = String(video?.avg_frame_rate || '0/1').split('/').map(Number);
  return {
    durationMs: Math.round(Number(json.format?.duration || 0) * 1000),
    width: video?.width,
    height: video?.height,
    codec: video?.codec_name,
    pixFmt: video?.pix_fmt,
    fps: rate[1] ? rate[0] / rate[1] : 0,
    audioCodec: audio?.codec_name,
    audioRate: Number(audio?.sample_rate || 0),
    audioChannels: audio?.channels,
    sizeBytes: Number(json.format?.size || 0),
  };
}

function readRssKb(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = /VmRSS:\s+(\d+) kB/.exec(status);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

/** 所有 ffmpeg 进程的 RSS 合计（KB）与进程数 */
function ffmpegRssKb() {
  let total = 0;
  let count = 0;
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const comm = fs.readFileSync(`/proc/${name}/comm`, 'utf8').trim();
      if (!comm.includes('ffmpeg')) continue;
      total += readRssKb(Number(name));
      count += 1;
    } catch {
      // 进程已退出
    }
  }
  return { totalKb: total, count };
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function waitFor(predicate, timeoutMs, label, interval = 100) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        clearInterval(timer);
        reject(error);
        return;
      }
      if (value) {
        clearInterval(timer);
        resolve(value);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`等待超时：${label}`));
      }
    }, interval);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Recorder {
  constructor(suite) {
    this.suite = suite;
    this.cases = [];
    this.startedAt = new Date().toISOString();
  }

  /** 记录一条验收点；detail 为可复核的实测值/证据 */
  check({ id, ac, name, pass, detail, evidence }) {
    const item = { id, ac, name, pass: Boolean(pass), detail, evidence };
    this.cases.push(item);
    const flag = item.pass ? 'PASS' : 'FAIL';
    console.log(`[${flag}] ${ac || ''} ${id} ${name}${detail ? ` — ${detail}` : ''}`);
    return item;
  }

  /** 记录无法在本环境验证的项（不当作通过） */
  blocked({ id, ac, name, reason, steps }) {
    const item = { id, ac, name, pass: null, blocked: true, reason, steps };
    this.cases.push(item);
    console.log(`[BLOCKED] ${ac || ''} ${id} ${name} — ${reason}`);
    return item;
  }

  summary() {
    const passed = this.cases.filter((c) => c.pass === true).length;
    const failed = this.cases.filter((c) => c.pass === false).length;
    const blocked = this.cases.filter((c) => c.blocked).length;
    return { total: this.cases.length, passed, failed, blocked };
  }

  save(extra = {}) {
    ensureDirs();
    const payload = {
      suite: this.suite,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      env: {
        platform: `${process.platform} ${process.arch}`,
        node: process.version,
        electron: process.versions.electron || null,
        cpus: require('node:os').cpus().length,
        totalMemBytes: require('node:os').totalmem(),
        ffmpeg: execFileSync(process.env.QINGJIAN_FFMPEG || 'ffmpeg', ['-version'], {
          encoding: 'utf8',
        })
          .split('\n')[0]
          .trim(),
      },
      summary: this.summary(),
      cases: this.cases,
      ...extra,
    };
    const file = path.join(RESULT_DIR, `${this.suite}.json`);
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`结果已写入 ${file}：${JSON.stringify(payload.summary)}`);
    return payload;
  }
}

module.exports = {
  REPO,
  ACC_DIR,
  MEDIA_DIR,
  OUT_DIR,
  RESULT_DIR,
  DIST,
  ensureDirs,
  ffprobeJson,
  ffprobeSummary,
  readRssKb,
  ffmpegRssKb,
  fileSize,
  waitFor,
  sleep,
  Recorder,
};
