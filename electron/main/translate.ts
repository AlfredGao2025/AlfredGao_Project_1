import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import {
  buildTranslationLines,
  createTranslationCheckpoint,
  demoTranslateText,
  estimateTranslationTimeMs,
  flattenCheckpointResults,
  pendingLineIndexes,
  resolveTranslationSource,
  resumeTranslation,
  translationSignature,
  type TranslationBatchState,
  type TranslationCheckpoint,
  type TranslationLine,
} from '../../shared/translate';
import type {
  RetranslateSubtitleRequest,
  RetranslateSubtitleResult,
  TranslationEngineId,
  TranslationProgressEvent,
  TranslationResult,
  TranslationRuntimeStatus,
  TranslationStartRequest,
  TranslationStartResult,
} from '../../shared/ipc';
import { createId } from '../../shared/project';
import { isModelReady, isOpusAvailable, modelFilePath, opusRunnerCommand } from './models';
import { modelSpecById, opusSpecByLang } from '../../shared/models';
import { claimTask, releaseTask } from './task-gate';
import { killProcessTree, longTaskSpawnOptions } from './process-tree';

/**
 * 本地翻译任务（ASR-04 / TR-01~05）
 *
 * 实现要点：
 * - 仅翻译已有原文字幕；中→中跳过，目标语言固定中文。
 * - 每 200 行/批写 tr-job.json；失败或取消从第一个未完成批继续，已完成批不重跑。
 * - 单行失败保留原文并标记，支持完成后仅重试失败行。
 * - 真实引擎为 Opus-MT int8：按行语言选 en→zh 或 ja→zh 模型（安装包内置 runner + 模型）；
 *   不可用时由调用方显式允许的演示引擎替代，结果明确标注“[演示]”。
 */

interface ActiveTranslationJob {
  id: string;
  projectId: string;
  engine: TranslationEngineId;
  checkpoint: TranslationCheckpoint;
  lines: TranslationLine[];
  canceled: boolean;
  child: ChildProcess | null;
  startedAt: number;
}

const listeners = new Set<(event: TranslationProgressEvent) => void>();
let activeJob: ActiveTranslationJob | null = null;
let lastEvent: TranslationProgressEvent | null = null;

