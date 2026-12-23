import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { api } from '../api/client';
import { splitFrontMatter } from './markdownCodec';

export type HtmlExportTheme = 'light' | 'sepia' | 'dark';

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function collectEmbeddedKatexCss(): string {
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        // Skip @font-face rules with relative app URLs that 404 in offline file:// exports;
        // keep all KaTeX layout rules so math renders crisply using system math/serif fonts.
        if (text.startsWith('@font-face')) continue;
        if (text.includes('katex') || text.includes('KaTeX')) {
          rules.push(text);
        }
      }
    } catch {
      // Skip inaccessible sheets
    }
  }
  return rules.join('\n');
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

async function inlineLocalImagesInHtml(html: string, docPath: string | null): Promise<string> {
  if (!docPath || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const imgs = Array.from(doc.querySelectorAll('img'));
  await Promise.all(
    imgs.map(async (img) => {
      const rawSrc = (img.getAttribute('src') || '').trim().replace(/^file:\/\//i, '');
      if (!rawSrc || /^(?:https?:|data:|blob:)/i.test(rawSrc)) return;
      try {
        const proxyUrl = api.buildImageProxyUrl(docPath, rawSrc);
        const res = await fetch(proxyUrl);
        if (!res.ok) return;
        const blob = await res.blob();
        if (blob.size <= 15 * 1024 * 1024) {
          img.setAttribute('src', await blobToDataUrl(blob));
        }
      } catch {
        // Leave original src if image unavailable
      }
    }),
  );
  return doc.body.innerHTML;
}

const EXPORT_PURIFY_CONFIG = {
  ADD_TAGS: ['semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'msqrt', 'mover', 'munder', 'mtable', 'mtr', 'mtd', 'mtext'],
  ADD_ATTR: ['encoding', 'xmlns', 'mathvariant', 'stretchy', 'accent', 'data-align'],
};

export interface ExportSyntaxOptions {
  math?: boolean;
  footnote?: boolean;
  superSubScript?: boolean;
}

/**
 * Render Markdown to clean, sanitized HTML fragment.
 * Strips YAML front matter, enables footnotes & KaTeX math, and preserves MathML <semantics>/<annotation>.
 */
export async function renderMarkdownToCleanHtml(
  markdown: string,
  docPath?: string | null,
  syntaxOpts?: ExportSyntaxOptions,
): Promise<string> {
  const { body } = splitFrontMatter(markdown);
  let html = '';
  try {
    const { renderToStaticHTML } = await import('@muyajs/core');
    const rendered = await renderToStaticHTML(body, {
      footnote: syntaxOpts?.footnote ?? true,
      math: syntaxOpts?.math ?? true,
      superSubScript: syntaxOpts?.superSubScript ?? true,
      frontMatter: false,
    });
    if (rendered && rendered.trim()) {
      const normalizedRendered = rendered.replace(
        /(<img\b[^>]*?\bsrc=["'])file:\/\/([^"']+)(["'])/gi,
        '$1$2$3',
      );
      html = DOMPurify.sanitize(normalizedRendered, EXPORT_PURIFY_CONFIG);
    }
  } catch {
    // Fall back to markdown-it in non-DOM environments
  }
  if (!html) {
    const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
    html = DOMPurify.sanitize(md.render(body), EXPORT_PURIFY_CONFIG);
  }
  if (docPath) {
    html = await inlineLocalImagesInHtml(html, docPath);
  }
  return html;
}

export async function exportStandaloneHtml(
  markdown: string,
  title: string,
  theme: HtmlExportTheme = 'light',
  docPath?: string | null,
  syntaxOpts?: ExportSyntaxOptions,
): Promise<void> {
  const cleanTitle = title.replace(/\.[^.]+$/, '') || '未命名文档';
  const renderedBody = await renderMarkdownToCleanHtml(markdown, docPath, syntaxOpts);
  const katexCss = typeof document !== 'undefined' ? collectEmbeddedKatexCss() : '';

  const palette =
    theme === 'dark'
      ? {
          bg: '#14171d',
          paper: '#181b22',
          text: '#e5e7eb',
          muted: '#9ca3af',
          border: 'rgba(255,255,255,0.12)',
          codeBg: '#111318',
          quoteBg: '#1f2430',
          accent: '#60a5fa',
        }
      : theme === 'sepia'
        ? {
            bg: '#efeae0',
            paper: '#fbf8f1',
            text: '#2f261e',
            muted: '#6e5e4f',
            border: 'rgba(92,72,48,0.15)',
            codeBg: '#f2ece0',
            quoteBg: '#f4eee2',
            accent: '#b45309',
          }
        : {
            bg: '#ffffff',
            paper: '#ffffff',
            text: '#1f2937',
            muted: '#64748b',
            border: '#e5e7eb',
            codeBg: '#f6f8fa',
            quoteBg: '#f8fafc',
            accent: '#2563eb',
          };

  const fullDoc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(cleanTitle)}</title>
<style>
${katexCss}
:root { color-scheme: ${theme === 'dark' ? 'dark' : 'light'}; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 40px 20px 64px;
  background: ${palette.bg};
  color: ${palette.text};
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.75;
}
article {
  max-width: 820px;
  margin: 0 auto;
  padding: 36px 44px;
  background: ${palette.paper};
  border-radius: 12px;
}
h1, h2, h3, h4 { line-height: 1.35; margin: 1.4em 0 0.6em; }
h1 { font-size: 1.9em; border-bottom: 1px solid ${palette.border}; padding-bottom: 0.3em; }
h2 { font-size: 1.45em; border-bottom: 1px solid ${palette.border}; padding-bottom: 0.25em; }
a { color: ${palette.accent}; text-decoration: none; }
a:hover { text-decoration: underline; }
blockquote {
  margin: 16px 0;
  padding: 10px 16px;
  border-left: 3px solid ${palette.accent};
  background: ${palette.quoteBg};
  color: ${palette.muted};
  border-radius: 4px;
}
pre {
  background: ${palette.codeBg};
  padding: 14px 16px;
  border-radius: 8px;
  overflow-x: auto;
  font-size: 13.5px;
}
code {
  font-family: "JetBrains Mono", Menlo, Monaco, Consolas, monospace;
  background: ${palette.codeBg};
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 0.9em;
}
pre code { background: transparent; padding: 0; }
table { width: 100%; border-collapse: collapse; margin: 16px 0; }
th, td { border: 1px solid ${palette.border}; padding: 8px 12px; text-align: left; }
th { background: ${palette.quoteBg}; font-weight: 600; }
img { max-width: 100%; height: auto; border-radius: 6px; }
hr { border: none; border-top: 1px solid ${palette.border}; margin: 24px 0; }
ul, ol { padding-left: 1.7em; }
ul { list-style-type: disc; }
:is(ul, ol) ul { list-style-type: circle; }
:is(ul, ol) :is(ul, ol) ul { list-style-type: square; }
:is(ul, ol) :is(ul, ol) :is(ul, ol) ul { list-style-type: disc; }
:is(ul, ol) :is(ul, ol) :is(ul, ol) :is(ul, ol) ul { list-style-type: circle; }
:is(ul, ol) :is(ul, ol) :is(ul, ol) :is(ul, ol) :is(ul, ol) ul { list-style-type: square; }
li:has(> input[type="checkbox"]),
li:has(> p:first-child > input[type="checkbox"]) { list-style-type: none; }
@media print {
  body { background: #fff; padding: 0; }
  article { max-width: none; padding: 0; border-radius: 0; }
}
</style>
</head>
<body>
<article>${renderedBody}</article>
</body>
</html>`;

  downloadBlob(new Blob([fullDoc], { type: 'text/html;charset=utf-8' }), `${cleanTitle}.html`);
}

export function exportMarkdownFile(
  markdown: string,
  title: string,
  isPlainText = false,
): void {
  const cleanTitle = title.replace(/\.[^.]+$/, '') || '未命名文档';
  const ext = isPlainText ? '.txt' : '.md';
  const mime = isPlainText ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8';
  downloadBlob(new Blob([markdown], { type: mime }), `${cleanTitle}${ext}`);
}

/**
 * Pure client-side Word (.docx) export built on markdown-it AST tokens.
 * Handles headings, nested bullet/ordered lists, task lists, normalized GFM tables with inline
 * formatting, ExternalHyperlink, code blocks, blockquotes, horizontal rules, images, and empty docs.
 */
export async function exportWordDocx(markdown: string, title: string): Promise<void> {
  const docx = await import('docx');
  const { body } = splitFrontMatter(markdown);
  const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
  const tokens = md.parse(body, {});

  type InlineChild = InstanceType<typeof docx.TextRun> | InstanceType<typeof docx.ExternalHyperlink>;

  const convertInlineTokens = (
    inlineTokens: ReturnType<MarkdownIt['parse']>,
  ): InlineChild[] => {
    const out: InlineChild[] = [];
    let bold = false;
    let italics = false;
    let strike = false;
    let linkHref: string | null = null;
    let linkRuns: InstanceType<typeof docx.TextRun>[] = [];

    const pushRun = (run: InstanceType<typeof docx.TextRun>) => {
      if (linkHref) {
        linkRuns.push(run);
      } else {
        out.push(run);
      }
    };

    for (const tok of inlineTokens) {
      switch (tok.type) {
        case 'strong_open':
          bold = true;
          break;
        case 'strong_close':
          bold = false;
          break;
        case 'em_open':
          italics = true;
          break;
        case 'em_close':
          italics = false;
          break;
        case 's_open':
          strike = true;
          break;
        case 's_close':
          strike = false;
          break;
        case 'link_open':
          linkHref = tok.attrGet('href') || '';
          linkRuns = [];
          break;
        case 'link_close': {
          if (linkHref && /^(?:https?:\/\/|mailto:)/i.test(linkHref) && linkRuns.length > 0) {
            out.push(new docx.ExternalHyperlink({ link: linkHref, children: linkRuns }));
          } else {
            out.push(...linkRuns);
          }
          linkHref = null;
          linkRuns = [];
          break;
        }
        case 'code_inline':
          pushRun(
            new docx.TextRun({
              text: tok.content,
              font: 'Consolas',
              bold,
              italics,
              strike,
            }),
          );
          break;
        case 'image': {
          const alt = tok.content || tok.attrGet('alt') || '图片';
          pushRun(
            new docx.TextRun({
              text: `[图片: ${alt}]`,
              italics: true,
              color: '64748B',
            }),
          );
          break;
        }
        case 'softbreak':
          pushRun(new docx.TextRun({ text: ' ' }));
          break;
        case 'hardbreak':
          pushRun(new docx.TextRun({ text: '', break: 1 }));
          break;
        case 'text':
        case 'html_inline':
          pushRun(
            new docx.TextRun({
              text: tok.content,
              bold,
              italics,
              strike,
              ...(linkHref ? { color: '2563EB', underline: {} } : {}),
            }),
          );
          break;
      }
    }
    return out.length > 0 ? out : [new docx.TextRun({ text: '' })];
  };

  const children: Array<InstanceType<typeof docx.Paragraph> | InstanceType<typeof docx.Table>> = [];
  const listStack: Array<{ type: 'bullet' | 'ordered'; counter: number; itemFirstPara: boolean }> = [];
  let blockquoteDepth = 0;

  const headingLevels = [
    docx.HeadingLevel.HEADING_1,
    docx.HeadingLevel.HEADING_2,
    docx.HeadingLevel.HEADING_3,
    docx.HeadingLevel.HEADING_4,
    docx.HeadingLevel.HEADING_5,
    docx.HeadingLevel.HEADING_6,
  ];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;

    if (tok.type === 'blockquote_open') {
      blockquoteDepth++;
      continue;
    }
    if (tok.type === 'blockquote_close') {
      blockquoteDepth = Math.max(0, blockquoteDepth - 1);
      continue;
    }
    if (tok.type === 'bullet_list_open') {
      listStack.push({ type: 'bullet', counter: 0, itemFirstPara: false });
      continue;
    }
    if (tok.type === 'ordered_list_open') {
      const start = Number(tok.attrGet('start') || 1) - 1;
      listStack.push({ type: 'ordered', counter: Number.isFinite(start) ? start : 0, itemFirstPara: false });
      continue;
    }
    if (tok.type === 'bullet_list_close' || tok.type === 'ordered_list_close') {
      listStack.pop();
      continue;
    }
    if (tok.type === 'list_item_open') {
      const top = listStack[listStack.length - 1];
      if (top) {
        if (top.type === 'ordered') top.counter += 1;
        top.itemFirstPara = true;
      }
      continue;
    }
    if (tok.type === 'list_item_close') {
      const top = listStack[listStack.length - 1];
      if (top) top.itemFirstPara = false;
      continue;
    }
    if (tok.type === 'hr') {
      children.push(
        new docx.Paragraph({
          border: { bottom: { color: 'D1D5DB', size: 6, style: docx.BorderStyle.SINGLE } },
          spacing: { before: 120, after: 120 },
        }),
      );
      continue;
    }
    if (tok.type === 'fence' || tok.type === 'code_block') {
      const codeLines = tok.content.replace(/\n$/, '').split('\n');
      children.push(
        new docx.Paragraph({
          shading: { fill: 'F3F4F6' },
          spacing: { before: 120, after: 120 },
          children: codeLines.map(
            (cl, idx) =>
              new docx.TextRun({
                text: cl,
                font: 'Consolas',
                size: 19,
                break: idx > 0 ? 1 : 0,
              }),
          ),
        }),
      );
      continue;
    }
    if (tok.type === 'heading_open') {
      const lvl = Math.min(6, Math.max(1, Number(tok.tag.slice(1)) || 1));
      const inlineTok = tokens[i + 1];
      const runs = inlineTok?.children ? convertInlineTokens(inlineTok.children) : [new docx.TextRun({ text: '' })];
      children.push(
        new docx.Paragraph({
          heading: headingLevels[lvl - 1],
          children: runs,
          spacing: { before: 220, after: 100 },
        }),
      );
      i += 2; // skip inline + heading_close
      continue;
    }
    if (tok.type === 'paragraph_open') {
      const inlineTok = tokens[i + 1];
      const rawChildren = inlineTok?.children ?? [];
      const listTop = listStack[listStack.length - 1];
      const isFirstInItem = Boolean(listTop?.itemFirstPara);
      if (listTop) listTop.itemFirstPara = false;
      let taskPrefix: string | null = null;
      let effectiveChildren = rawChildren;
      if (listTop?.type === 'bullet' && isFirstInItem && rawChildren[0]?.type === 'text') {
        const m = rawChildren[0].content.match(/^\[([ xX])\]\s+/);
        if (m) {
          taskPrefix = m[1]!.toLowerCase() === 'x' ? '☑ ' : '☐ ';
          const strippedFirst = Object.assign(
            Object.create(Object.getPrototypeOf(rawChildren[0])),
            rawChildren[0],
            { content: rawChildren[0].content.slice(m[0].length) },
          ) as (typeof rawChildren)[number];
          effectiveChildren = [strippedFirst, ...rawChildren.slice(1)];
        }
      }
      const runs = effectiveChildren.length
        ? convertInlineTokens(effectiveChildren)
        : [new docx.TextRun({ text: '' })];
      const indentLevel = Math.max(0, listStack.length - 1);
      const quoteIndent = blockquoteDepth * 420;
      const quoteShading = blockquoteDepth > 0 ? { fill: 'F8FAFC' } : undefined;

      if (listTop?.type === 'bullet') {
        if (taskPrefix || !isFirstInItem || blockquoteDepth > 0) {
          children.push(
            new docx.Paragraph({
              indent: { left: quoteIndent + 360 * (indentLevel + 1) },
              shading: quoteShading,
              children: taskPrefix
                ? [new docx.TextRun({ text: taskPrefix }), ...runs]
                : isFirstInItem
                  ? [new docx.TextRun({ text: '• ' }), ...runs]
                  : runs,
              spacing: { after: 60 },
            }),
          );
        } else {
          children.push(
            new docx.Paragraph({
              bullet: { level: Math.min(8, indentLevel) },
              children: runs,
              spacing: { after: 60 },
            }),
          );
        }
      } else if (listTop?.type === 'ordered') {
        children.push(
          new docx.Paragraph({
            indent: { left: quoteIndent + 360 * (indentLevel + 1) },
            shading: quoteShading,
            children: isFirstInItem
              ? [new docx.TextRun({ text: `${listTop.counter}. `, bold: true }), ...runs]
              : runs,
            spacing: { after: 60 },
          }),
        );
      } else if (blockquoteDepth > 0) {
        children.push(
          new docx.Paragraph({
            indent: { left: quoteIndent },
            shading: { fill: 'F8FAFC' },
            children: runs,
            spacing: { before: 60, after: 80 },
          }),
        );
      } else {
        children.push(
          new docx.Paragraph({
            children: runs,
            spacing: { after: 120 },
          }),
        );
      }
      i += 2; // skip inline + paragraph_close
      continue;
    }
    if (tok.type === 'table_open') {
      const rows: Array<{ isHeader: boolean; cells: InlineChild[][] }> = [];
      let inHeader = false;
      let currentRow: InlineChild[][] = [];
      for (i = i + 1; i < tokens.length; i++) {
        const t = tokens[i]!;
        if (t.type === 'table_close') break;
        if (t.type === 'thead_open') inHeader = true;
        else if (t.type === 'thead_close') inHeader = false;
        else if (t.type === 'tr_open') currentRow = [];
        else if (t.type === 'tr_close') {
          rows.push({ isHeader: inHeader, cells: currentRow });
        } else if (t.type === 'th_open' || t.type === 'td_open') {
          const cellInline = tokens[i + 1];
          const cellRuns = cellInline?.children
            ? convertInlineTokens(cellInline.children)
            : [new docx.TextRun({ text: '' })];
          currentRow.push(cellRuns);
          i += 2;
        }
      }
      const maxCols = rows.reduce((m, r) => Math.max(m, r.cells.length), 0);
      if (rows.length > 0 && maxCols > 0) {
        children.push(
          new docx.Table({
            width: { size: 100, type: docx.WidthType.PERCENTAGE },
            rows: rows.map((row) => {
              const padded = [...row.cells];
              while (padded.length < maxCols) {
                padded.push([new docx.TextRun({ text: '' })]);
              }
              return new docx.TableRow({
                children: padded.slice(0, maxCols).map(
                  (cellRuns) =>
                    new docx.TableCell({
                      shading: row.isHeader ? { fill: 'F1F5F9' } : undefined,
                      children: [new docx.Paragraph({ children: cellRuns })],
                    }),
                ),
              });
            }),
          }),
        );
      }
      continue;
    }
  }

  // Word requires at least one paragraph inside a section
  if (children.length === 0) {
    children.push(new docx.Paragraph({ children: [new docx.TextRun({ text: '' })] }));
  }

  const doc = new docx.Document({
    sections: [{ properties: {}, children }],
  });
  const blob = await docx.Packer.toBlob(doc);
  const cleanTitle = title.replace(/\.[^.]+$/, '') || '未命名文档';
  downloadBlob(blob, `${cleanTitle}.docx`);
}
