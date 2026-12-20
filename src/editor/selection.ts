import type { Selection } from '@shared/timeline';

/**
 * 编辑器选中对象：视频片段 / 音频片段 / 字幕。
 * shared 层只关心 V1/A1，字幕选中仅存在于渲染层。
 */
export type EditorSelection = Selection | { kind: 'subtitle'; id: string };
