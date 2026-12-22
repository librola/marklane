import React, { useEffect, useRef } from 'react';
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
 * Lazy-loaded CodeMirror 6 source editor.
 * Scopes undo history per `docKey` and disables heavy highlighting on >2 MiB large files.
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
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const onScrollRef = useRef(onScrollRatio);
  const syncingRef = useRef(false);

  onChangeRef.current = onChange;
  onScrollRef.current = onScrollRatio;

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
        cmState.EditorState.readOnly.of(!editable),
        cmView.EditorView.editable.of(editable),
        cmView.EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextText = update.state.doc.toString();
            lastEmittedRef.current = nextText;
            onChangeRef.current(nextText);
          }
        }),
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
          { dark: isDark },
        ),
      ];

      if (!largeFileMode && !plainTextMode) {
        extensions.push(
          cmMd.markdown(),
          cmLang.syntaxHighlighting(cmLang.defaultHighlightStyle, { fallback: true }),
          cmLang.bracketMatching(),
        );
      }

      const state = cmState.EditorState.create({
        doc: value,
        extensions,
      });

      const view = new cmView.EditorView({
        state,
        parent: hostRef.current,
      });
      viewRef.current = view;
      lastEmittedRef.current = value;
      scrollerEl = view.scrollDOM;
      scrollerEl.addEventListener('scroll', handleScroll, { passive: true });
    }

    void mount();

    return () => {
      destroyed = true;
      if (scrollerEl) {
        scrollerEl.removeEventListener('scroll', handleScroll);
      }
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, [docKey, editable, isDark, largeFileMode, plainTextMode]);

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
    const view = viewRef.current;
    if (!view || !jumpToLine || jumpToLine.line < 1) return;
    const lineCount = view.state.doc.lines;
    const clamped = Math.min(lineCount, Math.max(1, jumpToLine.line));
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      scrollIntoView: true,
    });
  }, [jumpToLine]);

  return <div ref={hostRef} className="fnos-source-editor" />;
};
