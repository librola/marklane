import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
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

function collectEmbeddedStyleSheets(): string {
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        if (text.includes('katex') || text.includes('KaTeX')) {
          rules.push(text);
        }
      }
    } catch {
      // Skip cross-origin sheets if any.
    }
  }
  return rules.join('\n');
}

/**
 * Render Markdown to clean, sanitized HTML fragment.
 * Uses @muyajs/core's renderToStaticHTML when available in browser so KaTeX math
 * and GFM tables render accurately; falls back to markdown-it in Node tests.
 */
export async function renderMarkdownToCleanHtml(markdown: string): Promise<string> {
  try {
    const { renderToStaticHTML } = await import('@muyajs/core');
    const rendered = await renderToStaticHTML(markdown);
    if (rendered && rendered.trim()) {
      return DOMPurify.sanitize(rendered);
    }
  } catch {
    // Fall back to markdown-it in non-DOM test environments.
  }
  const { body } = splitFrontMatter(markdown);
  const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
  return DOMPurify.sanitize(md.render(body));
}

export async function exportStandaloneHtml(
  markdown: string,
  title: string,
  theme: HtmlExportTheme = 'light',
): Promise<void> {
  const cleanTitle = title.replace(/\.[^.]+$/, '') || '未命名文档';
  const renderedBody = await renderMarkdownToCleanHtml(markdown);
  const katexCss = typeof document !== 'undefined' ? collectEmbeddedStyleSheets() : '';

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
 * Pure client-side Word (.docx) export using lazy-loaded `docx` library.
 */
export async function exportWordDocx(markdown: string, title: string): Promise<void> {
  const docx = await import('docx');
  const { body } = splitFrontMatter(markdown);
  const lines = body.replace(/\r\n/g, '\n').split('\n');

  const children: Array<InstanceType<typeof docx.Paragraph> | InstanceType<typeof docx.Table>> = [];
  let i = 0;

  const parseInlineRuns = (text: string): InstanceType<typeof docx.TextRun>[] => {
    const runs: InstanceType<typeof docx.TextRun>[] = [];
    const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|~~[^~]+~~|\[([^\]]+)\]\(([^)]+)\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) {
        runs.push(new docx.TextRun({ text: text.slice(last, m.index) }));
      }
      const token = m[0];
      if (token.startsWith('**')) {
        runs.push(new docx.TextRun({ text: token.slice(2, -2), bold: true }));
      } else if (token.startsWith('*')) {
        runs.push(new docx.TextRun({ text: token.slice(1, -1), italics: true }));
      } else if (token.startsWith('`')) {
        runs.push(new docx.TextRun({ text: token.slice(1, -1), font: 'Consolas' }));
      } else if (token.startsWith('~~')) {
        runs.push(new docx.TextRun({ text: token.slice(2, -2), strike: true }));
      } else if (token.startsWith('[')) {
        runs.push(
          new docx.TextRun({
            text: `${m[2] ?? ''} (${m[3] ?? ''})`,
            color: '2563EB',
            underline: {},
          }),
        );
      }
      last = m.index + token.length;
    }
    if (last < text.length) {
      runs.push(new docx.TextRun({ text: text.slice(last) }));
    }
    return runs.length > 0 ? runs : [new docx.TextRun({ text: '' })];
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i] ?? '')) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      i++;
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

    if (
      line.trim().startsWith('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? '')
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const rows: string[][] = [splitRow(line)];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        rows.push(splitRow(lines[i] ?? ''));
        i++;
      }
      children.push(
        new docx.Table({
          width: { size: 100, type: docx.WidthType.PERCENTAGE },
          rows: rows.map(
            (cells, rowIdx) =>
              new docx.TableRow({
                children: cells.map(
                  (cell) =>
                    new docx.TableCell({
                      shading: rowIdx === 0 ? { fill: 'F1F5F9' } : undefined,
                      children: [
                        new docx.Paragraph({
                          children: [new docx.TextRun({ text: cell, bold: rowIdx === 0 })],
                        }),
                      ],
                    }),
                ),
              }),
          ),
        }),
      );
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const lvl = headingMatch[1]!.length;
      const headingMap = [
        docx.HeadingLevel.HEADING_1,
        docx.HeadingLevel.HEADING_2,
        docx.HeadingLevel.HEADING_3,
        docx.HeadingLevel.HEADING_4,
        docx.HeadingLevel.HEADING_5,
        docx.HeadingLevel.HEADING_6,
      ];
      children.push(
        new docx.Paragraph({
          heading: headingMap[lvl - 1],
          children: parseInlineRuns(headingMatch[2]!),
          spacing: { before: 220, after: 100 },
        }),
      );
      i++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      children.push(
        new docx.Paragraph({
          indent: { left: 420 },
          shading: { fill: 'F8FAFC' },
          children: parseInlineRuns(line.replace(/^>\s?/, '')),
          spacing: { before: 80, after: 80 },
        }),
      );
      i++;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      children.push(
        new docx.Paragraph({
          bullet: { level: 0 },
          children: parseInlineRuns(line.replace(/^\s*[-*+]\s+/, '')),
        }),
      );
      i++;
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    children.push(
      new docx.Paragraph({
        children: parseInlineRuns(line),
        spacing: { after: 120 },
      }),
    );
    i++;
  }

  const doc = new docx.Document({
    sections: [{ properties: {}, children }],
  });
  const blob = await docx.Packer.toBlob(doc);
  const cleanTitle = title.replace(/\.[^.]+$/, '') || '未命名文档';
  downloadBlob(blob, `${cleanTitle}.docx`);
}
