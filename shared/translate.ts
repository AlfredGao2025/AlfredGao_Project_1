import type { Subtitle } from './types';

/**
 * 本地翻译（ASR-04 / TR-01~05）纯函数
 *
 * 口径：
 * - V1 仅 Opus-MT int8，目标语言固定中文；中→中跳过，不调用翻译。
 * - 每 200 行/批写检查点（tr-job.json），失败或取消从第一个未完成批继续，已完成批不重跑。
 * - 单行失败保留原文并标记；支持重试失败项，不破坏已完成的结果。
 * - 结果同时保留原文（sourceText）与译文（text），便于校对与再次导出 SRT。
 */

/** 每批行数：200 行/批（文档口径） */
export const TRANSLATE_BATCH_SIZE = 200;

/** 目标语言：V1 固定中文 */
export const TRANSLATE_TARGET_LANGUAGE = 'zh';

/** 演示翻译引擎的用户确认状态（localStorage）：单条重译沿用同一确认 */
export const ALLOW_DEMO_TRANSLATE_KEY = 'qj.allow-demo-translate';

export type TranslateLanguage = 'auto' | 'zh' | 'en' | 'ja';

export const TRANSLATE_LANGUAGES: { id: TranslateLanguage; label: string }[] = [
  { id: 'auto', label: '自动判断' },
  { id: 'zh', label: '中文（跳过）' },
  { id: 'en', label: '英语 → 中文' },
  { id: 'ja', label: '日语 → 中文' },
];

export function translateLanguageLabel(language: TranslateLanguage): string {
  return TRANSLATE_LANGUAGES.find((item) => item.id === language)?.label ?? language;
}

/** 语言归一化：zh-CN / zh-Hans 等一律视为 zh */
export function normalizeLanguage(lang: string): string {
  const value = lang.trim().toLowerCase();
  if (value.startsWith('zh')) return 'zh';
  if (value.startsWith('en')) return 'en';
  if (value.startsWith('ja')) return 'ja';
  return value || 'auto';
}

/** 是否需要翻译：中→中跳过；auto 视为需要翻译（由引擎按内容判断） */
export function needsTranslation(lang: string): boolean {
  return normalizeLanguage(lang) !== 'zh';
}

/** 待翻译行（保持字幕开始时间顺序） */
export interface TranslationLine {
  id: string;
  text: string;
  lang: string;
}

export function buildTranslationLines(subtitles: Subtitle[]): TranslationLine[] {
  return [...subtitles]
    .sort((a, b) => a.startMs - b.startMs)
    .filter((item) => item.text.trim().length > 0 && needsTranslation(item.lang))
    .map((item) => ({ id: item.id, text: item.text, lang: normalizeLanguage(item.lang) }));
}

export interface TranslationBatchPlan {
  index: number;
  /** 起始行（含） */
  startLine: number;
  /** 结束行（不含） */
  endLine: number;
  lineCount: number;
}

/** 按 200 行/批切分（最后一批可不足 200 行） */
export function planTranslationBatches(
  totalLines: number,
  batchSize = TRANSLATE_BATCH_SIZE,
): TranslationBatchPlan[] {
  if (!Number.isFinite(totalLines) || totalLines <= 0) return [];
  const size = Math.max(1, Math.floor(batchSize));
  const batches: TranslationBatchPlan[] = [];
  for (let start = 0; start < totalLines; start += size) {
    const end = Math.min(start + size, totalLines);
    batches.push({ index: batches.length, startLine: start, endLine: end, lineCount: end - start });
  }
  return batches;
}

/** 单行结果：text 为译文；error 表示失败（保留原文） */
export interface TranslationLineResult {
  id: string;
  text?: string;
  error?: string;
}

export interface TranslationLineState {
  text: string | null;
  error?: string;
}

export type TranslationBatchStatus = 'pending' | 'done' | 'partial' | 'failed';

