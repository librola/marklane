/**
 * Persistent editor & Markdown preferences (Typora + MarkText parity).
 * Stored locally per browser profile and synced cleanly into @muyajs/core,
 * CodeMirror 6, CSS custom properties, and backend image upload options.
 */

export type ThemeId = 'light' | 'sepia' | 'dark';
export type PaperWidth = 'compact' | 'normal' | 'wide';
export type LineEndingPref = 'LF' | 'CRLF';
export type BulletListMarker = '-' | '*' | '+';
export type OrderListDelimiter = '.' | ')';
export type FrontmatterType = '-' | '+' | ';' | '{';

export type ImageInsertMode =
  | 'assets-folder'
  | 'doc-assets'
  | 'same-folder'
  | 'custom-folder';

export interface EditorPreferences {
  // General & Appearance
  theme: ThemeId;
  paperWidth: PaperWidth;
  fontSize: number; // 13..22 px
  lineHeight: number; // 1.4..2.2
  readOnlyMode: boolean; // pure preview mode: prevents accidental edits & syntax expansion
  autoSave: boolean;
  autoSaveDelayMs: number; // 1000..10000 ms
  defaultLineEnding: LineEndingPref;
  defaultFileExtension: '.md' | '.txt';

  // Editor behavior (MarkText parity)
  tabSize: 2 | 4;
  codeBlockLineNumbers: boolean;
  autoPairBracket: boolean;
  autoPairMarkdownSyntax: boolean;
  autoPairQuote: boolean;
  spellcheckEnabled: boolean;
  hideQuickInsertHint: boolean;
  autoMoveCheckedToEnd: boolean;
  trimUnnecessaryCodeBlockEmptyLines: boolean;

  // Markdown syntax & Typora-style indentation
  renderNonMdAsMarkdown: boolean; // default false: non-.md files (e.g. .txt) render as clean paper plain text without Markdown syntax parsing
  indentWidth: 1 | 2 | 3 | 4; // list nested indentation spaces
  alignListIndentation: boolean; // align sub-items / continuation lines with text
  preferLooseListItem: boolean;
  bulletListMarker: BulletListMarker;
  orderListDelimiter: OrderListDelimiter;
  frontmatterType: FrontmatterType;
  superSubScript: boolean;
  footnote: boolean;
  math: boolean;
  disableHtml: boolean;

  // Image paste / drop rules (Typora + MarkText parity)
  imageInsertMode: ImageInsertMode;
  imageCustomFolder: string; // relative path like ./images or ./${filename}.images
  imagePreferRelativePath: boolean;
  imageUseDotSlashPrefix: boolean;
  imageEscapeUrl: boolean;
  imageApplyToPasted: boolean;
  imageApplyToDropped: boolean;
}

export const DEFAULT_PREFERENCES: EditorPreferences = {
  theme: 'light',
  paperWidth: 'normal',
  fontSize: 16,
  lineHeight: 1.75,
  readOnlyMode: false,
  autoSave: false,
  autoSaveDelayMs: 2500,
  defaultLineEnding: 'LF',
  defaultFileExtension: '.md',

  tabSize: 4,
  codeBlockLineNumbers: true,
  autoPairBracket: true,
  autoPairMarkdownSyntax: true,
  autoPairQuote: true,
  spellcheckEnabled: false,
  hideQuickInsertHint: false,
  autoMoveCheckedToEnd: false,
  trimUnnecessaryCodeBlockEmptyLines: false,

  renderNonMdAsMarkdown: false,
  indentWidth: 2,
  alignListIndentation: false,
  preferLooseListItem: false,
  bulletListMarker: '-',
  orderListDelimiter: '.',
  frontmatterType: '-',
  superSubScript: true,
  footnote: true,
  math: true,
  disableHtml: false,

  imageInsertMode: 'doc-assets',
  imageCustomFolder: './images',
  imagePreferRelativePath: true,
  imageUseDotSlashPrefix: true,
  imageEscapeUrl: false,
  imageApplyToPasted: true,
  imageApplyToDropped: true,
};

const PREFS_STORAGE_KEY = 'marklane:preferences:v1';

function safeGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  } catch {
    // ignore storage-disabled webviews
  }
}

