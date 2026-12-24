import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  buildIndentationPreview,
  sanitizePreferences,
} from '../web/src/editor/preferences';

describe('EditorPreferences & Indentation Preview', () => {
  it('defaults autoSave, readOnlyMode, and renderNonMdAsMarkdown to false', () => {
    expect(DEFAULT_PREFERENCES.autoSave).toBe(false);
    expect(DEFAULT_PREFERENCES.readOnlyMode).toBe(false);
    expect(DEFAULT_PREFERENCES.renderNonMdAsMarkdown).toBe(false);
    const clean = sanitizePreferences({
      autoSave: true,
      readOnlyMode: true,
      renderNonMdAsMarkdown: true,
    });
    expect(clean.autoSave).toBe(true);
    expect(clean.readOnlyMode).toBe(true);
    expect(clean.renderNonMdAsMarkdown).toBe(true);
  });

  it('sanitizes out-of-range and unknown preference fields safely', () => {
    const clean = sanitizePreferences({
      fontSize: 99,
      lineHeight: 0.5,
      autoSaveDelayMs: 999999,
      tabSize: 8 as unknown as 4,
      indentWidth: 9 as unknown as 2,
      imageInsertMode: 'invalid' as unknown as 'doc-assets',
      imageCustomFolder: '   ',
      bulletListMarker: '?' as unknown as '-',
    });

    expect(clean.fontSize).toBe(22);
    expect(clean.lineHeight).toBe(1.4);
    expect(clean.autoSaveDelayMs).toBe(10000);
    expect(clean.tabSize).toBe(4);
    expect(clean.indentWidth).toBe(DEFAULT_PREFERENCES.indentWidth);
    expect(clean.imageInsertMode).toBe('doc-assets');
    expect(clean.imageCustomFolder).toBe('./images');
    expect(clean.bulletListMarker).toBe('-');
  });

  it('builds Typora-style live indentation preview for both fixed width and aligned mode', () => {
    // Fixed width 2 under `- ` (marker len 2) -> child list indents 2, continuation prose aligns +3 (5 spaces)
    const fixed2 = buildIndentationPreview(2, false, '-', '.');
    expect(fixed2).toBe('> Quote\n- List item\n  1. sub-bullet\n     line2');

    // Fixed width 1 clamps child list indent to CommonMark minimum (2)
    const fixed1 = buildIndentationPreview(1, false, '-', '.');
    expect(fixed1).toBe('> Quote\n- List item\n  1. sub-bullet\n     line2');

    // Fixed width 4 indents child list 4 spaces, continuation prose aligns +3 (7 spaces)
    const fixed4 = buildIndentationPreview(4, false, '*', ')');
    expect(fixed4).toBe('> Quote\n* List item\n    1) sub-bullet\n       line2');

    const aligned = buildIndentationPreview(2, true, '-', '.');
    expect(aligned).toBe('> Quote\n- List item\n  1. sub-bullet\n     line2');
  });
});
