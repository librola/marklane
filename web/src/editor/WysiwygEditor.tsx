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

let muyaPluginsRegistered = false;

// @muyajs/core's I18n.t() falls back to `this.resources.en[key]` without guarding
// `this.resources.en`, AND `zh.resource` omits image keys like "Click to add an image".
// Merging en + zh + missing Chinese labels avoids crashes on documents containing images.
const COMPLETE_ZH_LOCALE = {
  name: 'zh',
  resource: {
    ...en.resource,
    ...zh.resource,
    'Click to add an image': '点击添加图片',
    'Load image failed': '图片加载失败',
  },
};

function resolveLocalImageProxyUrl(rawSrc: string, currentDocPath: string | null): string | null {
  if (!rawSrc || !currentDocPath) return null;
  const stripped = rawSrc.replace(/^file:\/\//i, '');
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

function registerMuyaPluginsOnce() {
  if (muyaPluginsRegistered) return;
  muyaPluginsRegistered = true;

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

interface ImageAuthBanner {
  rawSrc: string;
  parentDir: string;
  semanticParentDir?: string;
}

/**
 * MarkText-aligned WYSIWYG Markdown editor powered by @muyajs/core.
 * Supports true inline/block syntax expansion ($x$, $$...$$, **bold**, # heading, links,
 * images, tables, footnotes, YAML front matter, Mermaid/Vega/PlantUML diagrams, `/` quick insert).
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

  const docPathRef = useRef<string | null>(docPath);
  const onChangeRef = useRef(onChangeMarkdown);
  const onUploadRef = useRef(onUploadImage);
  const typewriterRef = useRef(typewriterMode);
  const editableRef = useRef(editable);

  docPathRef.current = docPath;
  onChangeRef.current = onChangeMarkdown;
  onUploadRef.current = onUploadImage;
  typewriterRef.current = typewriterMode;
  editableRef.current = editable;

  const [imageAuthBanner, setImageAuthBanner] = useState<ImageAuthBanner | null>(null);

  // Mount / remount Muya ONLY when document identity/reloadRev or theme polarity changes
  // (never on ordinary Ctrl+S / auto-save so cursor, focus, and undo history stay intact).
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    registerMuyaPluginsOnce();
    setImageAuthBanner(null);

    const mountDiv = document.createElement('div');
    container.replaceChildren(mountDiv);

    const muya = new Muya(mountDiv, {
      markdown,
      math: true,
      footnote: true,
      superSubScript: true,
      frontMatter: true,
      codeBlockLineNumbers: true,
      autoPairBracket: true,
      autoPairMarkdownSyntax: true,
      autoPairQuote: true,
      focusMode,
      mermaidTheme: isDark ? 'dark' : 'default',
      vegaTheme: isDark ? 'dark' : 'latimes',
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

    // Patch Muya's inlineRenderer BEFORE muya.init() so even the very first render of
    // relative NAS images loads via /app/fnos-md-editor/api/image instead of file://...
    const renderer = (muya.editor?.inlineRenderer as unknown as {
      renderer?: {
        image?: (...args: unknown[]) => unknown;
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
        if (proxySrc) {
          void fetch(proxySrc, { method: 'GET' })
            .then(async (res) => {
              if (res.status === 403) {
                const body = (await res.json().catch(() => ({}))) as {
                  code?: string;
                  details?: { parentDir?: string; semanticParentDir?: string };
                };
                if (body.code === 'IMAGE_DIR_NOT_AUTHORIZED' && body.details?.parentDir) {
                  setImageAuthBanner({
                    rawSrc: rawSrc.replace(/^file:\/\//i, ''),
                    parentDir: body.details.parentDir,
                    semanticParentDir: body.details.semanticParentDir,
                  });
                }
              }
            })
            .catch(() => undefined);

          return origLoad({ src: proxySrc, isUnknownType: false }, attrs, className, imageClass);
        }
        return origLoad(imageInfo, attrs, className, imageClass);
      };

      if (typeof renderer.image === 'function') {
        const origImage = renderer.image.bind(renderer);
        renderer.image = (...args: unknown[]) => {
          const vnodes = origImage(...args);
          rewriteVNodeImageSrc(vnodes, docPathRef.current);
          return vnodes;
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
    lastSyncedMdRef.current = markdown;

    muya.domNode.setAttribute('contenteditable', editableRef.current ? 'true' : 'false');
    if (!editableRef.current) {
      muya.domNode.classList.add('mu-readonly');
    }

    const handleJsonChange = () => {
      if (!editableRef.current) return;
      const nextMd = muya.getMarkdown();
      if (nextMd !== lastSyncedMdRef.current) {
        lastSyncedMdRef.current = nextMd;
        onChangeRef.current(nextMd);
      }
    };

    const handleSelectionChange = () => {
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

    // Intercept pasted images, upload to NAS <doc>.assets/, and insert at the current cursor block
    const handlePaste = (event: ClipboardEvent) => {
      if (!editableRef.current || !onUploadRef.current) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          event.preventDefault();
          event.stopPropagation();
          void onUploadRef.current(file).then((relPath) => {
            if (!relPath) return;
            const alt = file.name?.replace(/\.[^.]+$/, '') || 'image';
            const imgMd = `![${alt}](${relPath})`;
            const activeBlock = muya.editor?.activeContentBlock as unknown as {
              text?: string;
              getCursor?: () => { start: { offset: number }; end: { offset: number } } | null;
              setCursor?: (start: number, end: number, needUpdate?: boolean) => void;
            } | null;

            if (activeBlock && typeof activeBlock.text === 'string' && activeBlock.setCursor) {
              const cursor = activeBlock.getCursor?.();
              const startOff = cursor?.start?.offset ?? activeBlock.text.length;
              const endOff = cursor?.end?.offset ?? startOff;
              activeBlock.text =
                activeBlock.text.slice(0, startOff) + imgMd + activeBlock.text.slice(endOff);
              const nextPos = startOff + imgMd.length;
              activeBlock.setCursor(nextPos, nextPos, true);
              const nextMd = muya.getMarkdown();
              lastSyncedMdRef.current = nextMd;
              onChangeRef.current(nextMd);
              return;
            }

            // Fallback: append if no active block is focused
            const current = muya.getMarkdown();
            const next = current.endsWith('\n')
              ? `${current}\n${imgMd}\n`
              : `${current}\n\n${imgMd}\n`;
            lastSyncedMdRef.current = next;
            muya.setContent(next, true);
            onChangeRef.current(next);
          });
          return;
        }
      }
    };

    // Safe Ctrl/Cmd+click or read-only click on external links
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a');
      if (anchor && (event.metaKey || event.ctrlKey || !editableRef.current)) {
        const href = anchor.getAttribute('href');
        if (href && /^https?:\/\//i.test(href)) {
          event.preventDefault();
          void openSafeExternalUrl(href);
        }
      }
    };

    muya.on('json-change', handleJsonChange);
    muya.on('selection-change', handleSelectionChange);
    muya.domNode.addEventListener('paste', handlePaste, true);
    muya.domNode.addEventListener('click', handleClick);

    return () => {
      muya.off('json-change', handleJsonChange);
      muya.off('selection-change', handleSelectionChange);
      muya.domNode.removeEventListener('paste', handlePaste, true);
      muya.domNode.removeEventListener('click', handleClick);
      muya.destroy();
      muyaRef.current = null;
      container.replaceChildren();
    };
  }, [docKey, isDark]);

  // Update editable state dynamically without destroying Muya
  useEffect(() => {
    const muya = muyaRef.current;
    if (!muya) return;
    muya.domNode.setAttribute('contenteditable', editable ? 'true' : 'false');
    if (editable) {
      muya.domNode.classList.remove('mu-readonly');
    } else {
      muya.domNode.classList.add('mu-readonly');
      muya.ui?.hideAllFloatTools();
    }
  }, [editable]);

  // Update focusMode dynamically
  useEffect(() => {
    const muya = muyaRef.current;
    if (!muya) return;
    muya.options.focusMode = focusMode;
  }, [focusMode]);

  // Sync external markdown updates (source-mode edit, Chinese format, Time Machine restore)
  useEffect(() => {
    const muya = muyaRef.current;
    if (!muya) return;
    if (markdown === lastSyncedMdRef.current) return;
    lastSyncedMdRef.current = markdown;
    muya.setContent(markdown, false);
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

  // Jump to outline heading (re-triggers even if user clicks the same heading again)
  useEffect(() => {
    if (!headingJump || !scrollRef.current) return;
    const headings = scrollRef.current.querySelectorAll('h1, h2, h3, h4, h5, h6');
    const target = headings[headingJump.index] as HTMLElement | undefined;
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [headingJump]);

  return (
    <div
      ref={scrollRef}
      className={`fnos-wysiwyg-scroll ${focusMode ? 'focus-mode' : ''} ${editable ? '' : 'is-readonly'}`}
      onScroll={() => {
        if (syncingExternalScrollRef.current || !scrollRef.current || !onScrollRatio) return;
        const max = scrollRef.current.scrollHeight - scrollRef.current.clientHeight;
        if (max > 0) onScrollRatio(scrollRef.current.scrollTop / max);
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