export function sanitizePreferences(raw: Partial<EditorPreferences> | null | undefined): EditorPreferences {
  const src = raw && typeof raw === 'object' ? raw : {};
  const theme: ThemeId =
    src.theme === 'light' || src.theme === 'sepia' || src.theme === 'dark'
      ? src.theme
      : DEFAULT_PREFERENCES.theme;
  const paperWidth: PaperWidth =
    src.paperWidth === 'compact' || src.paperWidth === 'normal' || src.paperWidth === 'wide'
      ? src.paperWidth
      : DEFAULT_PREFERENCES.paperWidth;
  const fontSize =
    typeof src.fontSize === 'number' && Number.isFinite(src.fontSize)
      ? Math.min(22, Math.max(13, Math.round(src.fontSize)))
      : DEFAULT_PREFERENCES.fontSize;
  const lineHeight =
    typeof src.lineHeight === 'number' && Number.isFinite(src.lineHeight)
      ? Math.min(2.2, Math.max(1.4, Math.round(src.lineHeight * 20) / 20))
      : DEFAULT_PREFERENCES.lineHeight;
  const autoSaveDelayMs =
    typeof src.autoSaveDelayMs === 'number' && Number.isFinite(src.autoSaveDelayMs)
      ? Math.min(10000, Math.max(1000, Math.round(src.autoSaveDelayMs / 500) * 500))
      : DEFAULT_PREFERENCES.autoSaveDelayMs;
  const tabSize: 2 | 4 = src.tabSize === 2 ? 2 : 4;
  const indentWidth: 1 | 2 | 3 | 4 =
    src.indentWidth === 1 || src.indentWidth === 2 || src.indentWidth === 3 || src.indentWidth === 4
      ? src.indentWidth
      : DEFAULT_PREFERENCES.indentWidth;
  const bulletListMarker: BulletListMarker =
    src.bulletListMarker === '-' || src.bulletListMarker === '*' || src.bulletListMarker === '+'
      ? src.bulletListMarker
      : DEFAULT_PREFERENCES.bulletListMarker;
  const orderListDelimiter: OrderListDelimiter =
    src.orderListDelimiter === '.' || src.orderListDelimiter === ')'
      ? src.orderListDelimiter
      : DEFAULT_PREFERENCES.orderListDelimiter;
  const frontmatterType: FrontmatterType =
    src.frontmatterType === '-' ||
    src.frontmatterType === '+' ||
    src.frontmatterType === ';' ||
    src.frontmatterType === '{'
      ? src.frontmatterType
      : DEFAULT_PREFERENCES.frontmatterType;
  const imageInsertMode: ImageInsertMode =
    src.imageInsertMode === 'assets-folder' ||
    src.imageInsertMode === 'doc-assets' ||
    src.imageInsertMode === 'same-folder' ||
    src.imageInsertMode === 'custom-folder'
      ? src.imageInsertMode
      : DEFAULT_PREFERENCES.imageInsertMode;
  const rawCustomFolder =
    typeof src.imageCustomFolder === 'string' ? src.imageCustomFolder.trim() : '';

  return {
    theme,
    paperWidth,
    fontSize,
    lineHeight,
    readOnlyMode:
      typeof src.readOnlyMode === 'boolean' ? src.readOnlyMode : DEFAULT_PREFERENCES.readOnlyMode,
    autoSave: typeof src.autoSave === 'boolean' ? src.autoSave : DEFAULT_PREFERENCES.autoSave,
    autoSaveDelayMs,
    defaultLineEnding: src.defaultLineEnding === 'CRLF' ? 'CRLF' : 'LF',
    defaultFileExtension: src.defaultFileExtension === '.txt' ? '.txt' : '.md',

    tabSize,
    codeBlockLineNumbers:
      typeof src.codeBlockLineNumbers === 'boolean'
        ? src.codeBlockLineNumbers
        : DEFAULT_PREFERENCES.codeBlockLineNumbers,
    autoPairBracket:
      typeof src.autoPairBracket === 'boolean'
        ? src.autoPairBracket
        : DEFAULT_PREFERENCES.autoPairBracket,
    autoPairMarkdownSyntax:
      typeof src.autoPairMarkdownSyntax === 'boolean'
        ? src.autoPairMarkdownSyntax
        : DEFAULT_PREFERENCES.autoPairMarkdownSyntax,
    autoPairQuote:
      typeof src.autoPairQuote === 'boolean' ? src.autoPairQuote : DEFAULT_PREFERENCES.autoPairQuote,
    spellcheckEnabled:
      typeof src.spellcheckEnabled === 'boolean'
        ? src.spellcheckEnabled
        : DEFAULT_PREFERENCES.spellcheckEnabled,
    hideQuickInsertHint:
      typeof src.hideQuickInsertHint === 'boolean'
        ? src.hideQuickInsertHint
        : DEFAULT_PREFERENCES.hideQuickInsertHint,
    autoMoveCheckedToEnd:
      typeof src.autoMoveCheckedToEnd === 'boolean'
        ? src.autoMoveCheckedToEnd
        : DEFAULT_PREFERENCES.autoMoveCheckedToEnd,
    trimUnnecessaryCodeBlockEmptyLines:
      typeof src.trimUnnecessaryCodeBlockEmptyLines === 'boolean'
        ? src.trimUnnecessaryCodeBlockEmptyLines
        : DEFAULT_PREFERENCES.trimUnnecessaryCodeBlockEmptyLines,

    renderNonMdAsMarkdown:
      typeof src.renderNonMdAsMarkdown === 'boolean'
        ? src.renderNonMdAsMarkdown
        : DEFAULT_PREFERENCES.renderNonMdAsMarkdown,
    indentWidth,
    alignListIndentation:
      typeof src.alignListIndentation === 'boolean'
        ? src.alignListIndentation
        : DEFAULT_PREFERENCES.alignListIndentation,
    preferLooseListItem:
      typeof src.preferLooseListItem === 'boolean'
        ? src.preferLooseListItem
        : DEFAULT_PREFERENCES.preferLooseListItem,
    bulletListMarker,
    orderListDelimiter,
    frontmatterType,
    superSubScript:
      typeof src.superSubScript === 'boolean'
        ? src.superSubScript
        : DEFAULT_PREFERENCES.superSubScript,
    footnote: typeof src.footnote === 'boolean' ? src.footnote : DEFAULT_PREFERENCES.footnote,
    math: typeof src.math === 'boolean' ? src.math : DEFAULT_PREFERENCES.math,
    disableHtml:
      typeof src.disableHtml === 'boolean' ? src.disableHtml : DEFAULT_PREFERENCES.disableHtml,

    imageInsertMode,
    imageCustomFolder: rawCustomFolder || DEFAULT_PREFERENCES.imageCustomFolder,
    imagePreferRelativePath:
      typeof src.imagePreferRelativePath === 'boolean'
        ? src.imagePreferRelativePath
        : DEFAULT_PREFERENCES.imagePreferRelativePath,
    imageUseDotSlashPrefix:
      typeof src.imageUseDotSlashPrefix === 'boolean'
        ? src.imageUseDotSlashPrefix
        : DEFAULT_PREFERENCES.imageUseDotSlashPrefix,
    imageEscapeUrl:
      typeof src.imageEscapeUrl === 'boolean'
        ? src.imageEscapeUrl
        : DEFAULT_PREFERENCES.imageEscapeUrl,
    imageApplyToPasted:
      typeof src.imageApplyToPasted === 'boolean'
        ? src.imageApplyToPasted
        : DEFAULT_PREFERENCES.imageApplyToPasted,
    imageApplyToDropped:
      typeof src.imageApplyToDropped === 'boolean'
        ? src.imageApplyToDropped
        : DEFAULT_PREFERENCES.imageApplyToDropped,
  };
}