export interface TranslationBatchState {
  index: number;
  startLine: number;
  endLine: number;
  status: TranslationBatchStatus;
  /** 与批次行一一对应；null 表示尚未成功或失败 */
  results: TranslationLineState[];
}

export interface TranslationCheckpoint {
  schemaVersion: 1;
  jobId: string;
  projectId: string;
  /** 行内容签名：字幕文本变化时旧检查点失效 */
  signature: string;
  batchSize: number;
  totalLines: number;
  /** 参与翻译的字幕 id（顺序与批次行一致，供无项目时恢复结果摘要） */
  lineIds: string[];
  /** 请求的源语言（auto/zh/en/ja） */
  language: TranslateLanguage;
  targetLanguage: typeof TRANSLATE_TARGET_LANGUAGE;
  engine: string;
  /** 实际使用的模型（qwen: 3b/7b；opus: en/ja），写进检查点便于日志与任务中心展示 */
  engineModel?: string;
  /** 引擎选择/回退原因（为空表示按默认引擎） */
  engineReason?: string;
  createdAt: string;
  updatedAt: string;
  status: 'running' | 'done' | 'canceled' | 'failed';
  batches: TranslationBatchState[];
  error?: string;
}

/** 行签名：id + 语言 + 文本，任一变化都重新开始，避免译文错位 */
export function translationSignature(lines: TranslationLine[]): string {
  let hash = 0;
  const payload = lines.map((line) => `${line.id}\u0001${line.lang}\u0001${line.text}`).join('\u0002');
  for (let i = 0; i < payload.length; i += 1) {
    hash = (hash * 31 + payload.charCodeAt(i)) | 0;
  }
  return `${lines.length}-${(hash >>> 0).toString(16)}`;
}

export function createTranslationCheckpoint(input: {
  jobId: string;
  projectId: string;
  lines: TranslationLine[];
  engine: string;
  engineModel?: string;
  engineReason?: string;
  language?: TranslateLanguage;
  batchSize?: number;
  now?: Date;
}): TranslationCheckpoint {
  const batchSize = input.batchSize ?? TRANSLATE_BATCH_SIZE;
  const timestamp = (input.now ?? new Date()).toISOString();
  const plans = planTranslationBatches(input.lines.length, batchSize);
  return {
    schemaVersion: 1,
    jobId: input.jobId,
    projectId: input.projectId,
    signature: translationSignature(input.lines),
    batchSize,
    totalLines: input.lines.length,
    lineIds: input.lines.map((line) => line.id),
    language: input.language ?? 'auto',
    targetLanguage: TRANSLATE_TARGET_LANGUAGE,
    engine: input.engine,
    engineModel: input.engineModel,
    engineReason: input.engineReason,
    createdAt: timestamp,
    updatedAt: timestamp,
    status: 'running',
    batches: plans.map((plan) => ({
      index: plan.index,
      startLine: plan.startLine,
      endLine: plan.endLine,
      status: 'pending',
      results: Array.from({ length: plan.lineCount }, () => ({ text: null })),
    })),
  };
}

/** 批次是否需要重跑：pending/failed 全跑，partial 只补 null 行 */
export function pendingLineIndexes(batch: TranslationBatchState): number[] {
  if (batch.status === 'done') return [];
  const indexes: number[] = [];
  batch.results.forEach((result, index) => {
    if (!result || result.text === null || result.text === undefined) indexes.push(index);
  });
  return indexes;
}

export interface TranslationResumeState {
  /** 下一个需要处理的批序号；全部完成时为批数量 */
  nextBatchIndex: number;
  completedBatches: number;
  /** 已成功的行数（含部分成功批次内的成功行） */
  doneLines: number;
  /** 已调用引擎但未拿到译文的行数（批次 failed/partial 内的空结果） */
  failedLines: number;
  /**
   * 未开始（含已取消）的行数：所属批次仍为 pending，从未调用引擎。
   * 取消后这些行不是失败，不能计入 failedLines，否则任务中心会误报“失败 250 行”。
   */
  notStartedLines: number;
  /** 是否所有行都已成功翻译 */
  finished: boolean;
  /** 是否有失败行可在完成后重试 */
  hasFailures: boolean;
}