export function subscribeTranslationEvents(callback: (event: TranslationProgressEvent) => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function emit(event: TranslationProgressEvent): void {
  lastEvent = event;
  for (const listener of listeners) listener(event);
}

function safeSegment(value: string): string {
  return value.replace(/[^\w.-]/g, '_').slice(0, 80) || 'project';
}

function jobDirOf(projectId: string): string {
  return join(app.getPath('userData'), 'cache', 'translate', safeSegment(projectId));
}

function checkpointPathOf(projectId: string): string {
  return join(jobDirOf(projectId), 'tr-job.json');
}

async function readCheckpoint(projectId: string): Promise<TranslationCheckpoint | null> {
  try {
    const raw = await readFile(checkpointPathOf(projectId), 'utf8');
    const parsed = JSON.parse(raw) as TranslationCheckpoint;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.batches) || !Array.isArray(parsed.lineIds)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function saveCheckpoint(checkpoint: TranslationCheckpoint): Promise<void> {
  checkpoint.updatedAt = new Date().toISOString();
  await mkdir(jobDirOf(checkpoint.projectId), { recursive: true });
  const target = checkpointPathOf(checkpoint.projectId);
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
  await rename(temp, target);
}

function toTranslationResult(checkpoint: TranslationCheckpoint): TranslationResult {
  const resume = resumeTranslation(checkpoint);
  return {
    jobId: checkpoint.jobId,
    projectId: checkpoint.projectId,
    engine: (checkpoint.engine === 'opus' ? 'opus' : 'demo') as TranslationEngineId,
    sourceLanguage: checkpoint.language,
    targetLanguage: 'zh',
    status: checkpoint.status,
    lines: flattenCheckpointResults(checkpoint),
    lineCount: checkpoint.totalLines,
    failedCount: resume.failedLines,
    batchCount: checkpoint.batches.length,
    completedBatches: checkpoint.batches.filter((batch) => batch.status === 'done').length,
    updatedAt: checkpoint.updatedAt,
    error: checkpoint.error,
  };
}

export async function getTranslationStatus(projectId: string): Promise<TranslationRuntimeStatus> {
  const checkpoint = await readCheckpoint(projectId);
  const active = activeJob?.projectId === projectId;
  return {
    active,
    lastEvent: lastEvent && (active || lastEvent.jobId === checkpoint?.jobId) ? lastEvent : null,
    checkpoint: checkpoint ? toTranslationResult(checkpoint) : null,
  };
}

export async function getTranslationResult(projectId: string): Promise<TranslationResult | null> {
  const checkpoint = await readCheckpoint(projectId);
  return checkpoint ? toTranslationResult(checkpoint) : null;
}

export async function clearTranslationCheckpoint(projectId: string): Promise<void> {
  if (activeJob?.projectId === projectId) {
    throw new Error('翻译任务正在运行，请先取消或等待完成');
  }
  await rm(jobDirOf(projectId), { force: true, recursive: true });
}

// ---------- 引擎 ----------

/** 演示引擎：逐行替换内置语料；含 [[FAIL]] 的行故意失败，用于验证部分失败与重试 */
async function runDemoBatch(job: ActiveTranslationJob, batch: TranslationBatchState): Promise<void> {
  const delay = Math.max(0, Number(process.env.QINGJIAN_TRANSLATE_DEMO_DELAY_MS ?? 150));
  if (delay > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delay);
    });
  }
  if (job.canceled) return;

  for (const offset of pendingLineIndexes(batch)) {
    if (job.canceled) break;
    const line = job.lines[batch.startLine + offset];
    if (!line) continue;
    try {
      if (/\[\[FAIL\]\]/i.test(line.text)) throw new Error('演示引擎：命中失败标记 [[FAIL]]');
      batch.results[offset] = { text: demoTranslateText(line.text, line.lang) };
    } catch (error: unknown) {
      batch.results[offset] = {
        text: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  batch.status = batch.results.every((item) => item.text)
    ? 'done'
    : batch.results.some((item) => item.text)
      ? 'partial'
      : 'failed';
}

interface OpusOutput {
  lines?: unknown;
  translations?: unknown;
}

interface OpusChildHolder {
  child: ChildProcess | null;
  canceled: boolean;
}

/** 调用外部 Opus-MT runner：输入一批文本，校验输出行数一致（逐行/小批推理） */
async function runOpusTexts(input: {
  texts: string[];
  sourceLang: string;
  /** 翻译模型 id（en→zh / ja→zh 各自一个内置模型） */
  modelId: string;
  dir: string;
  prefix: string;
  holder: OpusChildHolder;
}): Promise<string[]> {
  const runner = opusRunnerCommand();
  const { texts, sourceLang, modelId, dir, prefix, holder } = input;
  const model = modelFilePath(modelId);
  if (!runner) {
    throw new Error('未找到 Opus-MT 运行时（安装包内置 runner 缺失，可用 QINGJIAN_OPUS_RUNNER 指定外部 runner）');
  }
  const spec = modelSpecById(modelId);
  if (!model) throw new Error(`未找到翻译模型文件（${spec?.fileName ?? modelId}）`);

  // runner 只认 en / ja 两条语言对；auto 归到 en（内置模型按英文分行显示）
  const pair = sourceLang === 'ja' ? 'ja' : 'en';
  const inPath = join(dir, `${prefix}-in.json`);
  const outPath = join(dir, `${prefix}-out.json`);

  await mkdir(dir, { recursive: true });
  await writeFile(
    inPath,
    `${JSON.stringify({ model, source: sourceLang, target: 'zh', lines: texts }, null, 2)}\n`,
    'utf8',
  );
  await rm(outPath, { force: true });

  try {
    await new Promise<void>((resolve, reject) => {
      const args = ['--model', model, '--input', inPath, '--output', outPath, '--target', 'zh', '--source', pair];
      const child = spawn(runner.command, [...runner.prefixArgs, ...args], longTaskSpawnOptions());
      holder.child = child;
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-600);
      });
      child.on('error', (error) => {
        holder.child = null;
        reject(new Error(`无法启动 Opus-MT 运行时：${String(error)}`));
      });
      child.on('close', (code) => {
        holder.child = null;
        if (holder.canceled) {
          resolve();
          return;
        }
        if (code !== 0) {
          reject(new Error(`Opus-MT 翻译失败（退出码 ${code ?? 'null'}）：${stderr.trim().slice(-300)}`));
          return;
        }
        resolve();
      });
    });

    if (holder.canceled) return [];
    const raw = await readFile(outPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    const candidate = Array.isArray(parsed)
      ? parsed
      : ((parsed as OpusOutput).lines ?? (parsed as OpusOutput).translations);
    if (!Array.isArray(candidate) || candidate.length !== texts.length) {
      throw new Error(`Opus-MT 输出行数不一致（期望 ${texts.length}，实际 ${
        Array.isArray(candidate) ? candidate.length : 0
      }）`);
    }
    return candidate.map((item) => String(item ?? '').trim());
  } finally {
    await rm(inPath, { force: true });
    await rm(outPath, { force: true });
  }
}

