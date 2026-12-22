import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { splitFrontMatter } from './markdownCodec';

export type PublishTarget = 'wechat' | 'zhihu' | 'juejin';

export interface PublishResult {
  html: string;
  footnotesCount: number;
}

const TARGET_STYLES: Record<
  PublishTarget,
  {
    accent: string;
    text: string;
    muted: string;
    quoteBg: string;
    codeBg: string;
    fontFamily: string;
  }
> = {
  wechat: {
    accent: '#2f5bd6',
    text: '#2c3e50',
    muted: '#6b7280',
    quoteBg: '#f4f7fb',
    codeBg: '#f6f8fa',
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
  },
  zhihu: {
    accent: '#0066ff',
    text: '#121212',
    muted: '#8590a6',
    quoteBg: '#f6f6f6',
    codeBg: '#f6f6f6',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", "PingFang SC", sans-serif',
  },
  juejin: {
    accent: '#1e80ff',
    text: '#252933',
    muted: '#8a919f',
    quoteBg: '#f2f3f5',
    codeBg: '#f7f8fa',
    fontFamily: '-apple-system, system-ui, "Segoe UI", Roboto, "PingFang SC", sans-serif',
  },
};

/**
 * Render Markdown to clean inline-styled HTML tailored for WeChat / Zhihu / Juejin.
 * For WeChat Official Account, automatically converts external links into numbered end footnotes.
 */
export function buildPublishHtml(markdown: string, target: PublishTarget): PublishResult {
  const { body } = splitFrontMatter(markdown);
  const style = TARGET_STYLES[target];
  const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
  let html = md.render(body);

  const footnotes: Array<{ index: number; text: string; href: string }> = [];
  if (target === 'wechat') {
    html = html.replace(
      /<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_full, href: string, inner: string) => {
        const cleanText = inner.replace(/<[^>]+>/g, '').trim();
        if (/^https?:\/\//i.test(href)) {
          const idx = footnotes.length + 1;
          footnotes.push({ index: idx, text: cleanText || href, href });
          return `<span style="color:${style.accent};border-bottom:1px dashed ${style.accent};">${inner}<sup style="font-size:11px;margin-left:2px;">[${idx}]</sup></span>`;
        }
        return inner;
      },
    );
  }

  // Inline key typographic styles so clipboard paste preserves formatting in rich-text editors
  html = html
    .replace(
      /<h1>/g,
      `<h1 style="font-size:24px;font-weight:700;line-height:1.4;margin:24px 0 14px;color:${style.text};">`,
    )
    .replace(
      /<h2>/g,
      `<h2 style="font-size:20px;font-weight:700;line-height:1.45;margin:22px 0 12px;padding-bottom:6px;border-bottom:1px solid #e5e7eb;color:${style.text};">`,
    )
    .replace(
      /<h3>/g,
      `<h3 style="font-size:17px;font-weight:600;line-height:1.5;margin:18px 0 10px;color:${style.text};">`,
    )
    .replace(
      /<p>/g,
      `<p style="font-size:15px;line-height:1.8;margin:0 0 14px;color:${style.text};">`,
    )
    .replace(
      /<blockquote>/g,
      `<blockquote style="margin:16px 0;padding:12px 16px;background:${style.quoteBg};border-left:3px solid ${style.accent};border-radius:4px;color:${style.muted};">`,
    )
    .replace(
      /<pre>/g,
      `<pre style="margin:16px 0;padding:14px 16px;background:${style.codeBg};border-radius:8px;overflow-x:auto;font-size:13px;line-height:1.6;">`,
    )
    .replace(
      /<code>/g,
      `<code style="font-family:Menlo,Monaco,Consolas,monospace;background:${style.codeBg};padding:2px 5px;border-radius:4px;font-size:0.9em;">`,
    )
    .replace(
      /<table>/g,
      `<table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px;">`,
    )
    .replace(
      /<th>/g,
      `<th style="border:1px solid #e5e7eb;padding:8px 10px;background:${style.quoteBg};text-align:left;font-weight:600;">`,
    )
    .replace(
      /<td>/g,
      `<td style="border:1px solid #e5e7eb;padding:8px 10px;">`,
    );

  if (footnotes.length > 0) {
    const items = footnotes
      .map(
        (fn) =>
          `<li style="font-size:12px;line-height:1.6;color:${style.muted};margin:4px 0;word-break:break-all;">[${fn.index}] ${fn.text}：${fn.href}</li>`,
      )
      .join('');
    html += `<section style="margin-top:28px;padding-top:14px;border-top:1px dashed #d1d5db;"><p style="font-size:13px;font-weight:600;color:${style.muted};margin:0 0 8px;">参考链接</p><ol style="padding-left:18px;margin:0;">${items}</ol></section>`;
  }

  const wrapped = `<section style="font-family:${style.fontFamily};color:${style.text};word-break:break-word;">${html}</section>`;
  return {
    html: DOMPurify.sanitize(wrapped),
    footnotesCount: footnotes.length,
  };
}

export async function copyRichHtmlToClipboard(html: string, plainText: string): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plainText], { type: 'text/plain' }),
    });
    await navigator.clipboard.write([item]);
    return;
  }
  await navigator.clipboard.writeText(plainText);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportStandaloneHtml(markdown: string, title: string): void {
  const { html } = buildPublishHtml(markdown, 'zhihu');
  const fullDoc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title.replace(/</g, '&lt;')}</title>
