import React, { useEffect, useRef } from 'react';
import type { Compartment } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export interface SourceEditorProps {
  docKey: string;
  value: string;
  editable: boolean;
  isDark: boolean;
  largeFileMode: boolean;
  plainTextMode?: boolean;
  onChange: (next: string) => void;
  onScrollRatio?: (ratio: number) => void;
  externalScrollRatio?: number | null;
  jumpToLine?: { line: number; seq: number } | null;
}

/**
 * Lazy-loaded CodeMirror 6 source / plain-text editor.
 * - Reads latestValueRef & pendingJumpRef after async chunk import so no edits or jumps are lost.
 * - Uses Compartments for isDark & editable so theme switches preserve undo history and cursor.
 */
export const SourceEditor: React.FC<SourceEditorProps> = ({
  docKey,
  value,
  editable,
  isDark,
  largeFileMode,
  plainTextMode = false,
  onChange,
  onScrollRatio,
  externalScrollRatio,
  jumpToLine,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const cmModulesRef = useRef<{
    cmView: typeof import('@codemirror/view');
    cmState: typeof import('@codemirror/state');
    themeComp: Compartment;
    editableComp: Compartment;
  } | null>(null);

  const latestValueRef = useRef<string>(value);
  const lastEmittedRef = useRef<string>(value);
  const pendingJumpRef = useRef<{ line: number; seq: number } | null>(jumpToLine ?? null);
  const onChangeRef = useRef(onChange);
  const onScrollRef = useRef(onScrollRatio);
  const editableRef = useRef(editable);
  const isDarkRef = useRef(isDark);
  const syncingRef = useRef(false);

  latestValueRef.current = value;
  onChangeRef.current = onChange;
  onScrollRef.current = onScrollRatio;
  editableRef.current = editable;
  isDarkRef.current = isDark;

  const buildThemeExt = (cmView: typeof import('@codemirror/view'), dark: boolean) =>
    cmView.EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: '14px',
          backgroundColor: 'transparent',
          color: 'var(--text-primary)',
        },
        '.cm-scroller': {
          fontFamily: 'var(--font-mono)',
          lineHeight: '1.7',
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
      const [cmView, cmState, cmCmds, cmSearch, cmLang, cmMd] = await Promise.all([
        import('@codemirror/view'),
        import('@codemirror/state'),
        import('@codemirror/commands'),
        import('@codemirror/search'),
        import('@codemirror/language'),
        import('@codemirror/lang-markdown'),
      ]);

      if (destroyed || !hostRef.current) return;

      const themeComp = new cmState.Compartment();
      const editableComp = new cmState.Compartment();

      const extensions = [
        cmView.lineNumbers(),
        cmView.highlightActiveLine(),
        cmView.EditorView.lineWrapping,
        cmCmds.history(),
        cmSearch.search(),
        cmView.keymap.of([
          ...cmCmds.defaultKeymap,
          ...cmCmds.historyKeymap,
          ...cmSearch.searchKeymap,
          cmCmds.indentWithTab,
        ]),
        editableComp.of([
          cmState.EditorState.readOnly.of(!editableRef.current),
          cmView.EditorView.editable.of(editableRef.current),
        ]),
        cmView.EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextText = update.state.doc.toString();
            lastEmittedRef.current = nextText;
            onChangeRef.current(nextText);
          }
        }),
        themeComp.of(buildThemeExt(cmView, isDarkRef.current)),
      ];

      if (!largeFileMode && !plainTextMode) {
        extensions.push(
          cmMd.markdown(),
          cmLang.syntaxHighlighting(cmLang.defaultHighlightStyle, { fallback: true }),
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
      cmModulesRef.current = { cmView, cmState, themeComp, editableComp };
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
    view.dispatch({
      effects: mods.themeComp.reconfigure(buildThemeExt(mods.cmView, isDark)),
    });
  }, [isDark]);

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

  return <div ref={hostRef} className="fnos-source-editor" />;
};