/** 计算续跑位置：从第一个未完成批继续，已完成批不重跑 */
export function resumeTranslation(checkpoint: TranslationCheckpoint): TranslationResumeState {
  let nextBatchIndex = checkpoint.batches.length;
  let completedBatches = 0;
  let doneLines = 0;
  let failedLines = 0;
  let notStartedLines = 0;

  for (const batch of checkpoint.batches) {
    // pending 批从未调用引擎（取消/未开始）；failed/partial/done 批已尝试过
    const attempted = batch.status !== 'pending';
    let batchDone = true;
    for (const result of batch.results) {
      if (result?.text) {
        doneLines += 1;
        continue;
      }
      batchDone = false;
      if (attempted) failedLines += 1;
      else notStartedLines += 1;
    }
    if (batchDone) {
      completedBatches += 1;
      continue;
    }
    if (nextBatchIndex === checkpoint.batches.length) nextBatchIndex = batch.index;
  }

  return {
    nextBatchIndex,
    completedBatches,
    doneLines,
    failedLines,
    notStartedLines,
    finished: failedLines === 0 && notStartedLines === 0 && doneLines === checkpoint.totalLines,
    hasFailures: failedLines > 0,
  };
}

/** 把批次结果展开为按字幕 id 的结果数组（供渲染层应用） */
export function flattenTranslationResults(
  checkpoint: TranslationCheckpoint,
  lines: TranslationLine[],
): TranslationLineResult[] {
  const results: TranslationLineResult[] = [];
  for (const batch of checkpoint.batches) {
    batch.results.forEach((result, offset) => {
      const line = lines[batch.startLine + offset];
      if (!line) return;
      if (result?.text) results.push({ id: line.id, text: result.text });
      else if (result?.error) results.push({ id: line.id, error: result.error });
    });
  }
  return results;
}

/** 检查点 → 结果数组（不依赖项目文件，供状态恢复/结果预览） */
export function flattenCheckpointResults(checkpoint: TranslationCheckpoint): TranslationLineResult[] {
  const results: TranslationLineResult[] = [];
  for (const batch of checkpoint.batches) {
    batch.results.forEach((result, offset) => {
      const id = checkpoint.lineIds[batch.startLine + offset];
      if (!id) return;
      if (result?.text) results.push({ id, text: result.text });
      else if (result?.error) results.push({ id, error: result.error });
    });
  }
  return results;
}

export interface ApplyTranslationOutcome {
  subtitles: Subtitle[];
  translated: number;
  failed: number;
  unchanged: number;
}

/**
 * 回写方式（TR-03）：
 * - keep-source：成功行写译文，失败行保留原文并标记（默认，可重试）；
 * - success-only：只导入成功行，失败行完全不改动；
 * - discard：全部保留原文，不写入任何译文（放弃本次结果）。
 */
export type TranslationApplyMode = 'keep-source' | 'success-only' | 'discard';

/**
 * 回写译文：
 * - 成功：text 改为译文，sourceText 保留原文，translated=true；
 * - 失败：保留原文并标记 translationFailed=true（可重试）；
 * - 未参与翻译的字幕（中文字幕等）保持不变。
 */
export function applyTranslationResults(
  subtitles: Subtitle[],
  results: TranslationLineResult[],
  mode: TranslationApplyMode = 'keep-source',
): ApplyTranslationOutcome {
  if (mode === 'discard') {
    return { subtitles, translated: 0, failed: 0, unchanged: subtitles.length };
  }

  const byId = new Map(results.map((result) => [result.id, result]));
  let translated = 0;
  let failed = 0;
  let unchanged = 0;

  const next = subtitles.map((item) => {
    const result = byId.get(item.id);
    if (!result) {
      unchanged += 1;
      return item;
    }
    if (result.text && result.text.trim().length > 0) {
      translated += 1;
      return {
        ...item,
        text: result.text.trim(),
        sourceText: item.sourceText ?? item.text,
        sourceLang: item.sourceLang ?? normalizeLanguage(item.lang),
        translated: true,
        translationFailed: false,
        lang: TRANSLATE_TARGET_LANGUAGE,
      };
    }
    if (mode === 'success-only') {
      unchanged += 1;
      return item;
    }
    failed += 1;
    return {
      ...item,
      sourceText: item.sourceText ?? item.text,
      sourceLang: item.sourceLang ?? normalizeLanguage(item.lang),
      translationFailed: true,
      translated: false,
    };
  });

  return { subtitles: next, translated, failed, unchanged };
}

