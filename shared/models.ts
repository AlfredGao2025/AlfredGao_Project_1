/**
 * 本地模型目录与可用性判定（ASR-01 / ASR-02 / Q04 / Q05）
 *
 * 口径：
 * - ASR 三档：base（低配）/ small（默认）/ medium（高配，可选下载）；V1 不提供 large。
 * - 翻译仅 Opus-MT int8，V1 不引入 Qwen。
 * - 模型不内置，首次使用下载；默认组合约 350–500MB（最终以 POC-03 manifest 为准）。
 * - 模型目录独立于项目目录；本文件只做纯函数判定，文件读写留在主进程。
 */

/** ASR 档位（V1 仅三档，无 large-v3 / large-v3-turbo） */
export type AsrTier = 'base' | 'small' | 'medium';

export type ModelKind = 'asr' | 'translate';

/** 单个本地模型的口径定义 */
export interface LocalModelSpec {
  id: string;
  kind: ModelKind;
  /** 仅 ASR 档位有值 */
  tier?: AsrTier;
  label: string;
  fileName: string;
  version: string;
  /** 估算体积（字节），用于磁盘检查与进度兜底 */
  approxBytes: number;
  /** 展示用体积区间（以 POC-03 manifest 为准） */
  approxLabel: string;
  /** 是否 M3 必需（ASR）；翻译模型为 M4 接入同一仓库 */
  required: boolean;
}

const MB = 1024 * 1024;

/** 磁盘预留建议：默认组合约 350–500MB，建议预留 ≥1GB */
export const MODEL_DISK_RESERVE_BYTES = 1024 * MB;

/** 默认 ASR 档位：small */
export const DEFAULT_ASR_TIER: AsrTier = 'small';

export const ASR_TIERS: AsrTier[] = ['base', 'small', 'medium'];

/** 默认组合提示（不得写死 780MB，以 POC-03 manifest 为准） */
export const MODEL_TOTAL_HINT =
  '默认组合 ASR small（约 200–300MB）+ Opus-MT 英→中、日→中（各约 75–80MB）+ Qwen2.5-3B（日→中主力，约 2.0GB）合计约 2.3–2.4GB，最终以 POC-03 manifest 为准';

/** 完全本地、离线可用的说明（首次下载除外） */
export const MODEL_LOCAL_NOTICE =
  '识别与翻译全部在本机完成：不调用云端 API、不需要 API Key、不上传音视频与文本；仅首次下载模型需要联网。';

/** V1 不提供的档位/引擎，用于 UI 明示 */
export const MODEL_EXCLUDED_NOTICE =
  'V1 不提供 large-v3/large-v3-turbo 档位；日→中默认 Qwen2.5-3B，Qwen2.5-7B 为可选高质量模式（需单独获取模型，不随包内置）。';

export const MODEL_CATALOG: LocalModelSpec[] = [
  {
    id: 'asr-base',
    kind: 'asr',
    tier: 'base',
    label: 'ASR base（低配）',
    fileName: 'ggml-base-q5_1.bin',
    version: 'v1',
    approxBytes: 120 * MB,
    approxLabel: '约 80–150MB',
    required: false,
  },
  {
    id: 'asr-small',
    kind: 'asr',
    tier: 'small',
    label: 'ASR small（默认）',
    fileName: 'ggml-small-q5_1.bin',
    version: 'v1',
    approxBytes: 260 * MB,
    approxLabel: '约 200–300MB',
    required: true,
  },
  {
    id: 'asr-medium',
    kind: 'asr',
    tier: 'medium',
    label: 'ASR medium（高配，可选，较慢）',
    fileName: 'ggml-medium-q5_0.bin',
    version: 'v1',
    approxBytes: 650 * MB,
    approxLabel: '约 500–800MB',
    required: false,
  },
  {
    id: 'opus-mt-int8',
    kind: 'translate',
    label: 'Opus-MT int8（英 → 中）',
    fileName: 'opus-mt-int8.bin',
    version: 'v1',
    approxBytes: 82 * MB,
    approxLabel: '约 75–80MB',
    required: false,
  },
  {
    id: 'opus-mt-ja-zh-int8',
    kind: 'translate',
    label: 'Opus-MT int8（日 → 中）',
    fileName: 'opus-mt-ja-zh-int8.bin',
    version: 'v1',
    approxBytes: 82 * MB,
    approxLabel: '约 75–80MB',
    required: false,
  },
  {
    id: 'qwen-ja-zh-3b',
    kind: 'translate',
    label: 'Qwen2.5-3B（日 → 中，主力）',
    fileName: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    version: 'v1',
    approxBytes: 2008 * MB,
    approxLabel: '约 2.0GB',
    required: false,
  },
  {
    id: 'qwen-ja-zh-7b',
    kind: 'translate',
    label: 'Qwen2.5-7B（日 → 中，高质量模式，可选）',
    fileName: 'qwen2.5-7b-instruct-q4_k_m.gguf',
    version: 'v1',
    approxBytes: 4466 * MB,
    approxLabel: '约 4.4GB（两个分片，需合并或导入）',
    required: false,
  },
];