/**
 * 选择真实引擎：语言 → 模型（ja 用日→中，其余用英→中）
 * 返回 demo 时 reason 说明缺什么，调用方在未允许演示时直接报错。
 */
async function resolveOpusEngine(language: string): Promise<{ engine: TranslationEngineId; reason: string }> {
  if (!(await isOpusAvailable())) {
    return {
      engine: 'demo',
      reason: '未检测到 Opus-MT 运行时（安装包内置 runner 缺失，可用 QINGJIAN_OPUS_RUNNER 指定外部 runner）',
    };
  }
  const spec = opusSpecByLang(language);
  if (!(await isModelReady(spec.id))) {
    return { engine: 'demo', reason: `${spec.label} 模型未就绪（${spec.fileName}，请在设置 → 本地模型中下载、导入或恢复内置）` };
  }
  return { engine: 'opus', reason: '' };
}

/** 真实 Opus-MT 运行时适配：按行语言分组调用（一批内可能混有英/日），保持行数对齐 */
async function runOpusBatch(
  job: ActiveTranslationJob,
  batch: TranslationBatchState,
): Promise<string[]> {
  const slice = job.lines.slice(batch.startLine, batch.endLine);
  const results = new Array<string>(slice.length).fill('');
  const groups = new Map<string, number[]>();
  slice.forEach((line, index) => {
    const modelId = opusSpecByLang(line.lang).id;
    const indexes = groups.get(modelId) ?? [];
    indexes.push(index);
    groups.set(modelId, indexes);
  });

  for (const [modelId, indexes] of groups) {
    const spec = modelSpecById(modelId);
    const sourceLang = modelId.includes('ja') ? 'ja' : 'en';
    if (!(await isModelReady(modelId))) {
      throw new Error(
        `${spec?.label ?? modelId} 模型未就绪（${spec?.fileName ?? modelId}），请在设置 → 本地模型中下载、导入或恢复内置`,
      );
    }
    const outputs = await runOpusTexts({
      texts: indexes.map((index) => slice[index].text),
      sourceLang,
      modelId,
      dir: jobDirOf(job.projectId),
      prefix: `batch-${String(batch.index).padStart(4, '0')}-${sourceLang}`,
      holder: job,
    });
    indexes.forEach((index, offset) => {
      results[index] = outputs[offset] ?? '';
    });
  }
  return results;
}

// ---------- 任务主流程 ----------

function progressOf(job: ActiveTranslationJob): number {
  const resume = resumeTranslation(job.checkpoint);
  if (job.checkpoint.totalLines === 0) return 0;
  return Math.min(99, Math.round((resume.doneLines / job.checkpoint.totalLines) * 100));
}

function emitProgress(
  job: ActiveTranslationJob,
  stage: TranslationProgressEvent['stage'],
  batch: TranslationBatchState,
  extra: { message?: string; done?: boolean; canceled?: boolean; error?: string } = {},
): void {
  const resume = resumeTranslation(job.checkpoint);
  const elapsed = Date.now() - job.startedAt;
  const estimate = estimateTranslationTimeMs(job.checkpoint.totalLines);
  const speed = elapsed > 0 ? resume.doneLines / (elapsed / 1000) : undefined;
  const etaMs =
    speed && speed > 0
      ? Math.max(0, Math.round(((job.checkpoint.totalLines - resume.doneLines) / speed) * 1000))
      : Math.max(0, estimate - elapsed);
  emit({
    jobId: job.id,
    stage,
    progress: extra.done && !extra.canceled && !extra.error ? 100 : progressOf(job),
    batchIndex: batch.index + 1,
    batchCount: job.checkpoint.batches.length,
    lineCount: job.checkpoint.totalLines,
    doneLines: resume.doneLines,
    failedLines: resume.failedLines,
    notStartedLines: resume.notStartedLines,
    etaMs: job.engine === 'demo' ? null : etaMs,
    speed: job.engine === 'demo' ? undefined : speed,
    elapsedMs: elapsed,
    engine: job.engine,
    message: extra.message,
    done: extra.done,
    canceled: extra.canceled,
    error: extra.error,
  });
}

