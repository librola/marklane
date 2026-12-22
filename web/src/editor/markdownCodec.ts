import MarkdownIt from 'markdown-it';
import type { JSONContent } from '@tiptap/core';

export interface OutlineItem {
  id: string;
  level: number;
  text: string;
  line: number;
  index: number;
}

export interface DocumentStats {
  words: number;
  characters: number;
  lines: number;
  readingMinutes: number;
}

export interface FrontMatterSplit {
  frontMatter: string | null;
  body: string;
}

const FRONT_MATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function splitFrontMatter(markdown: string): FrontMatterSplit {
  const match = FRONT_MATTER_RE.exec(markdown);
  if (!match) {
    return { frontMatter: null, body: markdown };
  }
  return {
    frontMatter: match[1] ?? '',
    body: markdown.slice(match[0].length),
  };
}

export function joinFrontMatter(frontMatter: string | null, body: string): string {
  if (frontMatter === null) return body;
  const cleanFm = frontMatter.replace(/\r\n/g, '\n');
  const cleanBody = body.replace(/^\n+/, '');
  return `---\n${cleanFm}\n---\n\n${cleanBody}`;
}

export function extractOutline(markdown: string): OutlineItem[] {
  const { body, frontMatter } = splitFrontMatter(markdown);
  const fmLines = frontMatter === null ? 0 : frontMatter.split('\n').length + 2;
  const lines = body.split('\n');
  const items: OutlineItem[] = [];
  let inFence = false;
  let fenceChar = '';
  let headingIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (m) {
      const text = m[2]!.replace(/[*_`~[\]]/g, '').trim();
      items.push({
        id: `heading-${headingIndex}`,
        level: m[1]!.length,
        text: text || '无标题章节',
        line: fmLines + i + 1,
        index: headingIndex,
      });
      headingIndex++;
    }
  }
  return items;
}

export function computeDocumentStats(markdown: string): DocumentStats {
  const { body } = splitFrontMatter(markdown);
  const lines = markdown ? markdown.split('\n').length : 0;
  const stripped = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~\-|]/g, ' ');

  const cjkMatches = stripped.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? [];
  const latinMatches = stripped.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? [];
  const words = cjkMatches.length + latinMatches.length;
  const characters = body.replace(/\s/g, '').length;
  const readingMinutes = Math.max(1, Math.ceil(words / 350));

  return { words, characters, lines, readingMinutes };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Preprocess math blocks ($$...$$ and \[...\]) and inline math ($...$ and \(...\))
 * plus ==highlight== outside fenced/inline code before feeding into markdown-it.
 */
function preprocessMarkdownExtensions(source: string): {
  processed: string;
  placeholders: Map<string, string>;
} {
  const placeholders = new Map<string, string>();
  let seq = 0;
  const stash = (html: string): string => {
    const token = `FNOSMDPH${seq++}END`;
    placeholders.set(token, html);
    return token;
  };

  // Protect fenced code blocks first.
  const codeProtected = source.replace(/(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/g, (m) => {
    return stash(m);
  });

  // Protect inline code spans.
  const inlineCodeProtected = codeProtected.replace(/`[^`\n]+`/g, (m) => stash(m));

  // Block math: $$ ... $$ or \[ ... \]
  let out = inlineCodeProtected.replace(
    /(?:^|\n)\$\$\s*\n([\s\S]*?)\n\$\$(?=\n|$)/g,
    (_m, latex: string) =>
      `\n\n<div data-type="math-block" data-latex="${escapeHtmlAttr(latex.trim())}"></div>\n\n`,
  );

  out = out.replace(
    /(?:^|\n)\\\[\s*\n?([\s\S]*?)\n?\\\](?=\n|$)/g,
    (_m, latex: string) =>
      `\n\n<div data-type="math-block" data-latex="${escapeHtmlAttr(latex.trim())}" data-delim="bracket"></div>\n\n`,
  );

  // Inline math: \( ... \) and $ ... $ (avoiding price patterns like $5 and $10)
  out = out.replace(
    /\\\(([^\n]+?)\\\)/g,
    (_m, latex: string) =>
      `<span data-type="math-inline" data-latex="${escapeHtmlAttr(latex.trim())}" data-delim="paren"></span>`,
  );

  out = out.replace(
    /(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g,
    (match, latex: string) => {
      // Heuristic: skip plain currency numbers like "$100" when another "$" is far away
      if (/^\d[\d,.]*$/.test(latex.trim())) return match;
      return `<span data-type="math-inline" data-latex="${escapeHtmlAttr(latex.trim())}"></span>`;
    },
  );

  // Highlight ==text==
  out = out.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

  // Restore protected code blocks & inline code.
  for (let i = seq - 1; i >= 0; i--) {
    const key = `FNOSMDPH${i}END`;
    const val = placeholders.get(key);
    if (val !== undefined) {
      out = out.replace(key, () => val);
    }
  }

  return { processed: out, placeholders };
}

function createMarkdownParser(singleEnterBreak: boolean): MarkdownIt {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: singleEnterBreak,
    typographer: false,
  });

  // Render ```mermaid blocks into custom TipTap mermaid node HTML.
  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    const info = token.info.trim();
    const lang = info.split(/\s+/)[0]?.toLowerCase() ?? '';
    if (lang === 'mermaid') {
      return `<div data-type="mermaid-block" data-code="${escapeHtmlAttr(token.content.replace(/\n$/, ''))}"></div>\n`;
    }
    if (lang === 'math' || lang === 'latex' || lang === 'katex') {
      return `<div data-type="math-block" data-latex="${escapeHtmlAttr(token.content.trim())}"></div>\n`;
    }
    if (defaultFence) {
      return defaultFence(tokens, idx, options, env, self);
    }
    return `<pre><code class="language-${escapeHtmlAttr(lang)}">${escapeHtmlText(token.content)}</code></pre>\n`;
  };

  return md;
}

/**
 * Convert GFM task list items (`<li>[x] ...</li>`) into Tiptap's TaskList HTML schema.
 */
function upgradeTaskListsInHtml(html: string): string {
  return html.replace(/<ul>([\s\S]*?)<\/ul>/g, (full, inner: string) => {
    if (!/<li>\s*(?:<p>)?\[[ xX]\]\s+/.test(inner)) {
      return full;
    }
    const upgraded = inner.replace(
      /<li>\s*(<p>)?\[([ xX])\]\s+/g,
      (_m, pTag: string | undefined, mark: string) => {
        const checked = mark.toLowerCase() === 'x' ? 'true' : 'false';
        return `<li data-type="taskItem" data-checked="${checked}">${pTag ?? ''}`;
      },
    );
    return `<ul data-type="taskList">${upgraded}</ul>`;
  });
}

/**
 * Convert Markdown body (without front matter) into Tiptap-ready HTML.
 */
export function markdownToEditorHtml(markdownBody: string, singleEnterBreak = true): string {
  const { processed } = preprocessMarkdownExtensions(markdownBody);
  const md = createMarkdownParser(singleEnterBreak);
  const rendered = md.render(processed);
  return upgradeTaskListsInHtml(rendered);
}

// ============================================================
// ProseMirror/Tiptap JSON -> Clean GFM Markdown Serializer
// ============================================================

function serializeMarks(text: string, marks?: JSONContent['marks']): string {
  if (!marks || marks.length === 0) return text;
  let out = text;

  const codeMark = marks.find((m) => m.type === 'code');
  if (codeMark) {
    const ticks = out.includes('`') ? '``' : '`';
    out = `${ticks}${out.startsWith('`') || out.endsWith('`') ? ` ${out} ` : out}${ticks}`;
  }

  for (const mark of marks) {
    switch (mark.type) {
      case 'bold':
      case 'strong':
        out = `**${out}**`;
        break;
      case 'italic':
      case 'em':
        out = `*${out}*`;
        break;
      case 'strike':
        out = `~~${out}~~`;
        break;
      case 'highlight':
        out = `==${out}==`;
        break;
      case 'link': {
        const href = String(mark.attrs?.href ?? '');
        const title = mark.attrs?.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : '';
        out = `[${out}](${href}${title})`;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function serializeInlineNodes(nodes: JSONContent[] | undefined): string {
  if (!nodes) return '';
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return serializeMarks(node.text ?? '', node.marks);
        case 'hardBreak':
          return '\n';
        case 'image': {
          const src = String(node.attrs?.rawSrc || node.attrs?.src || '');
          const alt = String(node.attrs?.alt ?? '');
          const title = node.attrs?.title
            ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"`
            : '';
          return `![${alt}](${src}${title})`;
        }
        case 'mathInline': {
          const latex = String(node.attrs?.latex ?? '');
          return node.attrs?.delim === 'paren' ? `\\(${latex}\\)` : `$${latex}$`;
        }
        default:
          return serializeInlineNodes(node.content);
      }
    })
    .join('');
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function serializeTable(node: JSONContent): string {
  const rows = node.content ?? [];
  if (rows.length === 0) return '';

  const matrix: string[][] = [];
  const alignments: string[] = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const cells = row.content ?? [];
    const line: string[] = [];
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c]!;
      const cellText = (cell.content ?? [])
        .map((child) => serializeInlineNodes(child.content))
        .join('<br>')
        .trim();
      line.push(escapeTableCell(cellText));
      if (r === 0) {
        const align = String(cell.attrs?.textAlign ?? '');
        if (align === 'center') alignments.push(':---:');
        else if (align === 'right') alignments.push('---:');
        else if (align === 'left') alignments.push(':---');
        else alignments.push('---');
      }
    }
    matrix.push(line);
  }

  const colCount = Math.max(...matrix.map((row) => row.length), 1);
  const padRow = (row: string[]) => {
    const copy = [...row];
    while (copy.length < colCount) copy.push('');
    return `| ${copy.join(' | ')} |`;
  };

  while (alignments.length < colCount) alignments.push('---');

  const lines = [padRow(matrix[0]!), `| ${alignments.join(' | ')} |`];
  for (let r = 1; r < matrix.length; r++) {
    lines.push(padRow(matrix[r]!));
  }
  return lines.join('\n');
}

