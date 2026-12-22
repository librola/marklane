import React, { useEffect, useState } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image from '@tiptap/extension-image';
import { common, createLowlight } from 'lowlight';
import DOMPurify from 'dompurify';
import { renderKatexHtml, renderMermaidSvg } from './lazyRenderers';
import { api } from '../api/client';

export const lowlightInstance = createLowlight(common);

export interface EditorRuntimeContext {
  getDocPath: () => string | null;
  getIsDark: () => boolean;
  onRequestAuthorizeParentDir: (parentDir: string, semanticParentDir?: string) => void;
}

const CODE_LANGUAGES = [
  { value: '', label: '纯文本' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'yaml', label: 'YAML' },
  { value: 'sql', label: 'SQL' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'java', label: 'Java' },
  { value: 'c', label: 'C / C++' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'dockerfile', label: 'Dockerfile' },
];

// ---- 1. Math Block Node (KaTeX lazy render, click to edit) ----
const MathBlockView: React.FC<NodeViewProps> = ({ node, updateAttributes, editor }) => {
  const latex = String(node.attrs.latex ?? '');
  const [editing, setEditing] = useState(!latex);
  const [draft, setDraft] = useState(latex);
  const [html, setHtml] = useState('');

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    let active = true;
    renderKatexHtml(latex, true).then((rendered) => {
      if (active) setHtml(DOMPurify.sanitize(rendered));
    });
    return () => {
      active = false;
    };
  }, [latex]);

  const commit = () => {
    updateAttributes({ latex: draft });
    setEditing(false);
  };

  return (
    <NodeViewWrapper className="fnos-math-block" data-editing={editing ? 'true' : 'false'}>
      {editing && editor.isEditable ? (
        <div className="fnos-block-source-box">
          <div className="fnos-block-source-header">
            <span>LaTeX 块级公式</span>
            <button type="button" className="fnos-mini-btn" onClick={commit}>
              完成渲染
            </button>
          </div>
          <textarea
            className="fnos-block-textarea"
            value={draft}
            rows={Math.max(2, draft.split('\n').length)}
            placeholder="输入 LaTeX 公式，例如 \int_0^1 x^2 dx"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                commit();
              }
            }}
            autoFocus
          />
        </div>
      ) : (
        <div
          className="fnos-math-preview"
          onClick={() => editor.isEditable && setEditing(true)}
          title={editor.isEditable ? '点击编辑 LaTeX 公式' : undefined}
          dangerouslySetInnerHTML={{ __html: html || '<span class="fnos-muted">空公式</span>' }}
        />
      )}
    </NodeViewWrapper>
  );
};

export const MathBlockExtension = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? '',
      },
      delim: {
        default: 'dollar',
        parseHTML: (el) => el.getAttribute('data-delim') ?? 'dollar',
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="math-block"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'math-block' })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathBlockView);
  },
});

// ---- 2. Math Inline Node ----
const MathInlineView: React.FC<NodeViewProps> = ({ node, updateAttributes, editor }) => {
  const latex = String(node.attrs.latex ?? '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);
  const [html, setHtml] = useState('');

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    let active = true;
    renderKatexHtml(latex, false).then((rendered) => {
      if (active) setHtml(DOMPurify.sanitize(rendered));
    });
    return () => {
      active = false;
    };
  }, [latex]);

  const commit = () => {
    updateAttributes({ latex: draft });
    setEditing(false);
  };

  return (
    <NodeViewWrapper as="span" className="fnos-math-inline">
      {editing && editor.isEditable ? (
        <input
          type="text"
          className="fnos-inline-math-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              commit();
            }
          }}
          autoFocus
        />
      ) : (
        <span
          className="fnos-math-inline-preview"
          onClick={() => editor.isEditable && setEditing(true)}
          title={editor.isEditable ? '点击编辑行内公式' : undefined}
          dangerouslySetInnerHTML={{ __html: html || `$${latex}$` }}
        />
      )}
    </NodeViewWrapper>
  );
};

export const MathInlineExtension = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') ?? '',
      },
      delim: {
        default: 'dollar',
        parseHTML: (el) => el.getAttribute('data-delim') ?? 'dollar',
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="math-inline"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'math-inline' })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathInlineView);
  },
});

