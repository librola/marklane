import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { Compartment } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export interface SourceEditorHandle {
  openSearch: () => void;
}

export interface SourceEditorProps {
  docKey: string;
  value: string;
  editable: boolean;
  isDark: boolean;
  largeFileMode: boolean;
  plainTextMode?: boolean;
  tabSize?: number;
  fontSize?: number;
  lineHeight?: number;
  onChange: (next: string) => void;
  onScrollRatio?: (ratio: number) => void;
  externalScrollRatio?: number | null;
  jumpToLine?: { line: number; seq: number } | null;
  onUploadImage?: (file: File) => Promise<string | null>;
  imageApplyToPasted?: boolean;
  imageApplyToDropped?: boolean;
  onFocusPane?: () => void;
}

/**
 * Lazy-loaded CodeMirror 6 source / plain-text editor.
 * - Reads latestValueRef & pendingJumpRef after async chunk import so no edits or jumps are lost.
 * - Uses Compartments for isDark & editable so theme switches preserve undo history and cursor.
 */
export const SourceEditor = forwardRef<SourceEditorHandle, SourceEditorProps>(
  (
    {
      docKey,
      value,
      editable,
      isDark,
      largeFileMode,
      plainTextMode = false,
      tabSize = 4,
      fontSize = 14,
      lineHeight = 1.7,
      onChange,
      onScrollRatio,
      externalScrollRatio,
      jumpToLine,
      onUploadImage,
      imageApplyToPasted = true,
      imageApplyToDropped = true,
      onFocusPane,
    },
    ref,
  ) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const cmModulesRef = useRef<{
    cmView: typeof import('@codemirror/view');
    cmState: typeof import('@codemirror/state');
    cmLang: typeof import('@codemirror/language');
    cmSearch: typeof import('@codemirror/search');
    themeComp: Compartment;
    editableComp: Compartment;
    highlightComp: Compartment;
    indentComp: Compartment;
    darkHighlightStyle: import('@codemirror/language').HighlightStyle;
  } | null>(null);

  const latestValueRef = useRef<string>(value);
  const lastEmittedRef = useRef<string>(value);
  const pendingJumpRef = useRef<{ line: number; seq: number } | null>(jumpToLine ?? null);
  const onChangeRef = useRef(onChange);
  const onScrollRef = useRef(onScrollRatio);
  const onUploadRef = useRef(onUploadImage);
  const applyPastedRef = useRef(imageApplyToPasted);
  const applyDroppedRef = useRef(imageApplyToDropped);
  const onFocusPaneRef = useRef(onFocusPane);
  const editableRef = useRef(editable);
  const isDarkRef = useRef(isDark);
  const tabSizeRef = useRef(tabSize);
  const fontSizeRef = useRef(fontSize);
  const lineHeightRef = useRef(lineHeight);
  const syncingRef = useRef(false);

  latestValueRef.current = value;
  onChangeRef.current = onChange;
  onScrollRef.current = onScrollRatio;
  onUploadRef.current = onUploadImage;
  applyPastedRef.current = imageApplyToPasted;
  applyDroppedRef.current = imageApplyToDropped;
  onFocusPaneRef.current = onFocusPane;
  editableRef.current = editable;
  isDarkRef.current = isDark;
  tabSizeRef.current = tabSize;
  fontSizeRef.current = fontSize;
  lineHeightRef.current = lineHeight;

  useImperativeHandle(
    ref,
    () => ({
      openSearch() {
        const view = viewRef.current;
        const mods = cmModulesRef.current;
        if (!view || !mods) return;
        view.focus();
        mods.cmSearch.openSearchPanel(view);
      },
    }),
    [],
  );

  const buildThemeExt = (
    cmView: typeof import('@codemirror/view'),
    dark: boolean,
    fSize: number,
    lHeight: number,
    isPlainText: boolean,
  ) => {
    if (isPlainText) {
      return cmView.EditorView.theme(
        {
          '&': {
            height: '100%',
            fontSize: `${fSize}px`,
            backgroundColor: 'var(--desk-bg)',
            color: 'var(--text-primary)',
          },
          '&.cm-focused': {
            outline: 'none',
          },
          '.cm-scroller': {
            fontFamily: 'var(--font-sans)',
            lineHeight: String(lHeight),
            padding: '20px 24px 0',
            boxSizing: 'border-box',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-start',
          },
          '.cm-content': {
            width: '100%',
            maxWidth: 'var(--paper-max)',
            flex: '0 1 var(--paper-max)',
            minHeight: 'calc(100% - 40px)',
            marginBottom: '64px',
            padding: '40px 48px 72px',
            backgroundColor: 'var(--paper-bg)',
            borderRadius: '14px',
            boxShadow: 'var(--shadow-paper)',
            border: '1px solid var(--border-subtle)',
            boxSizing: 'border-box',
            caretColor: 'var(--accent)',
          },
          '.cm-line': {
            padding: '0',
          },
          '.cm-cursor': {
            borderLeftColor: 'var(--accent)',
          },
        },
        { dark },
      );
    }
    return cmView.EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: `${Math.max(12, Math.min(22, fSize - 1))}px`,
          backgroundColor: 'transparent',
          color: 'var(--text-primary)',
        },
        '.cm-scroller': {
          fontFamily: 'var(--font-mono)',
          lineHeight: String(lHeight),
          padding: '24px 16px 64px',
        },
        '.cm-gutters': {
          backgroundColor: 'transparent',
          color: 'var(--text-muted)',
          borderRight: '1px solid var(--border-subtle)',
        },
        '.cm-activeLine': {
          backgroundColor: 'var(--surface-hover)',
        },
        '.cm-cursor': {
          borderLeftColor: 'var(--accent)',
        },
      },
      { dark },
    );
  };

  useEffect(() => {
    let destroyed = false;
    let scrollerEl: HTMLElement | null = null;

    const handleScroll = () => {
      if (syncingRef.current || !scrollerEl || !onScrollRef.current) return;
      const max = scrollerEl.scrollHeight - scrollerEl.clientHeight;
      if (max > 0) onScrollRef.current(scrollerEl.scrollTop / max);
    };

    async function mount() {
      if (!hostRef.current) return;
      const [cmView, cmState, cmCmds, cmSearch, cmLang, cmMd, lezerHighlight] = await Promise.all([
        import('@codemirror/view'),
        import('@codemirror/state'),
        import('@codemirror/commands'),
        import('@codemirror/search'),
        import('@codemirror/language'),
        import('@codemirror/lang-markdown'),
        import('@lezer/highlight'),
      ]);

      if (destroyed || !hostRef.current) return;

      const themeComp = new cmState.Compartment();
      const editableComp = new cmState.Compartment();
      const highlightComp = new cmState.Compartment();
      const indentComp = new cmState.Compartment();

      const t = lezerHighlight.tags;
      const darkHighlightStyle = cmLang.HighlightStyle.define([
        { tag: t.heading, color: '#93c5fd', fontWeight: '700' },
        { tag: [t.strong], color: '#f3f4f6', fontWeight: '700' },
        { tag: [t.emphasis], color: '#e5e7eb', fontStyle: 'italic' },
        { tag: [t.link, t.url], color: '#60a5fa', textDecoration: 'underline' },
        { tag: [t.monospace, t.string], color: '#86efac' },
        { tag: [t.quote, t.comment, t.meta], color: '#9ca3af' },
        { tag: [t.keyword, t.operator, t.punctuation], color: '#c4b5fd' },
        { tag: [t.number, t.bool, t.atom], color: '#fbbf24' },
        { tag: [t.strikethrough], textDecoration: 'line-through', color: '#9ca3af' },
      ]);

      // Remove Mod-/ (toggleComment) so Ctrl/Cmd+/ switches Source/WYSIWYG cleanly without inserting <!-- -->
      const filteredDefaultKeymap = cmCmds.defaultKeymap.filter((b) => b.key !== 'Mod-/');

      const extensions = [
        ...(!plainTextMode ? [cmView.lineNumbers(), cmView.highlightActiveLine()] : []),
        cmView.EditorView.lineWrapping,
        cmCmds.history(),
        cmSearch.search(),
        cmView.keymap.of([
          ...filteredDefaultKeymap,
          ...cmCmds.historyKeymap,
          ...cmSearch.searchKeymap,
          cmCmds.indentWithTab,
        ]),
        editableComp.of([
          cmState.EditorState.readOnly.of(!editableRef.current),
          cmView.EditorView.editable.of(editableRef.current),
        ]),
        indentComp.of([
          cmState.EditorState.tabSize.of(tabSizeRef.current),
          cmLang.indentUnit.of(' '.repeat(tabSizeRef.current)),
        ]),
        cmView.EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextText = update.state.doc.toString();
            lastEmittedRef.current = nextText;
            onChangeRef.current(nextText);
          }
        }),
        cmView.EditorView.domEventHandlers({
          focus() {
            onFocusPaneRef.current?.();
            return false;
          },
          paste(event, view) {
            if (plainTextMode || !editableRef.current || !onUploadRef.current) {
              return false;
            }
            const items = event.clipboardData?.items;
            if (!items) return false;
            const imageFiles: File[] = [];
            for (const item of Array.from(items)) {
              if (item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) imageFiles.push(file);
              }
            }
            if (imageFiles.length === 0) return false;
            if (!applyPastedRef.current) {
              const hasTextFallback =
                Boolean(event.clipboardData?.getData('text/plain')) ||
                Boolean(event.clipboardData?.getData('text/html'));
              if (!hasTextFallback) {
                event.preventDefault();
                return true;
              }
              return false;
            }
            event.preventDefault();
            const fromPos = view.state.selection.main.from;
            const toPos = view.state.selection.main.to;
            void (async () => {
              const snippets: string[] = [];
              for (const file of imageFiles) {
                if (!editableRef.current || viewRef.current !== view) return;
                const relPath = await onUploadRef.current?.(file);
                if (relPath) {
                  const alt =
                    ((file.name || 'image').replace(/\.[^.]+$/, '') || 'image')
                      .replace(/[\[\]\r\n]/g, '')
                      .trim() || 'image';
                  snippets.push(`![${alt}](${relPath})`);
                }
              }
              if (!editableRef.current || viewRef.current !== view || snippets.length === 0) return;
              const docLen = view.state.doc.length;
              const safeFrom = Math.min(fromPos, docLen);
              const safeTo = Math.min(Math.max(safeFrom, toPos), docLen);
              const joined = snippets.join('\n');
              view.dispatch({
                changes: { from: safeFrom, to: safeTo, insert: joined },
                selection: { anchor: safeFrom + joined.length },
              });
            })();
            return true;
          },
          drop(event, view) {
            const files = event.dataTransfer?.files;
            if (!files || files.length === 0) return false;
            event.preventDefault();
            if (plainTextMode || !editableRef.current || !onUploadRef.current || !applyDroppedRef.current) {
              return true;
            }
            const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
            if (imageFiles.length === 0) return true;
            const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
            void (async () => {
              const snippets: string[] = [];
              for (const file of imageFiles) {
                if (!editableRef.current || viewRef.current !== view) return;
                const relPath = await onUploadRef.current?.(file);
                if (relPath) {
                  const alt =
                    ((file.name || 'image').replace(/\.[^.]+$/, '') || 'image')
                      .replace(/[\[\]\r\n]/g, '')
                      .trim() || 'image';
                  snippets.push(`![${alt}](${relPath})`);
                }
              }
              if (!editableRef.current || viewRef.current !== view || snippets.length === 0) return;
              const safePos = Math.min(dropPos, view.state.doc.length);
              const joined = snippets.join('\n') + '\n';
              view.dispatch({
                changes: { from: safePos, to: safePos, insert: joined },
                selection: { anchor: safePos + joined.length },
              });
            })();
            return true;
          },
        }),
        themeComp.of(
          buildThemeExt(
            cmView,
            isDarkRef.current,
            fontSizeRef.current,
            lineHeightRef.current,
            plainTextMode,
          ),
        ),
      ];

      if (!largeFileMode && !plainTextMode) {
        extensions.push(
          cmMd.markdown(),
          highlightComp.of(
            cmLang.syntaxHighlighting(
              isDarkRef.current ? darkHighlightStyle : cmLang.defaultHighlightStyle,
              { fallback: true },
            ),
          ),
          cmLang.bracketMatching(),
        );
      }

      // Always read latestValueRef after async dynamic import!
      const initialDoc = latestValueRef.current;
      const state = cmState.EditorState.create({
        doc: initialDoc,
        extensions,
      });

      const view = new cmView.EditorView({
        state,
        parent: hostRef.current,
      });
      viewRef.current = view;
      cmModulesRef.current = {
        cmView,
        cmState,
        cmLang,
        cmSearch,
        themeComp,
        editableComp,
        highlightComp,
        indentComp,
        darkHighlightStyle,
      };
      lastEmittedRef.current = initialDoc;
      scrollerEl = view.scrollDOM;
      scrollerEl.addEventListener('scroll', handleScroll, { passive: true });

      if (pendingJumpRef.current && pendingJumpRef.current.line >= 1) {
        const clamped = Math.min(view.state.doc.lines, Math.max(1, pendingJumpRef.current.line));
        const lineInfo = view.state.doc.line(clamped);
        view.dispatch({ selection: { anchor: lineInfo.from }, scrollIntoView: true });
        pendingJumpRef.current = null;
      }
    }

    void mount();

    return () => {
      destroyed = true;
      if (scrollerEl) {
        scrollerEl.removeEventListener('scroll', handleScroll);
      }
      viewRef.current?.destroy();
      viewRef.current = null;
      cmModulesRef.current = null;
    };
  }, [docKey, largeFileMode, plainTextMode]);

  // Dynamically reconfigure theme without destroying EditorView or undo stack
  useEffect(() => {
    const view = viewRef.current;
    const mods = cmModulesRef.current;
    if (!view || !mods) return;
    const effects = [
      mods.themeComp.reconfigure(buildThemeExt(mods.cmView, isDark, fontSize, lineHeight, plainTextMode)),
    ];
    if (!largeFileMode && !plainTextMode) {
      effects.push(
        mods.highlightComp.reconfigure(
          mods.cmLang.syntaxHighlighting(
            isDark ? mods.darkHighlightStyle : mods.cmLang.defaultHighlightStyle,
            { fallback: true },
          ),
        ),
      );
    }
    view.dispatch({
      effects,
    });
  }, [isDark, fontSize, lineHeight, largeFileMode, plainTextMode]);

  // Dynamically reconfigure tabSize / indentUnit without losing undo history
  useEffect(() => {
    const view = viewRef.current;
    const mods = cmModulesRef.current;
    if (!view || !mods) return;
    view.dispatch({
      effects: mods.indentComp.reconfigure([
        mods.cmState.EditorState.tabSize.of(tabSize),
        mods.cmLang.indentUnit.of(' '.repeat(tabSize)),
      ]),
    });
  }, [tabSize]);

  // Dynamically reconfigure editable without destroying EditorView or undo stack
  useEffect(() => {
    const view = viewRef.current;
    const mods = cmModulesRef.current;
    if (!view || !mods) return;
    view.dispatch({
      effects: mods.editableComp.reconfigure([
        mods.cmState.EditorState.readOnly.of(!editable),
        mods.cmView.EditorView.editable.of(editable),
      ]),
    });
  }, [editable]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastEmittedRef.current) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    lastEmittedRef.current = value;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || externalScrollRatio === null || externalScrollRatio === undefined) return;
    const scroller = view.scrollDOM;
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (max <= 0) return;
    syncingRef.current = true;
    scroller.scrollTop = externalScrollRatio * max;
    const timer = window.setTimeout(() => {
      syncingRef.current = false;
    }, 60);
    return () => window.clearTimeout(timer);
  }, [externalScrollRatio]);

  useEffect(() => {
    if (!jumpToLine || jumpToLine.line < 1) return;
    const view = viewRef.current;
    if (!view) {
      pendingJumpRef.current = jumpToLine;
      return;
    }
    const lineCount = view.state.doc.lines;
    const clamped = Math.min(lineCount, Math.max(1, jumpToLine.line));
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      scrollIntoView: true,
    });
    pendingJumpRef.current = null;
  }, [jumpToLine]);

  return (
    <div
      ref={hostRef}
      className={`fnos-source-editor${plainTextMode ? ' plain-text-paper' : ''}${!editable ? ' is-readonly' : ''}`}
    />
  );
});

SourceEditor.displayName = 'SourceEditor';