export function loadPreferences(): { prefs: EditorPreferences; hasSavedTheme: boolean } {
  const savedJson = safeGet(PREFS_STORAGE_KEY);
  if (savedJson) {
    try {
      const parsed = JSON.parse(savedJson) as Partial<EditorPreferences>;
      return {
        prefs: sanitizePreferences(parsed),
        hasSavedTheme: Boolean(parsed && typeof parsed.theme === 'string'),
      };
    } catch {
      // fall through to legacy keys
    }
  }

  // Migrate legacy keys seamlessly
  const legacyTheme = safeGet('fnos-md:theme') as ThemeId | null;
  const legacyWidth = safeGet('fnos-md:width') as PaperWidth | null;
  const legacyAutoSave = safeGet('fnos-md:autosave');
  return {
    prefs: sanitizePreferences({
      theme: legacyTheme ?? undefined,
      paperWidth: legacyWidth ?? undefined,
      autoSave: legacyAutoSave === null ? undefined : legacyAutoSave === '1',
    }),
    hasSavedTheme: Boolean(legacyTheme),
  };
}

export function savePreferences(prefs: EditorPreferences): void {
  safeSet(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  // Keep legacy keys in sync for smooth rollback compatibility
  safeSet('fnos-md:theme', prefs.theme);
  safeSet('fnos-md:width', prefs.paperWidth);
  safeSet('fnos-md:autosave', prefs.autoSave ? '1' : '0');
}

/**
 * Generates live Markdown indentation preview matching Typora's indentation setting widget.
 */
export function buildIndentationPreview(
  indentWidth: 1 | 2 | 3 | 4,
  alignListIndentation: boolean,
  bulletMarker: BulletListMarker,
  orderDelimiter: OrderListDelimiter,
): string {
  const level1 = `${bulletMarker} List item`;
  // Bullet marker `- ` has width 2; CommonMark requires child lists to indent at least marker width (2)
  const subIndentLen = alignListIndentation ? 2 : Math.max(2, indentWidth);
  const subIndent = ' '.repeat(subIndentLen);
  const subBullet = `${subIndent}1${orderDelimiter} sub-bullet`;
  // Continuation prose inside `1. ` aligns to marker width (+3) so repeated saves stay idempotent
  const contIndent = ' '.repeat(subIndentLen + 3);
  const line2 = `${contIndent}line2`;
  return `> Quote\n${level1}\n${subBullet}\n${line2}`;
}
