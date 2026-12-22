import { describe, expect, it } from 'vitest';
import { resolveWysiwygShortcut, type ShortcutKeyLike } from '../web/src/editor/editorShortcuts';

function mk(overrides: Partial<ShortcutKeyLike>): ShortcutKeyLike {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe('resolveWysiwygShortcut', () => {
  it('resolves Cmd/Ctrl+Z undo, Cmd/Ctrl+Shift+Z & Ctrl+Y redo, and Cmd/Ctrl+A select-all', () => {
    expect(resolveWysiwygShortcut(mk({ key: 'z', code: 'KeyZ', metaKey: true }), true)).toEqual({
      type: 'undo',
    });
    expect(resolveWysiwygShortcut(mk({ key: 'z', code: 'KeyZ', ctrlKey: true }), true)).toEqual({
      type: 'undo',
    });
    expect(
      resolveWysiwygShortcut(mk({ key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }), true),
    ).toEqual({ type: 'redo' });
    expect(resolveWysiwygShortcut(mk({ key: 'y', code: 'KeyY', ctrlKey: true }), true)).toEqual({
      type: 'redo',
    });
    expect(resolveWysiwygShortcut(mk({ key: 'a', code: 'KeyA', metaKey: true }), false)).toEqual({
      type: 'select-all',
    });
  });

  it('resolves inline formatting including uppercase Shift combos and Cmd/Ctrl+K link', () => {
    expect(resolveWysiwygShortcut(mk({ key: 'b', code: 'KeyB', metaKey: true }), true)).toEqual({
      type: 'inline-format',
      format: 'strong',
    });
    expect(resolveWysiwygShortcut(mk({ key: 'k', code: 'KeyK', ctrlKey: true }), true)).toEqual({
      type: 'inline-format',
      format: 'link',
    });
    expect(resolveWysiwygShortcut(mk({ key: '`', code: 'Backquote', metaKey: true }), true)).toEqual({
      type: 'inline-format',
      format: 'inline_code',
    });
    // Upstream Muya bug: Shift+H produces uppercase "H"
    expect(
      resolveWysiwygShortcut(mk({ key: 'H', code: 'KeyH', metaKey: true, shiftKey: true }), true),
    ).toEqual({ type: 'inline-format', format: 'mark' });
    expect(
      resolveWysiwygShortcut(mk({ key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true }), true),
    ).toEqual({ type: 'inline-format', format: 'del' });
    expect(
      resolveWysiwygShortcut(mk({ key: '|', code: 'Backslash', metaKey: true, shiftKey: true }), true),
    ).toEqual({ type: 'inline-format', format: 'clear' });
  });

  it('resolves cross-platform headings (0..6) and block transforms, and guards read-only & IME', () => {
    expect(resolveWysiwygShortcut(mk({ key: '1', code: 'Digit1', ctrlKey: true }), true)).toEqual({
      type: 'block-transform',
      label: 'atx-heading 1',
    });
    expect(resolveWysiwygShortcut(mk({ key: '0', code: 'Digit0', metaKey: true }), true)).toEqual({
      type: 'block-transform',
      label: 'paragraph',
    });
    expect(
      resolveWysiwygShortcut(mk({ key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true }), true),
    ).toEqual({ type: 'block-transform', label: 'block-quote' });
    expect(
      resolveWysiwygShortcut(mk({ key: 'c', code: 'KeyC', metaKey: true, altKey: true }), true),
    ).toEqual({ type: 'block-transform', label: 'code-block' });

    // Read-only must reject all mutating shortcuts
    expect(resolveWysiwygShortcut(mk({ key: 'z', code: 'KeyZ', metaKey: true }), false)).toBeNull();
    expect(resolveWysiwygShortcut(mk({ key: 'b', code: 'KeyB', metaKey: true }), false)).toBeNull();

    // IME composition must be ignored
    expect(
      resolveWysiwygShortcut(mk({ key: 'z', code: 'KeyZ', metaKey: true, isComposing: true }), true),
    ).toBeNull();
  });
});
