import React, { useEffect, useRef, useState } from 'react';
import {
  CodeBlockLanguageSelector,
  EmojiSelector,
  FootnoteTool,
  ImageEditTool,
  ImageResizeBar,
  ImageToolBar,
  InlineFormatToolbar,
  LinkTools,
  Muya,
  ParagraphFrontButton,
  ParagraphFrontMenu,
  ParagraphQuickInsertMenu,
  PreviewToolBar,
  TableColumnToolbar,
  TableDragBar,
  TableRowColumMenu,
  en,
  zh,
} from '@muyajs/core';
import '@muyajs/core/lib/core.css';
import { api } from '../api/client';
import { openSafeExternalUrl } from '../fnos/trimBridge';
import { resolveWysiwygShortcut } from './editorShortcuts';

export interface WysiwygEditorProps {
  markdown: string;
  docKey: string;
  docPath: string | null;
  editable: boolean;
  isDark: boolean;
  focusMode: boolean;
  typewriterMode: boolean;
  onChangeMarkdown: (nextMarkdown: string) => void;
  onScrollRatio?: (ratio: number) => void;
  externalScrollRatio?: number | null;
  headingJump?: { index: number; seq: number } | null;
  onUploadImage?: (file: File) => Promise<string | null>;
  onRequestAuthorizeParentDir: (parentDir: string, semanticParentDir?: string) => void;
}

const COMPLETE_ZH_LOCALE = {
  name: 'zh',
  resource: {
    ...en.resource,
    ...zh.resource,
    'Click to add an image': '点击添加图片',
    'Load image failed': '图片加载失败',
  },
};

function registerMuyaPluginsOnce() {
  // Always deduplicate against static Muya.plugins (protects against Vite HMR accumulation)
  const existing = (Muya as unknown as { plugins: Array<{ plugin: { pluginName?: string } }> }).plugins;
  if (Array.isArray(existing)) {
    existing.length = 0;
  }

  Muya.use(EmojiSelector);
  Muya.use(FootnoteTool);
  Muya.use(InlineFormatToolbar);
  Muya.use(ImageToolBar);
  Muya.use(ImageResizeBar);
  Muya.use(ImageEditTool);
  Muya.use(CodeBlockLanguageSelector);
  Muya.use(LinkTools, {
    jumpClick: (linkInfo: { href?: string | null } | null) => {
      const href = linkInfo?.href;
      if (href && /^https?:\/\//i.test(href)) {
        void openSafeExternalUrl(href);
      }
    },
  });
  Muya.use(ParagraphFrontButton);
  Muya.use(ParagraphFrontMenu);
  Muya.use(ParagraphQuickInsertMenu);
  Muya.use(TableColumnToolbar);
  Muya.use(TableDragBar);
  Muya.use(TableRowColumMenu);
  Muya.use(PreviewToolBar);
}

function resolveLocalImageProxyUrl(rawSrc: string, currentDocPath: string | null): string | null {
  if (!rawSrc || !currentDocPath) return null;
  let stripped = rawSrc.trim().replace(/^file:\/\//i, '');
  if (stripped.startsWith('<') && stripped.endsWith('>') && stripped.length > 2) {
    stripped = stripped.slice(1, -1).trim();
  }
  if (!stripped || /^(?:https?:|data:|blob:|\/app\/fnos-md-editor\/api\/image)/i.test(stripped)) {
    return null;
  }
  return api.buildImageProxyUrl(currentDocPath, stripped);
}

function rewriteVNodeImageSrc(node: unknown, currentDocPath: string | null): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) rewriteVNodeImageSrc(child, currentDocPath);
    return;
  }
  const vnode = node as {
    sel?: string;
    data?: { props?: { src?: string } };
    children?: unknown[];
  };
  if (vnode.sel?.startsWith('img') && vnode.data?.props?.src) {
    const proxied = resolveLocalImageProxyUrl(vnode.data.props.src, currentDocPath);
    if (proxied) {
      vnode.data.props.src = proxied;
    }
  }
  if (Array.isArray(vnode.children)) {
    for (const child of vnode.children) rewriteVNodeImageSrc(child, currentDocPath);
  }
}

