import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Highlight from '@tiptap/extension-highlight';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Typography from '@tiptap/extension-typography';
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Link2,
  Quote,
  Strikethrough,
  Table as TableIcon,
} from 'lucide-react';
import { editorJsonToMarkdown, markdownToEditorHtml } from './markdownCodec';
import {
  FnosCodeBlockExtension,
  MathBlockExtension,
  MathInlineExtension,
  createFnosImageExtension,
  createMermaidExtension,
} from './wysiwygExtensions';
import { openSafeExternalUrl } from '../fnos/trimBridge';

export interface WysiwygEditorProps {
  markdownBody: string;
  docKey: string;
  docPath: string | null;
  editable: boolean;
  isDark: boolean;
  singleEnterBreak: boolean;
  focusMode: boolean;
  typewriterMode: boolean;
  onChangeBody: (nextBody: string) => void;
  onScrollRatio?: (ratio: number) => void;
  externalScrollRatio?: number | null;
  scrollToHeadingIndex?: number | null;
  onUploadImage?: (file: File) => Promise<string | null>;
  onRequestAuthorizeParentDir: (parentDir: string, semanticParentDir?: string) => void;
  onCreateQuoteCard?: (selectedText: string) => void;
}

interface SlashItem {
  id: string;
  title: string;
  hint: string;
  keywords: string;
  run: (editor: NonNullable<ReturnType<typeof useEditor>>) => void;
}

const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'h1',
    title: '一级标题',
    hint: '# 标题',
    keywords: 'h1 heading 标题',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: 'h2',
    title: '二级标题',
    hint: '## 标题',
    keywords: 'h2 heading 标题',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: 'h3',
    title: '三级标题',
    hint: '### 标题',
    keywords: 'h3 heading 标题',
    run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: 'task',
    title: '任务清单',
    hint: '- [ ] 待办',
    keywords: 'todo task 清单 待办',
    run: (ed) => ed.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'quote',
    title: '引用块',
    hint: '> 引用',
    keywords: 'quote blockquote 引用',
    run: (ed) => ed.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'code',
    title: '代码块',
    hint: '```code',
    keywords: 'code 代码块',
    run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: 'table',
    title: '表格 (3×3)',
    hint: '| 列 | 列 |',
    keywords: 'table 表格',
    run: (ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'math',
    title: 'LaTeX 公式块',
    hint: '$$...$$',
    keywords: 'math latex katex 公式',
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2' } })
        .run(),
  },
  {
    id: 'mermaid-flow',
    title: 'Mermaid 流程图',
    hint: 'flowchart LR',
    keywords: 'mermaid flowchart 流程图 图表',
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: 'mermaidBlock',
          attrs: { code: 'flowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C[完成]\n  B -->|否| D[重试]' },
        })
        .run(),
  },
  {
    id: 'mermaid-seq',
    title: 'Mermaid 时序图',
    hint: 'sequenceDiagram',
    keywords: 'mermaid sequence 时序图',
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: 'mermaidBlock',
          attrs: { code: 'sequenceDiagram\n  用户->>飞牛网关: 打开 Markdown\n  飞牛网关->>编辑器: 校验 ACL 并返回内容' },
        })
        .run(),
  },
  {
    id: 'hr',
    title: '分隔线',
    hint: '---',
    keywords: 'hr divider 分隔线',
    run: (ed) => ed.chain().focus().setHorizontalRule().run(),
  },
];