<style>
  body { margin: 0; padding: 36px 20px; background: #f8fafc; color: #1f2937; }
  main { max-width: 820px; margin: 0 auto; background: #fff; padding: 40px 44px; border-radius: 14px; box-shadow: 0 8px 30px rgba(15,23,42,.06); }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  @media (max-width: 640px) { body { padding: 12px; } main { padding: 20px 18px; } }
  @media print { body { background: #fff; padding: 0; } main { box-shadow: none; padding: 0; max-width: none; } }
</style>
</head>
<body><main>${html}</main></body>
</html>`;
  downloadBlob(
    new Blob([fullDoc], { type: 'text/html;charset=utf-8' }),
    `${title.replace(/\.[^.]+$/, '')}.html`,
  );
}

/**
 * Lazy-load `docx` library on demand to generate a native Word (.docx) file without Pandoc/Office.
 */
export async function exportWordDocx(markdown: string, title: string): Promise<void> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const { body } = splitFrontMatter(markdown);
  const lines = body.split(/\r?\n/);

  const children: InstanceType<typeof Paragraph>[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        inCode = false;
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: codeLines.join('\n'),
                font: 'Courier New',
                size: 20,
              }),
            ],
            spacing: { before: 120, after: 120 },
          }),
        );
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const levelMap = [
        HeadingLevel.HEADING_1,
        HeadingLevel.HEADING_2,
        HeadingLevel.HEADING_3,
        HeadingLevel.HEADING_4,
        HeadingLevel.HEADING_5,
        HeadingLevel.HEADING_6,
      ];
      children.push(
        new Paragraph({
          text: headingMatch[2]!.trim(),
          heading: levelMap[headingMatch[1]!.length - 1],
          spacing: { before: 200, after: 100 },
        }),
      );
      continue;
    }

    if (!line.trim()) {
      continue;
    }

    children.push(
      new Paragraph({
        children: [new TextRun({ text: line.replace(/[*_`~]/g, ''), size: 22 })],
        spacing: { after: 120 },
      }),
    );
  }

  const doc = new Document({
    sections: [{ children }],
  });
  const blob = await Packer.toBlob(doc);
  downloadBlob(blob, `${title.replace(/\.[^.]+$/, '')}.docx`);
}

export function printCleanPdf(): void {
  window.print();
}

/**
 * Render a crisp 2x HD Quote Card PNG on Canvas (inspired by Blue Editor).
 */
export function renderQuoteCardPng(
  quoteText: string,
  docTitle: string,
  theme: 'light' | 'sepia' | 'dark',
): string {
  const scale = 2;
  const width = 420;
  const padding = 36;
  const innerWidth = width - padding * 2;

  const palettes = {
    light: { bg: '#f1f5f9', card: '#ffffff', text: '#0f172a', accent: '#2563eb', muted: '#64748b' },
    sepia: { bg: '#f4efe6', card: '#fdfaf4', text: '#2f261e', accent: '#b45309', muted: '#786c5e' },
    dark: { bg: '#0f1115', card: '#181b22', text: '#e5e7eb', accent: '#60a5fa', muted: '#9ca3af' },
  };
  const pal = palettes[theme];

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;
  mctx.font = '500 18px "PingFang SC", "Microsoft YaHei", sans-serif';

  const wrappedLines: string[] = [];
  for (const para of quoteText.trim().split('\n')) {
    let line = '';
    for (const ch of para) {
      if (mctx.measureText(line + ch).width > innerWidth - 40) {
        wrappedLines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) wrappedLines.push(line);
  }

  const lineHeight = 32;
  const height = Math.max(280, padding * 2 + 120 + wrappedLines.length * lineHeight);

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);

  // Outer background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  // Inner rounded card
  const cx = 20;
  const cy = 20;
  const cw = width - 40;
  const ch = height - 40;
  ctx.fillStyle = pal.card;
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, 16);
  ctx.fill();

  // Opening quote mark
  ctx.fillStyle = pal.accent;
  ctx.font = '700 44px Georgia, serif';
  ctx.fillText('“', cx + 22, cy + 56);

  // Quote body
  ctx.fillStyle = pal.text;
  ctx.font = '500 18px "PingFang SC", "Microsoft YaHei", sans-serif';
  wrappedLines.forEach((line, idx) => {
    ctx.fillText(line, cx + 24, cy + 86 + idx * lineHeight);
  });

  // Footer divider & attribution
  const footerY = cy + ch - 34;
  ctx.strokeStyle = pal.accent;
  ctx.globalAlpha = 0.25;
  ctx.beginPath();
  ctx.moveTo(cx + 24, footerY - 22);
  ctx.lineTo(cx + cw - 24, footerY - 22);
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.fillStyle = pal.muted;
  ctx.font = '400 12px "PingFang SC", "Microsoft YaHei", sans-serif';
  const cleanTitle = docTitle.replace(/\.[^.]+$/, '').slice(0, 28);
  ctx.fillText(`—— ${cleanTitle}`, cx + 24, footerY);
  const dateStr = new Date().toISOString().slice(0, 10);
  const dateWidth = ctx.measureText(dateStr).width;
  ctx.fillText(dateStr, cx + cw - 24 - dateWidth, footerY);

  return canvas.toDataURL('image/png');
}