function serializeBlockNode(node: JSONContent, indent = ''): string {
  switch (node.type) {
    case 'paragraph': {
      const content = serializeInlineNodes(node.content);
      return content
        .split('\n')
        .map((line, idx) => (idx === 0 ? line : `${indent}${line}`))
        .join('\n');
    }
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)));
      return `${'#'.repeat(level)} ${serializeInlineNodes(node.content)}`;
    }
    case 'blockquote': {
      const inner = serializeBlocks(node.content, '');
      return inner
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
    }
    case 'codeBlock': {
      const lang = String(node.attrs?.language ?? '');
      const code = (node.content ?? []).map((n) => n.text ?? '').join('');
      const fence = code.includes('```') ? '~~~~' : '```';
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case 'mermaidBlock': {
      const code = String(node.attrs?.code ?? '');
      return `\`\`\`mermaid\n${code}\n\`\`\``;
    }
    case 'mathBlock': {
      const latex = String(node.attrs?.latex ?? '');
      if (node.attrs?.delim === 'bracket') {
        return `\\[\n${latex}\n\\]`;
      }
      return `$$\n${latex}\n$$`;
    }
    case 'horizontalRule':
      return '---';
    case 'image': {
      const src = String(node.attrs?.rawSrc || node.attrs?.src || '');
      const alt = String(node.attrs?.alt ?? '');
      return `![${alt}](${src})`;
    }
    case 'bulletList': {
      return (node.content ?? [])
        .map((item) => serializeListItem(item, '- ', indent))
        .join('\n');
    }
    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, idx) => serializeListItem(item, `${start + idx}. `, indent))
        .join('\n');
    }
    case 'taskList': {
      return (node.content ?? [])
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          return serializeListItem(item, checked ? '- [x] ' : '- [ ] ', indent);
        })
        .join('\n');
    }
    case 'table':
      return serializeTable(node);
    default:
      return serializeInlineNodes(node.content);
  }
}

function serializeListItem(item: JSONContent, bullet: string, indent: string): string {
  const children = item.content ?? [];
  const childIndent = indent + ' '.repeat(bullet.length);
  const parts: string[] = [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (i === 0 && child.type === 'paragraph') {
      const text = serializeBlockNode(child, childIndent);
      parts.push(`${indent}${bullet}${text}`);
    } else {
      const rendered = serializeBlockNode(child, childIndent);
      if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
        parts.push(rendered);
      } else {
        const prefixed = rendered
          .split('\n')
          .map((line) => (line ? `${childIndent}${line}` : ''))
          .join('\n');
        parts.push(i === 0 ? `${indent}${bullet}${rendered}` : prefixed);
      }
    }
  }
  return parts.join('\n');
}

function serializeBlocks(nodes: JSONContent[] | undefined, indent = ''): string {
  if (!nodes || nodes.length === 0) return '';
  return nodes.map((node) => serializeBlockNode(node, indent)).join('\n\n');
}

export function editorJsonToMarkdown(doc: JSONContent): string {
  const text = serializeBlocks(doc.content);
  return text.endsWith('\n') ? text : `${text}\n`;
}