/** 日→中主力模型（3B）；7B 为可选高质量模式，未随包内置 */
export function qwenSpecBySize(size: '3b' | '7b'): LocalModelSpec {
  const id = size === '7b' ? 'qwen-ja-zh-7b' : 'qwen-ja-zh-3b';
  return MODEL_CATALOG.find((item) => item.id === id) ?? MODEL_CATALOG[5];
}

/** 按源语言取翻译模型（ja → 日→中，其余按英→中） */
export function opusSpecByLang(lang: string): LocalModelSpec {
  const id = lang === 'ja' ? 'opus-mt-ja-zh-int8' : 'opus-mt-int8';
  return MODEL_CATALOG.find((item) => item.id === id) ?? MODEL_CATALOG[3];
}

/**
 * 安装包内置模型（V1 Windows 安装包内置 ASR small + Opus-MT int8）
 *
 * 口径：
 * - 文件放在 resources/models，随安装包分发；首次启动复制到用户模型目录，无需联网下载。
 * - sizeBytes / sha256 是构建时对真实文件实测的固定值，播种与“恢复内置”都按它校验；
 *   文件缺失即视为“未内置”，界面提示导入/下载，不放占位文件冒充。
 * - 删除后不再自动补齐（见 models/builtin-seeded.json 标记），由“恢复内置”或再次启动补齐。
 */
export interface BuiltinModelSpec {
  id: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  /** 上游来源（打包说明与隐私说明引用） */
  upstream: string;
  license: string;
}

export const BUILTIN_MODELS: BuiltinModelSpec[] = [
  {
    id: 'asr-small',
    fileName: 'ggml-small-q5_1.bin',
    sizeBytes: 190085487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
    upstream: 'ggerganov/whisper.cpp 官方 ggml-small-q5_1.bin（OpenAI Whisper small）',
    license: 'MIT',
  },
  {
    id: 'opus-mt-int8',
    fileName: 'opus-mt-int8.bin',
    sizeBytes: 79567635,
    sha256: '327584c20bb83c7e89d595bcfa30b6ef3771c10816f707e892c4bbb1f808a8fb',
    upstream: 'Helsinki-NLP/opus-mt-en-zh 的 CTranslate2 int8 转换版（model.bin）',
    license: 'CC-BY-4.0',
  },
  {
    id: 'opus-mt-ja-zh-int8',
    fileName: 'opus-mt-ja-zh-int8.bin',
    sizeBytes: 79568155,
    sha256: '7ab464d2b671fa1f1245e5565bf1fca90bbeefdcfb8b2fc88e80839bd31f746e',
    upstream: 'Helsinki-NLP/opus-mt-ja-zh 的 CTranslate2 int8 转换版（guxiangzhuier/opus-mt-ja-zh-ct2-int8 的 model.bin）',
    license: 'CC-BY-4.0',
  },
  {
    id: 'qwen-ja-zh-3b',
    fileName: 'qwen2.5-3b-instruct-q4_k_m.gguf',
    sizeBytes: 2104932768,
    sha256: '626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d',
    upstream: 'Qwen/Qwen2.5-3B-Instruct-GGUF 的 q4_k_m 量化版本（阿里云 Qwen Team）',
    license: 'Apache-2.0',
  },
];

export function builtinModelSpecById(id: string): BuiltinModelSpec | undefined {
  return BUILTIN_MODELS.find((item) => item.id === id);
}

/** 内置模型合计体积（用于打包说明与设置页展示） */
export function builtinModelsTotalBytes(): number {
  return BUILTIN_MODELS.reduce((sum, item) => sum + item.sizeBytes, 0);
}

/** 内置模型说明（首启无需联网下载） */
export const BUILTIN_MODEL_NOTICE =
  '本安装包内置 ASR small 与 Opus-MT 英→中、日→中模型（约 350MB），首次启动自动复制到模型目录并校验 SHA-256，无需联网下载；删除后可在设置页“恢复内置”，再次启动应用也会补齐。';

export function modelSpecById(id: string): LocalModelSpec | undefined {
  return MODEL_CATALOG.find((item) => item.id === id);
}

export function asrSpecByTier(tier: AsrTier): LocalModelSpec {
  return MODEL_CATALOG.find((item) => item.kind === 'asr' && item.tier === tier) ?? MODEL_CATALOG[1];
}