// ---- 3. Mermaid Diagram Node (Lazy load + Theme reactive) ----
export function createMermaidExtension(ctx: EditorRuntimeContext) {
  const MermaidBlockView: React.FC<NodeViewProps> = ({ node, updateAttributes, editor }) => {
    const code = String(node.attrs.code ?? '');
    const [editing, setEditing] = useState(!code);
    const [draft, setDraft] = useState(code);
    const [svg, setSvg] = useState('');
    const [error, setError] = useState<string | undefined>();

    useEffect(() => {
      setDraft(code);
    }, [code]);

    useEffect(() => {
      let active = true;
      renderMermaidSvg(code, ctx.getIsDark()).then((result) => {
        if (!active) return;
        setSvg(result.svg ? DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true } }) : '');
        setError(result.error);
      });
      return () => {
        active = false;
      };
    }, [code]);

    const commit = () => {
      updateAttributes({ code: draft });
      setEditing(false);
    };

    return (
      <NodeViewWrapper className="fnos-mermaid-block">
        {editing && editor.isEditable ? (
          <div className="fnos-block-source-box">
            <div className="fnos-block-source-header">
              <span>Mermaid 图表源码</span>
              <button type="button" className="fnos-mini-btn" onClick={commit}>
                渲染图表
              </button>
            </div>
            <textarea
              className="fnos-block-textarea"
              value={draft}
              rows={Math.max(4, draft.split('\n').length + 1)}
              placeholder="flowchart LR\n  A[开始] --> B[完成]"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  commit();
                }
              }}
              autoFocus
            />
          </div>
        ) : (
          <div
            className="fnos-mermaid-preview"
            onClick={() => editor.isEditable && setEditing(true)}
            title={editor.isEditable ? '点击编辑 Mermaid 图表' : undefined}
          >
            {error ? (
              <div className="fnos-mermaid-error">
                <strong>Mermaid 渲染提示：</strong>
                <span>{error}</span>
                <pre>{code}</pre>
              </div>
            ) : (
              <div dangerouslySetInnerHTML={{ __html: svg }} />
            )}
          </div>
        )}
      </NodeViewWrapper>
    );
  };

  return Node.create({
    name: 'mermaidBlock',
    group: 'block',
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        code: {
          default: '',
          parseHTML: (el) => el.getAttribute('data-code') ?? '',
        },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-type="mermaid-block"]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'mermaid-block' })];
    },
    addNodeView() {
      return ReactNodeViewRenderer(MermaidBlockView);
    },
  });
}

// ---- 4. Code Block with Language Picker + Copy Button ----
const CodeBlockView: React.FC<NodeViewProps> = ({ node, updateAttributes, editor }) => {
  const language = String(node.attrs.language ?? '');
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <NodeViewWrapper className="fnos-code-block-wrapper">
      <div className="fnos-code-block-toolbar" contentEditable={false}>
        {editor.isEditable ? (
          <select
            className="fnos-code-lang-select"
            value={language}
            onChange={(e) => updateAttributes({ language: e.target.value })}
            aria-label="代码块语言"
          >
            {CODE_LANGUAGES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="fnos-code-lang-badge">{language || 'text'}</span>
        )}
        <button type="button" className="fnos-mini-btn" onClick={handleCopy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>
        <NodeViewContent as="code" />
      </pre>
    </NodeViewWrapper>
  );
};

export const FnosCodeBlockExtension = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
}).configure({
  lowlight: lowlightInstance,
  defaultLanguage: null,
});

// ---- 5. Controlled Image Node (fnOS Authorized Image Proxy + Folder Auth Guide) ----
export function createFnosImageExtension(ctx: EditorRuntimeContext) {
  const FnosImageView: React.FC<NodeViewProps> = ({ node }) => {
    const rawSrc = String(node.attrs.rawSrc || node.attrs.src || '');
    const alt = String(node.attrs.alt ?? '');
    const title = String(node.attrs.title ?? '');
    const docPath = ctx.getDocPath();
    const resolvedSrc = docPath ? api.buildImageProxyUrl(docPath, rawSrc) : rawSrc;

    const [authPrompt, setAuthPrompt] = useState<{
      parentDir: string;
      semanticParentDir?: string;
    } | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      setAuthPrompt(null);
      setFailed(false);
    }, [resolvedSrc]);

    const handleError = async () => {
      setFailed(true);
      if (!docPath || /^(?:https?:|data:|blob:)/i.test(rawSrc)) return;
      try {
        const res = await fetch(resolvedSrc);
        if (res.status === 403) {
          const data = (await res.json().catch(() => ({}))) as {
            code?: string;
            details?: { parentDir?: string; semanticParentDir?: string };
          };
          if (data.code === 'IMAGE_DIR_NOT_AUTHORIZED' && data.details?.parentDir) {
            setAuthPrompt({
              parentDir: data.details.parentDir,
              semanticParentDir: data.details.semanticParentDir,
            });
          }
        }
      } catch {
        // Ignore network errors
      }
    };

    return (
      <NodeViewWrapper as="span" className="fnos-image-wrapper">
        {authPrompt ? (
          <span className="fnos-image-auth-card" contentEditable={false}>
            <span>
              本地图片 <code>{rawSrc}</code> 需要授权目录「{authPrompt.semanticParentDir || '当前文件夹'}」后显示
            </span>
            <button
              type="button"
              className="fnos-mini-btn primary"
              onClick={() =>
                ctx.onRequestAuthorizeParentDir(authPrompt.parentDir, authPrompt.semanticParentDir)
              }
            >
              一键授权所在目录
            </button>
          </span>
        ) : failed ? (
          <span className="fnos-image-broken" contentEditable={false}>
            图片加载失败：{alt || rawSrc}
          </span>
        ) : (
          <img
            src={resolvedSrc}
            alt={alt}
            title={title || alt}
            loading="lazy"
            onError={handleError}
          />
        )}
      </NodeViewWrapper>
    );
  };

  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        rawSrc: {
          default: null,
          parseHTML: (el) => el.getAttribute('src'),
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(FnosImageView);
    },
  }).configure({ inline: true });
}
