import { useState } from 'react';
import { DEFAULT_EXPORT_PRESET_ID, EXPORT_PRESETS, type ExportPresetId } from '@shared/constants';

/** 导出页骨架：规格只读展示 + 烧录开关；空间预检与导出管线在 M2 接入 */
export default function ExportPage() {
  const [presetId, setPresetId] = useState<ExportPresetId>(DEFAULT_EXPORT_PRESET_ID);
  const [burnIn, setBurnIn] = useState(true);
  const is4K = presetId === '4k30';

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">M2 前占位</p>
          <h1>导出</h1>
          <p className="lead">固定 16:9 / 30fps / H.264 8bit + AAC MP4；不提供编码器、码率、封装与帧率选项。</p>
        </div>
      </header>

      <div className="two-column">
        <section className="panel">
          <h2 className="panel-title">输出分辨率</h2>
          <div className="option-list">
            {EXPORT_PRESETS.map((preset) => (
              <label key={preset.id} className={presetId === preset.id ? 'option is-selected' : 'option'}>
                <input
                  type="radio"
                  name="export-preset"
                  value={preset.id}
                  checked={presetId === preset.id}
                  onChange={() => setPresetId(preset.id)}
                />
                <span className="option-main">
                  <strong>{preset.label}</strong>
                  <small>
                    {preset.width} × {preset.height} · {preset.fps}fps
                  </small>
                </span>
                {preset.isDefault ? <span className="tag">默认</span> : null}
              </label>
            ))}
          </div>
          <p className="hint">
            4K 导出固定 3840×2160 / 30fps / H.264 8bit，需 40–65GB 可用空间；不做 4K60、H.265 输出、10bit/HDR。
          </p>
        </section>

        <section className="panel">
          <h2 className="panel-title">字幕</h2>
          <label className="switch-row">
            <input type="checkbox" checked={burnIn} onChange={(event) => setBurnIn(event.target.checked)} />
            <span>
              <strong>烧录字幕</strong>
              <small>按项目级样式生成 ASS 并烧入画面；关闭后输出无字幕视频，可另行导出 SRT</small>
            </span>
          </label>
          <p className="hint">V1 只做烧录 + SRT，不做软字幕封装与字体导入。</p>
        </section>
      </div>

      <section className="panel">
        <h2 className="panel-title">空间预检</h2>
        <dl className="kv kv-wide">
          <div>
            <dt>预计成片</dt>
            <dd>—</dd>
          </div>
          <div>
            <dt>预计所需</dt>
            <dd>{is4K ? '40–65GB' : '≥20GB'}</dd>
          </div>
          <div>
            <dt>可用空间</dt>
            <dd>—</dd>
          </div>
        </dl>
        <p className="hint">
          预检规则（EXP-02 / EXP-06）：1080p 需可用空间 ≥ max(20GB, 成片×1.5)；4K 需 max(40GB, 成片×1.3)
          且不低于 40GB，不足时阻止 4K 但允许改用 1080p；临时目录同卷、FAT32 阻止、默认不加 faststart。
        </p>
        <div className="action-row">
          <button type="button" className="button primary" disabled>
            开始导出
          </button>
          <span className="muted">导出管线（单次 filter_complex 直写 .part）在 M2 接入</span>
        </div>
      </section>
    </div>
  );
}