/** 文件系统事实（主进程 stat / manifest 读取后传入） */
export interface ModelFileFacts {
  exists: boolean;
  sizeBytes?: number;
  /** 下载完成或本地导入时记录在 models/manifest.json 的校验信息 */
  manifest?: {
    sizeBytes: number;
    sha256?: string;
    /** 是否按官方 manifest 校验（下载来源为 true，本地导入为 false） */
    verified: boolean;
    /** 'builtin' 表示由安装包内置播种（已按内置 SHA-256 校验） */
    source?: string;
  };
  /** 未完成的 .part 体积（>0 表示可续传） */
  partialBytes?: number;
}

export type ModelState = 'missing' | 'partial' | 'ready' | 'corrupt';

export interface ModelStatus {
  spec: LocalModelSpec;
  state: ModelState;
  sizeBytes: number;
  partialBytes: number;
  /** 面向用户的说明（缺失/损坏/可续传/已就绪） */
  message: string;
}

/** 本地导入/下载文件明显过小（如 1KB 占位文件）视为损坏 */
const MIN_VALID_RATIO = 0.2;

/**
 * 判定单个模型状态：
 * - 有 manifest：体积必须与记录一致，否则视为损坏（可删除重下）。
 * - 无 manifest：体积 ≥ 估算值 20% 视为就绪（本地导入未按官方 manifest 校验，UI 会标注）。
 * - 只有 .part：partial，可续传。
 */
export function resolveModelState(spec: LocalModelSpec, facts: ModelFileFacts): ModelStatus {
  const partialBytes = Math.max(0, facts.partialBytes ?? 0);

  if (!facts.exists) {
    if (partialBytes > 0) {
      return {
        spec,
        state: 'partial',
        sizeBytes: 0,
        partialBytes,
        message: `下载未完成（已缓存 ${formatModelBytes(partialBytes)}），可继续下载`,
      };
    }
    return {
      spec,
      state: 'missing',
      sizeBytes: 0,
      partialBytes: 0,
      message: '尚未下载',
    };
  }

  const sizeBytes = Math.max(0, facts.sizeBytes ?? 0);
  if (facts.manifest) {
    if (sizeBytes !== facts.manifest.sizeBytes) {
      return {
        spec,
        state: 'corrupt',
        sizeBytes,
        partialBytes,
        message: `模型文件体积与记录不一致（记录 ${formatModelBytes(facts.manifest.sizeBytes)}，实际 ${formatModelBytes(sizeBytes)}），建议删除后重新下载`,
      };
    }
    const message =
      facts.manifest.source === 'builtin'
        ? '安装包内置（已按内置 SHA-256 校验）'
        : facts.manifest.verified
          ? '已下载并校验通过'
          : '本地导入（未与官方 manifest 比对体积）';
    return {
      spec,
      state: 'ready',
      sizeBytes,
      partialBytes,
      message,
    };
  }

  if (sizeBytes < spec.approxBytes * MIN_VALID_RATIO) {
    return {
      spec,
      state: 'corrupt',
      sizeBytes,
      partialBytes,
      message: `模型文件过小（${formatModelBytes(sizeBytes)}），可能未下载完整，建议删除后重新下载`,
    };
  }

  return {
    spec,
    state: 'ready',
    sizeBytes,
    partialBytes,
    message: '文件已存在（未按官方 manifest 校验）',
  };
}

export interface ModelDiskAssessment {
  ok: boolean;
  freeBytes: number;
  /** 需要下载的体积（已就绪的模型不计入） */
  requiredBytes: number;
  /** 含预留后的建议可用空间 */
  suggestedBytes: number;
  message: string;
}

/** 下载前磁盘检查：已就绪模型不计入需要空间，并建议预留 ≥1GB */
export function assessModelDisk(
  freeBytes: number,
  specs: LocalModelSpec[],
  readyIds: string[] = [],
  reserveBytes = MODEL_DISK_RESERVE_BYTES,
): ModelDiskAssessment {
  const ready = new Set(readyIds);
  const requiredBytes = specs
    .filter((spec) => !ready.has(spec.id))
    .reduce((sum, spec) => sum + spec.approxBytes, 0);
  const suggestedBytes = requiredBytes + reserveBytes;
  const ok = freeBytes >= suggestedBytes;
  const message = ok
    ? `可用 ${formatModelBytes(freeBytes)}，满足下载与 ≥1GB 预留`
    : `可用 ${formatModelBytes(freeBytes)}，建议至少 ${formatModelBytes(suggestedBytes)}（模型约 ${formatModelBytes(requiredBytes)} + 预留 1GB）`;
  return { ok, freeBytes, requiredBytes, suggestedBytes, message };
}

/** 字节 → 可读体积（模型管理展示用） */
export function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0MB';
  const mb = bytes / MB;
  if (mb < 1024) return `${Math.round(mb)}MB`;
  return `${(mb / 1024).toFixed(1)}GB`;
}

/** ASR 档位展示名 */
export function asrTierLabel(tier: AsrTier): string {
  return tier === 'base' ? 'base（低配）' : tier === 'small' ? 'small（默认）' : 'medium（高配）';
}