function cleanupMuyaUiPlugins(muya: Muya): void {
  try {
    muya.ui?.hideAllFloatTools();
  } catch {
    // ignore
  }
  const plugins = (muya as unknown as {
    _uiPlugins?: Record<
      string,
      {
        hide?: () => void;
        destroy?: () => void;
        floatBox?: HTMLElement | null;
        _floatBox?: HTMLElement | null;
        _container?: HTMLElement | null;
        container?: HTMLElement | null;
        _ghost?: HTMLElement | null;
        _shadow?: HTMLElement | null;
      }
    >;
  })._uiPlugins;
  if (plugins) {
    for (const plugin of Object.values(plugins)) {
      if (!plugin) continue;
      try {
        plugin.hide?.();
        plugin.destroy?.();
      } catch {
        // ignore plugin cleanup error
      }
      for (const node of [
        plugin.floatBox,
        plugin._floatBox,
        plugin._container,
        plugin.container,
        plugin._ghost,
        plugin._shadow,
      ]) {
        if (node && node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
    }
  }
  if (document.body.style.cursor === 'grabbing') {
    document.body.style.cursor = '';
  }
}

function syncReadOnlyDom(root: HTMLElement, editable: boolean): void {
  root.setAttribute('contenteditable', editable ? 'true' : 'false');
  if (editable) {
    root.classList.remove('mu-readonly');
    root.classList.add('mu-show-quick-insert-hint');
  } else {
    root.classList.add('mu-readonly');
    root.classList.remove('mu-show-quick-insert-hint');
  }
  const contentNodes = root.querySelectorAll<HTMLElement>(
    '.mu-content, [contenteditable="true"], [contenteditable="false"]',
  );
  for (const el of contentNodes) {
    if (el.classList.contains('mu-diagram-preview') || el.classList.contains('mu-math-preview') || el.classList.contains('mu-html-preview')) {
      continue;
    }
    if (el.classList.contains('mu-content')) {
      el.setAttribute('contenteditable', editable ? 'true' : 'false');
    }
  }
}

function rewriteHtmlPreviewImages(root: HTMLElement, currentDocPath: string | null): void {
  if (!currentDocPath) return;
  const imgs = root.querySelectorAll<HTMLImageElement>('.mu-html-preview img');
  for (const img of imgs) {
    const raw = img.getAttribute('src') || '';
    const proxied = resolveLocalImageProxyUrl(raw, currentDocPath);
    if (proxied && raw !== proxied) {
      img.setAttribute('src', proxied);
    }
  }
}

interface ImageAuthBanner {
  rawSrc: string;
  parentDir: string;
  semanticParentDir?: string;
}

/**
 * MarkText-aligned WYSIWYG Markdown editor powered by @muyajs/core.
 * Fixes upstream i18n crash, float/ResizeObserver leaks, read-only enforcement,
 * HTML/relative NAS image proxying without per-keystroke GET storms, link navigation,
 * drag-and-drop image upload, and theme updates without wiping undo history.
 */
export const WysiwygEditor: React.FC<WysiwygEditorProps> = ({
  markdown,
  docKey,
  docPath,
  editable,
  isDark,
  focusMode,
  typewriterMode,
  onChangeMarkdown,
  onScrollRatio,
  externalScrollRatio,
  headingJump,
  onUploadImage,
  onRequestAuthorizeParentDir,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const muyaRef = useRef<Muya | null>(null);
  const lastSyncedMdRef = useRef<string>(markdown);
  const syncingExternalScrollRef = useRef(false);
  const lastFloatScrollTopRef = useRef(0);

  const docPathRef = useRef<string | null>(docPath);
  const onChangeRef = useRef(onChangeMarkdown);
  const onUploadRef = useRef(onUploadImage);
  const typewriterRef = useRef(typewriterMode);
  const editableRef = useRef(editable);
  const isDarkRef = useRef(isDark);

  docPathRef.current = docPath;
  onChangeRef.current = onChangeMarkdown;
  onUploadRef.current = onUploadImage;
  typewriterRef.current = typewriterMode;
  editableRef.current = editable;
  isDarkRef.current = isDark;

  const [imageAuthBanner, setImageAuthBanner] = useState<ImageAuthBanner | null>(null);

  // Mount / remount Muya ONLY when document identity/reloadRev changes (never on save or theme toggle)
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let disposed = false;
    registerMuyaPluginsOnce();
    setImageAuthBanner(null);

    const mountDiv = document.createElement('div');
    container.replaceChildren(mountDiv);

    const normalizedInitial = markdown.replace(/\r\n/g, '\n');

    const muya = new Muya(mountDiv, {
      markdown: normalizedInitial,
      math: true,
      footnote: true,
      superSubScript: true,
      frontMatter: true,
      codeBlockLineNumbers: true,
      autoPairBracket: true,
      autoPairMarkdownSyntax: true,
      autoPairQuote: true,
      focusMode,
      mermaidTheme: isDarkRef.current ? 'dark' : 'default',
      vegaTheme: isDarkRef.current ? 'dark' : 'latimes',
      spellcheckEnabled: false,
      hideQuickInsertHint: !editableRef.current,
      disableHtml: false,
    });

    // Register zh AFTER constructor so `muya.i18n.resources.en` stays populated as safe fallback
    muya.locale(COMPLETE_ZH_LOCALE);
    const origTranslate = muya.i18n.t.bind(muya.i18n);
    muya.i18n.t = (key: string) => {
      try {
        return origTranslate(key) || key;
      } catch {
        return key;
      }
    };

    // Track already-probed image URLs so we NEVER issue per-keystroke GET storms
    const probedImages = new Set<string>();

    const probeImageAuthOnce = (proxySrc: string, displayRawSrc: string, ownerDocPath: string) => {
      const key = `${ownerDocPath}::${proxySrc}`;
      if (probedImages.has(key)) return;
      probedImages.add(key);

      // Cheap HEAD first; only fetch JSON details if server returns 403
      void fetch(proxySrc, { method: 'HEAD' })
        .then(async (headRes) => {
          if (disposed || docPathRef.current !== ownerDocPath) return;
          if (headRes.status === 403) {
            const getRes = await fetch(proxySrc, { method: 'GET' });
            if (disposed || docPathRef.current !== ownerDocPath) return;
            const body = (await getRes.json().catch(() => ({}))) as {
              code?: string;
              details?: { parentDir?: string; semanticParentDir?: string };
            };
            if (body.code === 'IMAGE_DIR_NOT_AUTHORIZED' && body.details?.parentDir) {
              setImageAuthBanner({
                rawSrc: displayRawSrc,
                parentDir: body.details.parentDir,
                semanticParentDir: body.details.semanticParentDir,
              });
            }
          }
        })
        .catch(() => undefined);
    };

    // Patch Muya's inlineRenderer BEFORE muya.init() so initial render & re-renders proxy NAS images
    const renderer = (muya.editor?.inlineRenderer as unknown as {
      renderer?: {
        image?: (ctx: { token?: { attrs?: { src?: string } } }) => unknown;
        referenceImage?: (...args: unknown[]) => unknown;
        loadImageAsync?: (
          imageInfo: { src: string; isUnknownType?: boolean },
          attrs: Record<string, unknown>,
          className?: string,
          imageClass?: string,
        ) => unknown;
      };
    })?.renderer;

    if (renderer && typeof renderer.loadImageAsync === 'function') {
      const origLoad = renderer.loadImageAsync.bind(renderer);
      renderer.loadImageAsync = (imageInfo, attrs, className, imageClass) => {
        const rawSrc = imageInfo?.src ?? '';
        const currentDocPath = docPathRef.current;
        const proxySrc = resolveLocalImageProxyUrl(rawSrc, currentDocPath);
        if (proxySrc && currentDocPath) {
          probeImageAuthOnce(proxySrc, rawSrc.replace(/^file:\/\//i, ''), currentDocPath);
          return origLoad({ src: proxySrc, isUnknownType: false }, attrs, className, imageClass);
        }
        return origLoad(imageInfo, attrs, className, imageClass);
      };

      if (typeof renderer.image === 'function') {
        const origImage = renderer.image.bind(renderer);
        renderer.image = (ctx) => {
          const origSrc = ctx?.token?.attrs?.src;
          const currentDocPath = docPathRef.current;
          // For extensions/syntax Muya's hc() rejects (.avif, .bmp, .ico, #fragment, <...>),
          // temporarily map to full http(s) proxy URL so hc() accepts it, then restore token.attrs.src
          let patchedToken = false;
          if (
            origSrc &&
            currentDocPath &&
            !/^(?:https?:|data:|blob:)/i.test(origSrc.trim()) &&
            (!/\.(?:jpeg|jpg|png|gif|svg|webp)(?=\?|$)/i.test(origSrc) ||
              origSrc.includes('#') ||
              (origSrc.startsWith('<') && origSrc.endsWith('>')))
          ) {
            const proxyRel = resolveLocalImageProxyUrl(origSrc, currentDocPath);
            if (proxyRel && ctx.token?.attrs) {
              ctx.token.attrs.src = new URL(proxyRel, window.location.origin).href;
              patchedToken = true;
            }
          }
          try {
            const vnodes = origImage(ctx);
            rewriteVNodeImageSrc(vnodes, currentDocPath);
            return vnodes;
          } finally {
            if (patchedToken && ctx?.token?.attrs && origSrc !== undefined) {
              ctx.token.attrs.src = origSrc;
            }
          }
        };
      }

      if (typeof renderer.referenceImage === 'function') {
        const origRefImage = renderer.referenceImage.bind(renderer);
        renderer.referenceImage = (...args: unknown[]) => {
          const vnodes = origRefImage(...args);
          rewriteVNodeImageSrc(vnodes, docPathRef.current);
          return vnodes;
        };
      }
    }

    muya.init();
    muyaRef.current = muya;
    lastSyncedMdRef.current = normalizedInitial;

    syncReadOnlyDom(muya.domNode, editableRef.current);
    rewriteHtmlPreviewImages(muya.domNode, docPathRef.current);

    // Keep inner .mu-content nodes strictly read-only & proxy HTML-block <img> tags on DOM mutations
    const domObserver = new MutationObserver(() => {
      if (disposed) return;
      if (!editableRef.current) {
        syncReadOnlyDom(muya.domNode, false);
      }
      rewriteHtmlPreviewImages(muya.domNode, docPathRef.current);
    });
    domObserver.observe(muya.domNode, { childList: true, subtree: true });

    const handleJsonChange = () => {
      if (disposed || !editableRef.current) return;
      lastPostEditSel = snapshotMuyaSelection();
      const nextMd = muya.getMarkdown();
      if (nextMd !== lastSyncedMdRef.current) {
        lastSyncedMdRef.current = nextMd;
        onChangeRef.current(nextMd);
      }
    };

    // Upstream @muyajs/core History only updates _selectionStack inside _record() (after edit),
    // causing Cmd/Ctrl+Z to jump to the previous edit's end or line 0. Track real pre-edit cursor!
    type SelectionSnap = {
      anchor: { offset: number };
      focus: { offset: number };
      anchorPath: Array<string | number>;
      focusPath: Array<string | number>;
      isCollapsed?: boolean;
      isSelectionInSameBlock?: boolean;
      direction?: string;
      type?: string;
      anchorBlock?: unknown;
      focusBlock?: unknown;
    };
    type MuyaHistoryInternal = {
      _selectionStack?: unknown[];
      _ignoreChange?: boolean;
      cutoff?: () => void;
    };
    type MuyaJsonStateInternal = {
      _operationCache?: unknown[];
    };

    const snapshotMuyaSelection = (): SelectionSnap | null => {
      const raw = (muya.editor as unknown as {
        selection?: { getSelection?: () => SelectionSnap | null };
      })?.selection?.getSelection?.();
      if (!raw || !raw.anchor || !raw.focus) return null;
      return {
        ...raw,
        anchor: { offset: raw.anchor.offset },
        focus: { offset: raw.focus.offset },
        anchorPath: Array.isArray(raw.anchorPath) ? [...raw.anchorPath] : [],
        focusPath: Array.isArray(raw.focusPath) ? [...raw.focusPath] : [],
      };
    };

    const isSameSelection = (a: SelectionSnap | null, b: SelectionSnap | null): boolean => {
      if (!a || !b) return false;
      return (
        a.anchor.offset === b.anchor.offset &&
        a.focus.offset === b.focus.offset &&
        a.anchorPath.length === b.anchorPath.length &&
        a.anchorPath.every((v, i) => v === b.anchorPath[i]) &&
        a.focusPath.length === b.focusPath.length &&
        a.focusPath.every((v, i) => v === b.focusPath[i])
      );
    };

    let lastPostEditSel: SelectionSnap | null = null;
    let isImeComposing = false;

    const syncHistoryPreEditSelection = (forceCutoff: boolean) => {
      if (disposed || !editableRef.current || isImeComposing) return;
      const editorAny = muya.editor as unknown as {
        history?: MuyaHistoryInternal;
        jsonState?: MuyaJsonStateInternal;
      };
      const history = editorAny?.history;
      const jsonState = editorAny?.jsonState;
      if (!history || history._ignoreChange) return;
      // Do not overwrite pre-edit cursor while an OT operation is already queued for this frame
      if ((jsonState?._operationCache?.length ?? 0) > 0) return;
      const snap = snapshotMuyaSelection();
      if (!snap) return;
      history._selectionStack = [snap];
      if (forceCutoff) {
        history.cutoff?.();
      }
    };

    const handleCompositionStart = () => {
      if (!editableRef.current) return;
      syncHistoryPreEditSelection(true);
      isImeComposing = true;
    };

    const handleCompositionEnd = () => {
      isImeComposing = false;
    };

    const handleMouseUp = () => {
      window.requestAnimationFrame(() => {
        syncHistoryPreEditSelection(true);
      });
    };

    const handleNavKeyUp = (event: KeyboardEvent) => {
      if (
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === 'PageUp' ||
        event.key === 'PageDown'
      ) {
        syncHistoryPreEditSelection(true);
      }
    };

    const handleSelectionChange = () => {
      if (disposed) return;
      if (!editableRef.current) {
        muya.ui?.hideAllFloatTools();
        return;
      }
      if (typewriterRef.current && scrollRef.current) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect.height > 0) {
            const cRect = scrollRef.current.getBoundingClientRect();
            const delta = rect.top - (cRect.top + cRect.height * 0.42);
            if (Math.abs(delta) > 28) {
              scrollRef.current.scrollBy({ top: delta, behavior: 'smooth' });
            }
          }
        }
      }
    };

    const uploadAndInsertImage = (file: File) => {
      if (!editableRef.current || !onUploadRef.current) return;
      const uploadDocPath = docPathRef.current;
      void onUploadRef.current(file).then((relPath) => {
        if (disposed || !relPath || muyaRef.current !== muya || docPathRef.current !== uploadDocPath) {
          return;
        }
        const safeAlt = (file.name?.replace(/\.[^.]+$/, '') || 'image')
          .replace(/[\[\]\r\n]/g, '')
          .trim() || 'image';
        const imgMd = `![${safeAlt}](${relPath})`;

        const activeBlock = muya.editor?.activeContentBlock as unknown as {
          blockName?: string;
          text?: string;
          domNode?: HTMLElement | null;
          getCursor?: () => { start: { offset: number }; end: { offset: number } } | null;
          setCursor?: (start: number, end: number, needUpdate?: boolean) => void;
        } | null;

        const isProseBlock =
          activeBlock &&
          activeBlock.domNode?.isConnected &&
          typeof activeBlock.text === 'string' &&
          typeof activeBlock.setCursor === 'function' &&
          activeBlock.blockName !== 'codeblock.content' &&
          activeBlock.blockName !== 'language-input';

        if (isProseBlock) {
          const cursor = activeBlock.getCursor?.();
          let startOff = cursor?.start?.offset ?? activeBlock.text!.length;
          let endOff = cursor?.end?.offset ?? startOff;
          // Protect ATX heading prefix ("# ", "## ", ...) so image is never inserted before "#"
          if (activeBlock.blockName === 'atxheading.content') {
            const m = activeBlock.text!.match(/^#{1,6}\s+/);
            const minOff = m ? m[0].length : 0;
            if (startOff < minOff) startOff = minOff;
            if (endOff < startOff) endOff = startOff;
          }
          activeBlock.text =
            activeBlock.text!.slice(0, startOff) + imgMd + activeBlock.text!.slice(endOff);
          const nextPos = startOff + imgMd.length;
          activeBlock.setCursor!(nextPos, nextPos, true);
          // Let Muya's rAF json-change commit and emit the updated markdown cleanly
          return;
        }

        const current = muya.getMarkdown();
        const next = current.endsWith('\n')
          ? `${current}\n${imgMd}\n`
          : `${current}\n\n${imgMd}\n`;
        lastSyncedMdRef.current = next;
        muya.setContent(next, true);
        onChangeRef.current(next);
      });
    };

    const handlePaste = (event: ClipboardEvent) => {
      if (!editableRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      syncHistoryPreEditSelection(true);
      if (!onUploadRef.current) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          event.preventDefault();
          event.stopPropagation();
          uploadAndInsertImage(file);
          return;
        }
      }
    };

    const handleCut = (event: ClipboardEvent) => {
      if (!editableRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      syncHistoryPreEditSelection(true);
    };

    const handleBeforeInput = (event: InputEvent) => {
      if (!editableRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Never record mid-IME composition offsets (prevents IndexSizeError on Cmd/Ctrl+Z)
      if (isImeComposing || event.isComposing) return;
      const cur = snapshotMuyaSelection();
      if (cur && !isSameSelection(cur, lastPostEditSel)) {
        syncHistoryPreEditSelection(true);
      } else {
        const history = (muya.editor as unknown as { history?: MuyaHistoryInternal })?.history;
        if (history && (!history._selectionStack || history._selectionStack.length === 0)) {
          syncHistoryPreEditSelection(false);
        }
      }
    };

    const handleKeyDownCapture = (event: KeyboardEvent) => {
      // Never interfere with IME composition or native <input>/<textarea> controls (e.g. image URL box)
      if (isImeComposing || event.isComposing || event.keyCode === 229) return;
      const targetEl = event.target as HTMLElement | null;
      if (targetEl && (targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA')) {
        return;
      }

      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const action = resolveWysiwygShortcut(event, editableRef.current);

      // Read-only mode: block all mutations while preserving navigation, copy & select-all
      if (!editableRef.current) {
        if (action?.type === 'select-all') {
          event.preventDefault();
          event.stopPropagation();
          muya.selectAll();
          return;
        }
        const allowedNav =
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'PageUp' ||
          event.key === 'PageDown' ||
          event.key === 'Home' ||
          event.key === 'End' ||
          event.key === 'Escape' ||
          event.key === 'F11' ||
          (mod && ['c', 'a', 'f', 'p', 'e', 'j'].includes(key));
        if (!allowedNav) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      // Snapshot pre-edit cursor before Muya's keydown-only mutations (Enter/Backspace/Delete/Tab)
      if (
        !mod &&
        (event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Tab')
      ) {
        const cur = snapshotMuyaSelection();
        if (cur && !isSameSelection(cur, lastPostEditSel)) {
          syncHistoryPreEditSelection(true);
        } else {
          const history = (muya.editor as unknown as { history?: MuyaHistoryInternal })?.history;
          if (history && (!history._selectionStack || history._selectionStack.length === 0)) {
            syncHistoryPreEditSelection(false);
          }
        }
      }

      if (!action) return;

      if (action.type === 'undo') {
        event.preventDefault();
        event.stopPropagation();
        const pendingOps =
          (muya.editor as unknown as { jsonState?: MuyaJsonStateInternal })?.jsonState
            ?._operationCache?.length ?? 0;
        if (pendingOps > 0) {
          window.requestAnimationFrame(() => {
            if (!disposed) muya.undo();
          });
        } else {
          muya.undo();
        }
        return;
      }
      if (action.type === 'redo') {
        event.preventDefault();
        event.stopPropagation();
        muya.redo();
        return;
      }
      if (action.type === 'select-all') {
        event.preventDefault();
        event.stopPropagation();
        muya.selectAll();
        return;
      }

      const activeBlock = muya.editor?.activeContentBlock as unknown as {
        blockName?: string;
        text?: string;
        domNode?: HTMLElement | null;
        parent?: { blockName?: string; parent?: { blockName?: string } };
        format?: (type: string) => void;
      } | null;

      if (action.type === 'inline-format') {
        if (typeof activeBlock?.format === 'function') {
          event.preventDefault();
          event.stopPropagation();
          syncHistoryPreEditSelection(true);
          activeBlock.format(action.format);
        }
        return;
      }

      if (action.type === 'block-transform') {
        const frontMenu = (muya as unknown as {
          _uiPlugins?: {
            frontMenu?: {
              _block?: unknown;
              selectItem?: (e: Event, item: { label: string }) => void;
            };
          };
        })._uiPlugins?.frontMenu;
        if (
          !frontMenu ||
          typeof frontMenu.selectItem !== 'function' ||
          !activeBlock ||
          !activeBlock.domNode?.isConnected
        ) {
          return;
        }

        const isTemplateReplacement =
          action.label === 'code-block' ||
          action.label === 'math-block' ||
          action.label === 'table' ||
          action.label === 'thematic-break';

        // Never destroy existing text with Muya's blank template replacement blocks
        if (isTemplateReplacement && typeof activeBlock.text === 'string' && activeBlock.text.trim() !== '') {
          return;
        }

        type BlockLike = { blockName?: string; parent?: BlockLike | null };
        let targetBlock: BlockLike | null = (activeBlock.parent as BlockLike | null) ?? null;

        if (action.label === 'duplicate') {
          while (
            targetBlock &&
            targetBlock.parent &&
            targetBlock.parent.blockName !== 'scrollpage' &&
            targetBlock.blockName !== 'list-item' &&
            targetBlock.blockName !== 'task-list-item'
          ) {
            targetBlock = targetBlock.parent;
          }
        } else if (
          action.label === 'bullet-list' ||
          action.label === 'order-list' ||
          action.label === 'task-list'
        ) {
          let probe: BlockLike | null = targetBlock;
          while (probe && probe.blockName !== 'scrollpage') {
            if (
              probe.blockName === 'bullet-list' ||
              probe.blockName === 'order-list' ||
              probe.blockName === 'task-list'
            ) {
              targetBlock = probe;
              break;
            }
            probe = probe.parent ?? null;
          }
        } else {
          while (
            targetBlock &&
            targetBlock.blockName &&
            !['paragraph', 'atx-heading', 'order-list', 'bullet-list', 'task-list', 'block-quote'].includes(
              targetBlock.blockName,
            ) &&
            targetBlock.parent &&
            targetBlock.parent.blockName !== 'scrollpage'
          ) {
            targetBlock = targetBlock.parent;
          }
        }
        if (!targetBlock) return;

        if (
          action.label !== 'duplicate' &&
          targetBlock.blockName === 'paragraph' &&
          targetBlock.parent &&
          (targetBlock.parent.blockName === 'list-item' || targetBlock.parent.blockName === 'task-list-item')
        ) {
          return;
        }

        if (
          action.label !== 'duplicate' &&
          !['paragraph', 'atx-heading', 'order-list', 'bullet-list', 'task-list'].includes(
            targetBlock.blockName ?? '',
          )
        ) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        syncHistoryPreEditSelection(true);
        frontMenu._block = targetBlock;
        frontMenu.selectItem(event, { label: action.label });
      }
    };

    const handleDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes('Files')) {
        event.preventDefault();
      }
    };

    const handleDrop = (event: DragEvent) => {
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) return;
      // Always block browser navigating away to display a dropped local file
      event.preventDefault();
      event.stopPropagation();
      if (!editableRef.current || !onUploadRef.current) return;
      for (const file of Array.from(files)) {
        if (file.type.startsWith('image/')) {
          uploadAndInsertImage(file);
        }
      }
    };

    // Capture clicks: block mutating UI controls in read-only mode & support Ctrl/Cmd+click on span.mu-link and <a>
    const handleClickCapture = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (!editableRef.current) {
        if (
          target === muya.domNode ||
          target.classList.contains('mu-container') ||
          target.closest(
            '.mu-task-list-checkbox, .mu-image-icon-close, .mu-image-icon-success, .mu-image-icon-fail, .mu-inline-image, img',
          )
        ) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      const linkEl = target.closest('a, span.mu-link') as (HTMLElement & { href?: string }) | null;
      if (linkEl && (event.metaKey || event.ctrlKey || !editableRef.current)) {
        const href = linkEl.getAttribute('href') || linkEl.href || '';
        if (href && /^https?:\/\//i.test(href)) {
          event.preventDefault();
          event.stopPropagation();
          void openSafeExternalUrl(href);
        }
      }
    };

    muya.on('json-change', handleJsonChange);
    muya.on('selection-change', handleSelectionChange);
    muya.domNode.addEventListener('paste', handlePaste, true);
    muya.domNode.addEventListener('cut', handleCut, true);
    muya.domNode.addEventListener('beforeinput', handleBeforeInput as EventListener, true);
    muya.domNode.addEventListener('keydown', handleKeyDownCapture, true);
    muya.domNode.addEventListener('compositionstart', handleCompositionStart, true);
    muya.domNode.addEventListener('compositionend', handleCompositionEnd, true);
    muya.domNode.addEventListener('mouseup', handleMouseUp, true);
    muya.domNode.addEventListener('keyup', handleNavKeyUp, true);
    muya.domNode.addEventListener('dragover', handleDragOver, true);
    muya.domNode.addEventListener('drop', handleDrop, true);
    muya.domNode.addEventListener('click', handleClickCapture, true);

    return () => {
      disposed = true;
      domObserver.disconnect();
      muya.off('json-change', handleJsonChange);
      muya.off('selection-change', handleSelectionChange);
      muya.domNode.removeEventListener('paste', handlePaste, true);
      muya.domNode.removeEventListener('cut', handleCut, true);
      muya.domNode.removeEventListener('beforeinput', handleBeforeInput as EventListener, true);
      muya.domNode.removeEventListener('keydown', handleKeyDownCapture, true);
      muya.domNode.removeEventListener('compositionstart', handleCompositionStart, true);
      muya.domNode.removeEventListener('compositionend', handleCompositionEnd, true);
      muya.domNode.removeEventListener('mouseup', handleMouseUp, true);
      muya.domNode.removeEventListener('keyup', handleNavKeyUp, true);
      muya.domNode.removeEventListener('dragover', handleDragOver, true);
      muya.domNode.removeEventListener('drop', handleDrop, true);
      muya.domNode.removeEventListener('click', handleClickCapture, true);
      cleanupMuyaUiPlugins(muya);
      muya.destroy();
      muyaRef.current = null;
      container.replaceChildren();
    };
  }, [docKey]);

  // Update diagram themes in-place on dark/light switch (preserves undo history, cursor & scroll)
  useEffect(() => {
    const muya = muyaRef.current;
    if (!muya) return;
    muya.options.mermaidTheme = isDark ? 'dark' : 'default';
    muya.options.vegaTheme = isDark ? 'dark' : 'latimes';
    const previews = muya.domNode.querySelectorAll<HTMLElement>('.mu-diagram-preview');
    for (const el of previews) {
      const block = (el as unknown as { __MUYA_BLOCK__?: { update?: () => void } }).__MUYA_BLOCK__;
      block?.update?.();
    }
  }, [isDark]);

  // Update editable state dynamically across both root and inner .mu-content blocks + body flag
  useEffect(() => {
    document.body.dataset.editorReadonly = editable ? 'false' : 'true';
    const muya = muyaRef.current;
    if (!muya) return;
    syncReadOnlyDom(muya.domNode, editable);
    if (!editable) {
      muya.ui?.hideAllFloatTools();
    }
    return () => {
      delete document.body.dataset.editorReadonly;
    };
  }, [editable]);

  // Sync external markdown updates (debounced so split-mode CodeMirror typing never thrashes DOM)
  useEffect(() => {
    const muya = muyaRef.current;
    if (!muya) return;
    const normalized = markdown.replace(/\r\n/g, '\n');
    if (normalized === lastSyncedMdRef.current) return;
    const timer = window.setTimeout(() => {
      if (muyaRef.current !== muya) return;
      if (normalized === lastSyncedMdRef.current) return;
      lastSyncedMdRef.current = normalized;
      muya.setContent(normalized, false);
      if (!editableRef.current) {
        syncReadOnlyDom(muya.domNode, false);
      }
      rewriteHtmlPreviewImages(muya.domNode, docPathRef.current);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [markdown]);

  // Sync external scroll ratio (split mode)
  useEffect(() => {
    if (externalScrollRatio === null || externalScrollRatio === undefined || !scrollRef.current) {
      return;
    }
    const el = scrollRef.current;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) return;
    syncingExternalScrollRef.current = true;
    el.scrollTop = externalScrollRatio * maxScroll;
    const timer = window.setTimeout(() => {
      syncingExternalScrollRef.current = false;
    }, 60);
    return () => window.clearTimeout(timer);
  }, [externalScrollRatio]);

  // Jump to outline heading (matches Muya ATX + Setext headings, excludes raw HTML headings)
  useEffect(() => {
    if (!headingJump || !scrollRef.current) return;
    const headings = scrollRef.current.querySelectorAll(
      '.fnos-muya-host .mu-atx-heading, .fnos-muya-host .mu-setext-heading',
    );
    const target = headings[headingJump.index] as HTMLElement | undefined;
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [headingJump]);

  return (
    <div
      ref={scrollRef}
      className={`fnos-wysiwyg-scroll ${focusMode ? 'focus-mode' : ''} ${editable ? '' : 'is-readonly'}`}
      onScroll={() => {
        if (!scrollRef.current) return;
        const top = scrollRef.current.scrollTop;
        if (Math.abs(top - lastFloatScrollTopRef.current) > 40) {
          lastFloatScrollTopRef.current = top;
          muyaRef.current?.ui?.hideAllFloatTools();
        }
        if (syncingExternalScrollRef.current || !onScrollRatio) return;
        const max = scrollRef.current.scrollHeight - scrollRef.current.clientHeight;
        if (max > 0) onScrollRatio(top / max);
      }}
    >
      {imageAuthBanner && (
        <div className="fnos-image-auth-banner">
          <span>
            文档中的本地图片 <code>{imageAuthBanner.rawSrc}</code> 需要授权目录「
            {imageAuthBanner.semanticParentDir || '所在文件夹'}」后显示
          </span>
          <button
            type="button"
            className="fnos-mini-btn primary"
            onClick={() =>
              onRequestAuthorizeParentDir(
                imageAuthBanner.parentDir,
                imageAuthBanner.semanticParentDir,
              )
            }
          >
            一键授权所在目录
          </button>
        </div>
      )}

      <div className="fnos-paper muya-paper">
        <div ref={hostRef} className="fnos-muya-host" />
      </div>
    </div>
  );
};
