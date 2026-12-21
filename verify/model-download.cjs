#!/usr/bin/env node
/**
 * M5 验收：模型下载（进度/取消/续传/校验/失败恢复）
 *
 * 官方模型下载源无法在本环境验证，这里用本地 HTTP 服务模拟同一接口：
 * 支持 Range 206、可限速以验证取消与续传、可校验 SHA-256 失败路径。
 *
 * 运行：npx electron verify/model-download.cjs --no-sandbox --disable-gpu
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { app } = require('electron');
const { ACC_DIR, DIST, Recorder, ensureDirs, waitFor, sleep } = require('./lib.cjs');

ensureDirs();
const USER_DATA = path.join(ACC_DIR, 'userdata-model');
app.setPath('userData', USER_DATA);

const MAIN = path.join(DIST, 'electron', 'main');
const models = require(path.join(MAIN, 'models.js'));
const taskCenter = require(path.join(MAIN, 'task-center.js'));

const rec = new Recorder('model');
const MODEL_BYTES = 60 * 1024 * 1024;
const FILE_NAME = 'ggml-small-q5_1.bin';
const RANGE_LOG = [];

/** 模拟下载源：同一路径支持 Range，slow 模式限速便于取消 */
function startServer() {
  const chunk = 512 * 1024;
  let mode = 'fast';
  const server = http.createServer((req, res) => {
    if (req.url !== `/${FILE_NAME}`) {
      res.writeHead(404).end();
      return;
    }
    const range = req.headers.range ?? '';
    let start = 0;
    let end = MODEL_BYTES - 1;
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (match) {
      start = Number(match[1]);
      if (start >= MODEL_BYTES) {
        res.writeHead(416, { 'Content-Range': `bytes */${MODEL_BYTES}` }).end();
        return;
      }
      end = match[2] ? Math.min(Number(match[2]), MODEL_BYTES - 1) : MODEL_BYTES - 1;
      RANGE_LOG.push({ range, start, end });
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${MODEL_BYTES}`,
        'Accept-Ranges': 'bytes',
      });
    } else {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': MODEL_BYTES,
        'Accept-Ranges': 'bytes',
      });
    }

    let offset = start;
    const pump = () => {
      if (offset > end || res.destroyed) return;
      const size = Math.min(chunk, end - offset + 1);
      const buffer = Buffer.alloc(size, 0x5a);
      offset += size;
      res.write(buffer);
      if (offset > end) {
        res.end();
        return;
      }
      setTimeout(pump, mode === 'slow' ? 120 : 0);
    };
    pump();
  });
  return {
    server,
    setMode(value) {
      mode = value;
    },
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
  };
}

async function main() {
  taskCenter.initializeTaskCenter();
  const remote = startServer();
  const port = await remote.listen();
  const base = `http://127.0.0.1:${port}/`;
  const modelFile = path.join(USER_DATA, 'models', FILE_NAME);

  // 1) 未配置下载源时的可读错误
  delete process.env.QINGJIAN_MODEL_BASE_URL;
  let noSource = '';
  try {
    await models.downloadModel('asr-small');
  } catch (error) {
    noSource = String(error.message ?? error);
  }
  rec.check({
    id: 'model-no-source',
    ac: 'AC-10',
    name: '未配置下载源：给出可读提示（不静默失败）',
    pass: /未配置模型下载源/.test(noSource) && /导入本地模型|演示引擎/.test(noSource),
    detail: noSource.slice(0, 120),
  });

  process.env.QINGJIAN_MODEL_BASE_URL = base;

  // 2) 完整下载：进度事件 + 体积/SHA 记录 + 就绪
  const events = [];
  const off = models.subscribeModelEvents((event) => events.push(event));
  await models.downloadModel('asr-small');
  const info = await models.modelInfo('asr-small');
  const progressEvents = events.filter((event) => event.state === 'downloading');
  rec.check({
    id: 'model-download-full',
    ac: 'AC-07 / AC-10',
    name: '模型下载：进度事件、体积校验、manifest 记录、状态就绪',
    pass:
      fs.existsSync(modelFile) &&
      fs.statSync(modelFile).size === MODEL_BYTES &&
      info?.state === 'ready' &&
      info.sizeBytes === MODEL_BYTES &&
      progressEvents.length > 0 &&
      events.some((event) => event.state === 'ready'),
    detail: `文件 ${(fs.statSync(modelFile).size / 1024 / 1024).toFixed(0)}MB；状态=${info?.state}；进度事件 ${progressEvents.length} 条；最终事件=${events[events.length - 1]?.state}`,
  });
  off();

  // 3) 取消 + 续传（.part 保留，Range 从断点继续）
  await models.deleteModel('asr-small');
  remote.setMode('slow');
  RANGE_LOG.length = 0;
  const cancelPromise = models.downloadModel('asr-small');
  await waitFor(() => {
    const part = `${modelFile}.part`;
    return fs.existsSync(part) && fs.statSync(part).size > 2 * 1024 * 1024;
  }, 60_000, '.part 写入 2MB', 50);
  const partBefore = fs.statSync(`${modelFile}.part`).size;
  models.cancelModelDownload('asr-small');
  await cancelPromise;
  const partialInfo = await models.modelInfo('asr-small');

  remote.setMode('fast');
  await models.downloadModel('asr-small');
  const resumedInfo = await models.modelInfo('asr-small');
  const resumedRange = RANGE_LOG.find((item) => item.start > 0);

  rec.check({
    id: 'model-cancel-resume',
    ac: 'AC-07 / AC-10 / AC-18',
    name: '模型下载取消保留 .part，再次下载按 Range 从断点续传',
    pass:
      partialInfo?.state === 'partial' &&
      partialInfo.partialBytes === partBefore &&
      Boolean(resumedRange) &&
      resumedInfo?.state === 'ready' &&
      fs.statSync(modelFile).size === MODEL_BYTES,
    detail: `取消前 .part=${(partBefore / 1024 / 1024).toFixed(1)}MB 状态=${partialInfo?.state}；续传 Range=${resumedRange?.range ?? '未记录'}；完成后=${resumedInfo?.state}`,
  });

  // 4) SHA-256 校验失败：可读错误、保留 .part、不误标记就绪
  await models.deleteModel('asr-small');
  process.env.QINGJIAN_MODEL_SHA256_ASR_SMALL = 'deadbeef';
  let shaError = '';
  try {
    await models.downloadModel('asr-small');
  } catch (error) {
    shaError = String(error.message ?? error);
  }
  const afterSha = await models.modelInfo('asr-small');
  const partKept = fs.existsSync(`${modelFile}.part`);
  delete process.env.QINGJIAN_MODEL_SHA256_ASR_SMALL;

  // 已有完整 .part 时续传：服务端 416 → 直接校验改名
  await models.downloadModel('asr-small');
  const recovered = await models.modelInfo('asr-small');

  rec.check({
    id: 'model-corrupt-recover',
    ac: 'AC-10',
    name: 'SHA-256 校验失败可读提示并保留 .part，修正后可恢复为就绪',
    pass:
      /SHA-256 校验失败/.test(shaError) &&
      afterSha?.state === 'partial' &&
      afterSha.partialBytes === MODEL_BYTES &&
      partKept &&
      recovered?.state === 'ready',
    detail: `错误=${shaError.slice(0, 60)}；失败后状态=${afterSha?.state}（.part ${(afterSha.partialBytes / 1024 / 1024).toFixed(0)}MB，保留=${partKept}）；恢复后=${recovered?.state}`,
  });

  // 5) 体积不一致视为损坏，可删除重下
  fs.truncateSync(modelFile, 1024);
  const corrupt = await models.modelInfo('asr-small');
  await models.deleteModel('asr-small');
  const deleted = await models.modelInfo('asr-small');
  rec.check({
    id: 'model-corrupt-state',
    ac: 'AC-07 / AC-10',
    name: '模型文件被截断时标记损坏，删除后回到缺失',
    pass: corrupt?.state === 'corrupt' && deleted?.state === 'missing',
    detail: `截断后=${corrupt?.state}（${corrupt?.message}）；删除后=${deleted?.state}`,
  });

  // 6) 任务中心记录模型下载
  const tasks = taskCenter.listTasks().filter((item) => item.kind === 'model-download');
  rec.check({
    id: 'model-task-center',
    ac: 'AC-18',
    name: '任务中心记录模型下载阶段/体积/取消说明',
    pass: tasks.length > 0 && tasks.every((item) => item.stage !== undefined),
    detail: tasks.map((item) => `${item.state} ${item.stage} ${item.detail}`).join(' | '),
  });

  remote.server.close();
  rec.save({ rangeRequests: RANGE_LOG, modelFile });
  app.exit(rec.summary().failed > 0 ? 1 : 0);
}

app.whenReady().then(main).catch((error) => {
  console.error('模型下载验收异常', error);
  app.exit(1);
});
