/**
 * 长任务互斥（JOB-01/JOB-02 的精简实现）
 *
 * ASR、翻译与模型下载都占用 CPU/内存/磁盘，且文档要求 small 与 Opus 常驻串行，
 * 因此同一时间只允许一个长任务运行；导出任务沿用原有实现，不纳入本闸门。
 */

export type LongTaskKind = 'asr' | 'translate' | 'model-download';

const TASK_LABELS: Record<LongTaskKind, string> = {
  asr: '语音识别',
  translate: '字幕翻译',
  'model-download': '模型下载',
};

let current: { kind: LongTaskKind; id: string } | null = null;

/** 占用任务槽；已有任务时抛出可读错误 */
export function claimTask(kind: LongTaskKind, id: string): void {
  if (current) {
    throw new Error(`已有“${TASK_LABELS[current.kind]}”任务在运行，请等待完成或取消后再开始`);
  }
  current = { kind, id };
}

/** 释放任务槽（只释放自己持有的槽，避免误清其他任务） */
export function releaseTask(kind: LongTaskKind, id: string): void {
  if (current && current.kind === kind && current.id === id) current = null;
}

export function activeTask(): { kind: LongTaskKind; id: string } | null {
  return current;
}

export function taskLabel(kind: LongTaskKind): string {
  return TASK_LABELS[kind];
}