export const WysiwygEditor: React.FC<WysiwygEditorProps> = ({
  markdownBody,
  docKey,
  docPath,
  editable,
  isDark,
  singleEnterBreak,
  focusMode,
  typewriterMode,
  onChangeBody,
  onScrollRatio,
  externalScrollRatio,
  scrollToHeadingIndex,
  onUploadImage,
  onRequestAuthorizeParentDir,
  onCreateQuoteCard,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedMdRef = useRef<string>(markdownBody);
  const syncingExternalScrollRef = useRef(false);
  const docPathRef = useRef<string | null>(docPath);
  const isDarkRef = useRef<boolean>(isDark);
  const authCbRef = useRef(onRequestAuthorizeParentDir);
  const uploadCbRef = useRef(onUploadImage);

  docPathRef.current = docPath;
  isDarkRef.current = isDark;
  authCbRef.current = onRequestAuthorizeParentDir;
  uploadCbRef.current = onUploadImage;

  const [slashOpen, setSlashOpen] = useState(false);
  const [slashFilter, setSlashFilter] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashPos, setSlashPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [bubblePos, setBubblePos] = useState<{ top: number; left: number; text: string } | null>(
    null,
  );
  const [inTable, setInTable] = useState(false);

  const runtimeCtx = useMemo(
    () => ({
      getDocPath: () => docPathRef.current,
      getIsDark: () => isDarkRef.current,
      onRequestAuthorizeParentDir: (p: string, s?: string) => authCbRef.current(p, s),
    }),
    [],
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        codeBlock: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] },
      }),
      FnosCodeBlockExtension,
      MathBlockExtension,
      MathInlineExtension,
      createMermaidExtension(runtimeCtx),
      createFnosImageExtension(runtimeCtx),
      Highlight,
      Typography,
      Link.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noopener noreferrer' },
      }),
      Placeholder.configure({
        placeholder: '开始写作… 输入 / 插入标题、表格、公式或 Mermaid 图表',
      }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
    [runtimeCtx],
  );

  const editor = useEditor({
    extensions,
    editable,
    content: markdownToEditorHtml(markdownBody, singleEnterBreak),
    editorProps: {
      attributes: {
        class: 'fnos-prose-editor',
        spellcheck: 'false',
      },
      handleClick(_view, _pos, event) {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest('a');
        if (anchor && (event.metaKey || event.ctrlKey || !editable)) {
          const href = anchor.getAttribute('href');
          if (href && /^https?:\/\//i.test(href)) {
            event.preventDefault();
            void openSafeExternalUrl(href);
            return true;
          }
        }
        return false;
      },
      handleKeyDown(view, event) {
        // Two-stage Ctrl/Cmd+A inside code blocks (inspired by Blue Editor)
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          const { $from, from, to } = view.state.selection;
          for (let d = $from.depth; d > 0; d--) {
            if ($from.node(d).type.name === 'codeBlock') {
              const start = $from.start(d);
              const end = $from.end(d);
              if (from !== start || to !== end) {
                event.preventDefault();
                const tr = view.state.tr.setSelection(
                  (view.state.selection.constructor as typeof import('@tiptap/pm/state').TextSelection).create(
                    view.state.doc,
                    start,
                    end,
                  ),
                );
                view.dispatch(tr);
                return true;
              }
            }
          }
        }
        return false;
      },
      handlePaste(_view, event) {
        if (!editable || !uploadCbRef.current) return false;
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            event.preventDefault();
            void uploadCbRef.current(file).then((relPath) => {
              if (relPath && editor) {
                editor
                  .chain()
                  .focus()
                  .setImage({ src: relPath, alt: file.name || 'image' })
                  .run();
              }
            });
            return true;
          }
        }
        return false;
      },
    },
    onUpdate({ editor: ed }) {
      const nextMd = editorJsonToMarkdown(ed.getJSON());
      lastEmittedMdRef.current = nextMd;
      onChangeBody(nextMd);

      // Detect slash command trigger at start of line or after space
      const { $from } = ed.state.selection;
      const lineBefore = $from.parent.textContent.slice(0, $from.parentOffset);
      const slashMatch = /(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fff-]*)$/.exec(lineBefore);
      if (slashMatch && ed.isEditable) {
        const coords = ed.view.coordsAtPos($from.pos);
        setSlashFilter(slashMatch[1] ?? '');
        setSlashIndex(0);
        setSlashPos({ top: coords.bottom + 8, left: Math.min(coords.left, window.innerWidth - 260) });
        setSlashOpen(true);
      } else {
        setSlashOpen(false);
      }
    },
    onSelectionUpdate({ editor: ed }) {
      setInTable(ed.isActive('table'));

      // Typewriter mode: keep active line vertically centered
      if (typewriterMode && scrollRef.current) {
        try {
          const coords = ed.view.coordsAtPos(ed.state.selection.from);
          const containerRect = scrollRef.current.getBoundingClientRect();
          const delta = coords.top - (containerRect.top + containerRect.height * 0.42);
          if (Math.abs(delta) > 24) {
            scrollRef.current.scrollBy({ top: delta, behavior: 'smooth' });
          }
        } catch {
          // Ignore invalid coordinates during mount
        }
      }

      // Floating selection bubble toolbar
      const { from, to, empty } = ed.state.selection;
      if (empty || to - from < 1 || ed.isActive('codeBlock')) {
        setBubblePos(null);
        return;
      }
      const selectedText = ed.state.doc.textBetween(from, to, ' ').trim();
      if (!selectedText) {
        setBubblePos(null);
        return;
      }
      try {
        const startCoords = ed.view.coordsAtPos(from);
        const endCoords = ed.view.coordsAtPos(to);
        const centerX = (startCoords.left + endCoords.left) / 2;
        setBubblePos({
          top: Math.max(56, startCoords.top - 48),
          left: Math.min(Math.max(140, centerX), window.innerWidth - 160),
          text: selectedText,
        });
      } catch {
        setBubblePos(null);
      }
    },
  });

  // Sync editable state
  useEffect(() => {
    if (editor && editor.isEditable !== editable) {
      editor.setEditable(editable);
    }
  }, [editor, editable]);

  // Sync external markdown updates (file switch, source mode edit, history restore, Chinese format)
  useEffect(() => {
    if (!editor) return;
    if (markdownBody === lastEmittedMdRef.current) return;
    lastEmittedMdRef.current = markdownBody;
    const html = markdownToEditorHtml(markdownBody, singleEnterBreak);
    editor.commands.setContent(html, false);
  }, [editor, markdownBody, docKey, singleEnterBreak]);

  // Sync external scroll ratio (for split view synchronized scrolling)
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

  // Jump to outline heading
  useEffect(() => {
    if (scrollToHeadingIndex === null || scrollToHeadingIndex === undefined || !scrollRef.current) {
      return;
    }
    const headings = scrollRef.current.querySelectorAll('h1, h2, h3, h4, h5, h6');
    const target = headings[scrollToHeadingIndex] as HTMLElement | undefined;
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scrollToHeadingIndex]);

  const filteredSlash = useMemo(() => {
    const q = slashFilter.trim().toLowerCase();
    if (!q) return SLASH_ITEMS;
    return SLASH_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q),
    );
  }, [slashFilter]);

  const applySlashItem = (item: SlashItem) => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const deleteLen = slashFilter.length + 1;
    editor
      .chain()
      .focus()
      .deleteRange({ from: Math.max(1, from - deleteLen), to: from })
      .run();
    item.run(editor);
    setSlashOpen(false);
  };

  useEffect(() => {
    if (!slashOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSlashOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % Math.max(1, filteredSlash.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + Math.max(1, filteredSlash.length)) % Math.max(1, filteredSlash.length));
      } else if (e.key === 'Enter' && filteredSlash[slashIndex]) {
        e.preventDefault();
        applySlashItem(filteredSlash[slashIndex]!);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [slashOpen, filteredSlash, slashIndex]);

  const handleSetLink = () => {
    if (!editor) return;
    const prev = String(editor.getAttributes('link').href ?? '');
    const next = window.prompt('输入链接地址（https:// 或相对路径）', prev);
    if (next === null) return;
    if (!next.trim()) {
      editor.chain().focus().unsetLink().run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: next.trim() }).run();
    }
  };

  return (
    <div
      ref={scrollRef}
      className={`fnos-wysiwyg-scroll ${focusMode ? 'focus-mode' : ''}`}
      onScroll={() => {
        if (syncingExternalScrollRef.current || !scrollRef.current || !onScrollRatio) return;
        const max = scrollRef.current.scrollHeight - scrollRef.current.clientHeight;
        if (max > 0) onScrollRatio(scrollRef.current.scrollTop / max);
      }}
    >
      {editable && inTable && editor && (
        <div className="fnos-table-bar">
          <TableIcon size={14} />
          <button type="button" onClick={() => editor.chain().focus().addRowAfter().run()}>
            +行
          </button>
          <button type="button" onClick={() => editor.chain().focus().deleteRow().run()}>
            -行
          </button>
          <button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()}>
            +列
          </button>
          <button type="button" onClick={() => editor.chain().focus().deleteColumn().run()}>
            -列
          </button>
          <button type="button" onClick={() => editor.chain().focus().deleteTable().run()}>
            删表
          </button>
        </div>
      )}

      <div className="fnos-paper">
        <EditorContent editor={editor} />
      </div>

      {bubblePos && editor && (
        <div
          className="fnos-bubble-toolbar"
          style={{ top: bubblePos.top, left: bubblePos.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {editable && (
            <>
              <button
                type="button"
                className={editor.isActive('bold') ? 'active' : ''}
                onClick={() => editor.chain().focus().toggleBold().run()}
                title="加粗"
              >
                <Bold size={14} />
              </button>
              <button
                type="button"
                className={editor.isActive('italic') ? 'active' : ''}
                onClick={() => editor.chain().focus().toggleItalic().run()}
                title="斜体"
              >
                <Italic size={14} />
              </button>
              <button
                type="button"
                className={editor.isActive('strike') ? 'active' : ''}
                onClick={() => editor.chain().focus().toggleStrike().run()}
                title="删除线"
              >
                <Strikethrough size={14} />
              </button>
              <button
                type="button"
                className={editor.isActive('highlight') ? 'active' : ''}
                onClick={() => editor.chain().focus().toggleHighlight().run()}
                title="高亮"
              >
                <Highlighter size={14} />
              </button>
              <button
                type="button"
                className={editor.isActive('code') ? 'active' : ''}
                onClick={() => editor.chain().focus().toggleCode().run()}
                title="行内代码"
              >
                <Code size={14} />
              </button>
              <button
                type="button"
                className={editor.isActive('link') ? 'active' : ''}
                onClick={handleSetLink}
                title="链接"
              >
                <Link2 size={14} />
              </button>
            </>
          )}
          {onCreateQuoteCard && (
            <button
              type="button"
              onClick={() => {
                onCreateQuoteCard(bubblePos.text);
                setBubblePos(null);
              }}
              title="生成金句卡片"
            >
              <Quote size={14} />
              <span>金句卡</span>
            </button>
          )}
        </div>
      )}

      {slashOpen && filteredSlash.length > 0 && (
        <div
          className="fnos-slash-menu"
          style={{ top: slashPos.top, left: slashPos.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {filteredSlash.map((item, idx) => (
            <button
              type="button"
              key={item.id}
              className={`fnos-slash-item ${idx === slashIndex ? 'active' : ''}`}
              onClick={() => applySlashItem(item)}
            >
              <span className="fnos-slash-title">{item.title}</span>
              <span className="fnos-slash-hint">{item.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