/**
 * 单条重译的原文来源（TR-04）：
 * - 优先 sourceText（已翻译字幕），否则 text；
 * - 中文原文返回 null（中→中不调用翻译）；
 * - 旧项目缺少 sourceLang 时按文本推断（假名→ja、拉丁字母→en、其余 auto）。
 */
export function resolveTranslationSource(subtitle: Subtitle): TranslationLine | null {
  const text = (subtitle.sourceText ?? subtitle.text).trim();
  if (!text) return null;
  const lang = normalizeLanguage(subtitle.sourceLang ?? subtitle.lang);
  if (lang === 'zh' && !subtitle.sourceText) return null;
  if (lang !== 'zh') return { id: subtitle.id, text, lang };
  return { id: subtitle.id, text, lang: inferSourceLanguage(text) };
}

/** 旧项目源语言兜底推断：只用于单条重译，不改变已保存字幕 */
export function inferSourceLanguage(text: string): string {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[A-Za-z]/.test(text)) return 'en';
  return 'auto';
}

/** 演示译文标记：用于判断单条重译是否继续走演示引擎 */
export function isDemoTranslationText(text: string): boolean {
  return text.trimStart().startsWith('[演示]');
}

/** 粗略预计翻译耗时（ms）：约 600ms/行（200 行约 2 分钟，仅用于进度页提示） */
export function estimateTranslationTimeMs(lineCount: number): number {
  return Math.max(1000, Math.round(lineCount * 600));
}

/**
 * 演示翻译引擎（真实 Opus-MT 运行时不可用时的可验证替代）。
 * 只覆盖内置演示语料与少量固定句式，输出明确带“[演示]”前缀，避免被误认为正式翻译质量。
 */
const DEMO_DICTIONARY: Record<string, Record<string, string>> = {
  en: {
    'this is a demo speech recognition result.': '这是语音识别的演示结果。',
    'real transcription replaces this text once the model is ready.':
      '真实模型就绪后会用识别文本替换这段内容。',
    'long audio is split into overlapping chunks with automatic de-duplication.':
      '长音频会按重叠分块处理并自动去重。',
  },
  ja: {
    'これは音声認識のデモ結果です。': '这是语音识别的演示结果。',
    '実際のモデルを読み込むと認識テキストに置き換わります。':
      '加载真实模型后会替换为识别文本。',
    '長い音声は重複区間付きのチャンクに分割されます。':
      '长音频会分割为带重叠区间的分块。',
  },
};

export function demoTranslateText(text: string, language: string): string {
  const normalized = normalizeLanguage(language);
  const dict = DEMO_DICTIONARY[normalized] ?? {};
  const hit = dict[text.trim().toLowerCase()];
  if (hit) return hit;
  return `[演示] ${text.trim()}`;
}

/** 引擎展示名（界面/任务中心/日志统一口径） */
export function translationEngineLabel(engine: string, model?: string): string {
  if (engine === 'demo') return '演示引擎';
  if (engine === 'qwen') {
    if (model === '7b') return 'Qwen2.5-7B';
    if (model === '3b') return 'Qwen2.5-3B';
    return 'Qwen';
  }
  if (model === 'ja') return 'Opus-MT ja→zh';
  if (model === 'en') return 'Opus-MT en→zh';
  return 'Opus-MT int8';
}