function settleJob(job: ActiveTranslationJob): void {
  if (activeJob?.id === job.id) activeJob = null;
  releaseTask('translate', job.id);
}

async function runJob(job: ActiveTranslationJob): Promise<void> {
  const { checkpoint } = job;

  try {
    for (const batch of checkpoint.batches) {
      if (job.canceled) break;
      if (batch.status === 'done') continue;
      if (pendingLineIndexes(batch).length === 0) {
        batch.status = 'done';
        continue;
      }

      emitProgress(job, 'translating', batch, {
        message:
          job.engine === 'demo'
            ? `演示翻译：第 ${batch.index + 1}/${checkpoint.batches.length} 批`
            : `本地翻译：第 ${batch.index + 1}/${checkpoint.batches.length} 批`,
      });

      if (job.engine === 'opus') {
        try {
          const translations = await runOpusBatch(job, batch);
          if (!job.canceled) {
            batch.results = translations.map((text) => ({ text: text.length > 0 ? text : null }));
            batch.status = batch.results.every((item) => item.text) ? 'done' : 'partial';
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          for (const offset of pendingLineIndexes(batch)) {
            batch.results[offset] = { text: null, error: message };
          }
          batch.status = 'failed';
        }
      } else {
        await runDemoBatch(job, batch);
      }

      // 取消时也保存当前批已完成的部分，避免丢失已完成行
      await saveCheckpoint(checkpoint);
      if (job.canceled) break;
      const done = checkpoint.batches.every((item) => item.status === 'done');
      emitProgress(job, 'translating', batch, {
        message: done
          ? '全部批次已完成'
          : `已完成 ${checkpoint.batches.filter((item) => item.status === 'done').length}/${checkpoint.batches.length} 批`,
      });
    }

    if (job.canceled) {
      checkpoint.status = 'canceled';
      await saveCheckpoint(checkpoint);
      settleJob(job);
      emitProgress(job, 'done', checkpoint.batches[0], {
        message: '翻译已取消，检查点已保留，可继续翻译',
        done: true,
        canceled: true,
      });
      return;
    }

    const resume = resumeTranslation(checkpoint);
    checkpoint.status = 'done';
    await saveCheckpoint(checkpoint);
    settleJob(job);
    emitProgress(job, 'done', checkpoint.batches[checkpoint.batches.length - 1], {
      message:
        resume.failedLines > 0
          ? `翻译完成，${resume.failedLines} 行失败（已保留原文，可重试失败项）`
          : `翻译完成，共 ${resume.doneLines} 行`,
      done: true,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checkpoint.status = 'failed';
    checkpoint.error = message;
    try {
      await saveCheckpoint(checkpoint);
    } catch {
      // 检查点写入失败不覆盖原始错误
    }
    settleJob(job);
    emitProgress(job, 'done', checkpoint.batches[0], { error: message, done: true });
  } finally {
    settleJob(job);
  }
}

/** 开始（或继续）翻译；真实引擎不可用时必须显式 allowDemo */
export async function startTranslation(request: TranslationStartRequest): Promise<TranslationStartResult> {
  if (activeJob) throw new Error('已有字幕翻译任务在运行，请等待完成或取消');

  const lines = buildTranslationLines(request.project.subtitles);
  if (lines.length === 0) {
    throw new Error('当前没有需要翻译的字幕：中文字幕会跳过，请先识别或新建原文为英/日的字幕');
  }

  const opus = await resolveOpusEngine(request.language);
  const engine: TranslationEngineId = opus.engine;
  if (engine === 'demo' && !request.allowDemo) {
    throw new Error(`${opus.reason}，无法开始真实翻译；如仅验证流程，请勾选“使用演示引擎”`);
  }

  const jobId = createId('tr');
  const signature = `${translationSignature(lines)}|${engine}|${request.language}`;
  const previous = await readCheckpoint(request.project.id);
  let checkpoint: TranslationCheckpoint;
  let resumed = false;

  if (previous && previous.signature === signature) {
    const resume = resumeTranslation(previous);
    if (previous.status === 'done') {
      if (!request.retryFailed || !resume.hasFailures) {
        throw new Error('已有完成的翻译结果，请先应用译文或清除结果后再翻译');
      }
      previous.status = 'running';
      previous.error = undefined;
      previous.jobId = jobId;
      checkpoint = previous;
      resumed = true;
    } else {
      previous.status = 'running';
      previous.error = undefined;
      previous.jobId = jobId;
      checkpoint = previous;
      resumed = resume.doneLines > 0;
    }
  } else {
    if (previous) await rm(jobDirOf(request.project.id), { recursive: true, force: true });
    checkpoint = createTranslationCheckpoint({
      jobId,
      projectId: request.project.id,
      lines,
      engine,
      language: request.language,
    });
    // 检查点签名必须与续跑判断使用同一口径（含引擎与语言），否则重启后永远无法续跑
    checkpoint.signature = signature;
  }

  claimTask('translate', jobId);
  const job: ActiveTranslationJob = {
    id: jobId,
    projectId: request.project.id,
    engine,
    checkpoint,
    lines,
    canceled: false,
    child: null,
    startedAt: Date.now(),
  };

  try {
    await saveCheckpoint(checkpoint);
  } catch (error) {
    releaseTask('translate', jobId);
    throw error;
  }

  activeJob = job;
  const resume = resumeTranslation(checkpoint);
  emitProgress(job, 'preparing', checkpoint.batches[0], {
    message: resumed
      ? `从检查点继续：已翻译 ${resume.doneLines}/${checkpoint.totalLines} 行`
      : engine === 'demo'
        ? '演示引擎：译文仅用于验证流程'
        : `开始翻译：${checkpoint.totalLines} 行 / ${checkpoint.batches.length} 批`,
  });

  void runJob(job);

  return {
    jobId,
    engine,
    lineCount: checkpoint.totalLines,
    batchCount: checkpoint.batches.length,
    resumed,
  };
}

// ---------- 单条重译（TR-04 / ASR-07） ----------

/**
 * 重新翻译一条字幕：
 * - 原文只读，取 sourceText（已翻译）或 text（未翻译）；
 * - 中文原文直接拒绝（中→中不调用翻译）；
 * - 与批量翻译互斥，复用 Opus-MT runner 或演示引擎，不写检查点、不改其他字幕。
 */
export async function retranslateSubtitle(
  request: RetranslateSubtitleRequest,
): Promise<RetranslateSubtitleResult> {
  if (activeJob) throw new Error('字幕翻译任务正在运行，请等待完成或取消后再重译单条');
  const subtitle = request.project.subtitles.find((item) => item.id === request.subtitleId);
  if (!subtitle) throw new Error('未找到要重译的字幕');

  const source = resolveTranslationSource(subtitle);
  if (!source) throw new Error('该字幕没有可翻译的原文（中文字幕无需翻译，或内容为空）');

  const opus = await resolveOpusEngine(source.lang);
  const engine: TranslationEngineId = opus.engine;
  if (engine === 'demo' && !request.allowDemo) {
    throw new Error(`${opus.reason}，无法重译；可在智能字幕中勾选演示引擎验证流程`);
  }

  const taskId = createId('tr-line');
  claimTask('translate', taskId);
  try {
    let text = '';
    if (engine === 'opus') {
      const spec = opusSpecByLang(source.lang);
      const outputs = await runOpusTexts({
        texts: [source.text],
        sourceLang: spec.id.includes('ja') ? 'ja' : 'en',
        modelId: spec.id,
        dir: jobDirOf(request.project.id),
        prefix: `line-${safeSegment(subtitle.id)}-${Date.now()}`,
        holder: { child: null, canceled: false },
      });
      text = (outputs[0] ?? '').trim();
    } else {
      if (/\[\[FAIL\]\]/i.test(source.text)) {
        throw new Error('演示引擎：命中失败标记 [[FAIL]]');
      }
      text = demoTranslateText(source.text, source.lang).trim();
    }
    if (!text) throw new Error('翻译结果为空，已保留原译文');

    return {
      subtitleId: subtitle.id,
      text,
      sourceText: source.text,
      engine,
    };
  } finally {
    releaseTask('translate', taskId);
  }
}

/** 取消翻译：终止子进程、保留检查点与已有结果（不修改项目字幕） */
export function cancelTranslation(jobId: string): void {
  const job = activeJob;
  if (!job || job.id !== jobId) return;
  job.canceled = true;
  killProcessTree(job.child, 'SIGTERM');
  const timer = setTimeout(() => {
    if (activeJob?.id === jobId) killProcessTree(job.child, 'SIGKILL');
  }, 1500);
  timer.unref?.();
}

export function cancelAllTranslations(): void {
  if (!activeJob) return;
  activeJob.canceled = true;
  killProcessTree(activeJob.child, 'SIGKILL');
  activeJob = null;
}

export function hasActiveTranslation(): boolean {
  return activeJob !== null;
}
