import { describe, expect, it } from 'vitest';
import { hasCjkText, parseFcMatch } from '../electron/main/fonts';

/** 字幕字体检测的纯解析部分（SUB-05/06） */
describe('字幕字体检测', () => {
  it('解析 fc-match 字体族与多语言列表', () => {
    const stdout =
      'Noto Sans CJK SC|aa|ay|bg|en|ja|ko|zh-cn|zh-hk|zh-tw|zu';
    expect(parseFcMatch(stdout)).toEqual({
      family: 'Noto Sans CJK SC',
      lang: 'aa|ay|bg|en|ja|ko|zh-cn|zh-hk|zh-tw|zu',
    });
    expect(parseFcMatch('DejaVu Sans|en|fr').family).toBe('DejaVu Sans');
    expect(parseFcMatch(undefined)).toEqual({});
  });

  it('识别字幕文本中的中日韩字符', () => {
    expect(hasCjkText(['Hello'])).toBe(false);
    expect(hasCjkText(['Hello', '中文字幕'])).toBe(true);
    expect(hasCjkText(['こんにちは'])).toBe(true);
    expect(hasCjkText(['한국어'])).toBe(true);
  });
});
