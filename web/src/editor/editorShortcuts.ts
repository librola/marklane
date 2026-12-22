export type EditorShortcutAction =
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'select-all' }
  | { type: 'inline-format'; format: string }
  | { type: 'block-transform'; label: string };

export interface ShortcutKeyLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * Pure cross-platform Markdown WYSIWYG shortcut resolver.
 * Covers all essential shortcuts missing or broken in upstream @muyajs/core v0.2.0:
 * - Cmd/Ctrl+Z undo, Cmd/Ctrl+Shift+Z & Ctrl+Y redo, Cmd/Ctrl+A select all
 * - Inline formatting (including Cmd/Ctrl+K link, Cmd/Ctrl+` inline code,
 *   Cmd/Ctrl+Shift+H highlight, Cmd/Ctrl+Shift+X strikethrough, Cmd/Ctrl+Shift+M math,
 *   Cmd/Ctrl+Shift+\ clear format)
 * - Block/heading conversions (Cmd/Ctrl+0..6, quote, lists, code block, math block, table, hr, duplicate)
 */
export function resolveWysiwygShortcut(
  event: ShortcutKeyLike,
  editable: boolean,
): EditorShortcutAction | null {
  if (event.isComposing || event.keyCode === 229) return null;

  const mod = event.metaKey || event.ctrlKey;
  if (!mod) return null;

  const key = event.key.toLowerCase();

  // Select All works in both editable and read-only mode
  if (!event.altKey && !event.shiftKey && key === 'a') {
    return { type: 'select-all' };
  }

  if (!editable) return null;

  // 1. Undo / Redo
  if (!event.altKey && !event.shiftKey && key === 'z') {
    return { type: 'undo' };
  }
  if (
    (!event.altKey && event.shiftKey && key === 'z') ||
    (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === 'y')
  ) {
    return { type: 'redo' };
  }

  // 2. Inline formatting
  if (!event.altKey && !event.shiftKey) {
    if (key === 'b') return { type: 'inline-format', format: 'strong' };
    if (key === 'i') return { type: 'inline-format', format: 'em' };
    if (key === 'u') return { type: 'inline-format', format: 'u' };
    if (key === 'd') return { type: 'inline-format', format: 'del' };
    if (key === 'e' || event.code === 'Backquote') {
      return { type: 'inline-format', format: 'inline_code' };
    }
    if (key === 'k' || key === 'l') return { type: 'inline-format', format: 'link' };
  } else if (!event.altKey && event.shiftKey) {
    if (key === 'h') return { type: 'inline-format', format: 'mark' };
    if (key === 'x') return { type: 'inline-format', format: 'del' };
    if (key === 'm') return { type: 'inline-format', format: 'inline_math' };
    if (event.code === 'Backslash') return { type: 'inline-format', format: 'clear' };
  }

  // 3. Block & Heading conversions (cross-platform Cmd/Ctrl + 0..6, Alt/Shift combos)
  if (!event.altKey && !event.shiftKey) {
    if (event.code === 'Digit0') return { type: 'block-transform', label: 'paragraph' };
    if (/^Digit[1-6]$/.test(event.code)) {
      return { type: 'block-transform', label: `atx-heading ${event.code.slice(5)}` };
    }
  } else if (event.altKey && !event.shiftKey) {
    if (event.code === 'KeyQ') return { type: 'block-transform', label: 'block-quote' };
    if (event.code === 'KeyU') return { type: 'block-transform', label: 'bullet-list' };
    if (event.code === 'KeyO') return { type: 'block-transform', label: 'order-list' };
    if (event.code === 'KeyX') return { type: 'block-transform', label: 'task-list' };
    if (event.code === 'KeyC') return { type: 'block-transform', label: 'code-block' };
    if (event.code === 'KeyM') return { type: 'block-transform', label: 'math-block' };
    if (event.code === 'KeyT') return { type: 'block-transform', label: 'table' };
    if (event.code === 'Minus') return { type: 'block-transform', label: 'thematic-break' };
  } else if (!event.altKey && event.shiftKey) {
    if (event.code === 'KeyQ') return { type: 'block-transform', label: 'block-quote' };
    if (event.code === 'KeyU') return { type: 'block-transform', label: 'bullet-list' };
    if (event.code === 'KeyO') return { type: 'block-transform', label: 'order-list' };
    if (event.code === 'KeyL') return { type: 'block-transform', label: 'task-list' };
    if (event.code === 'KeyD') return { type: 'block-transform', label: 'duplicate' };
  }

  return null;
}
