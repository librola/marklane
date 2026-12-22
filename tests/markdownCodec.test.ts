// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  computeDocumentStats,
  editorJsonToMarkdown,
  extractOutline,
  joinFrontMatter,
  markdownToEditorHtml,
  splitFrontMatter,
} from '../web/src/editor/markdownCodec';
import { formatChineseMarkdown } from '../web/src/editor/chineseFormat';
import { buildPublishHtml } from '../web/src/editor/exportPublish';

describe('markdownCodec, chineseFormat, and exportPublish', () => {
  it('splits and rejoins YAML front matter losslessly', () => {
    const src = '---\ntitle: Demo\ntags: [a, b]\n---\n\n# 标题\n正文\n';
    const { frontMatter, body } = splitFrontMatter(src);
    expect(frontMatter).toBe('title: Demo\ntags: [a, b]');
    expect(body).toContain('# 标题');
    expect(joinFrontMatter(frontMatter, body)).toBe(src);
  });

  it('extracts outline while ignoring # comments inside fenced code blocks', () => {
    const md = `# 一级\n\n\`\`\`bash\n# not a heading\necho hi\n\`\`\`\n\n## 二级标题\n### 三级标题\n`;
    const outline = extractOutline(md);
    expect(outline.map((i) => [i.level, i.text])).toEqual([
      [1, '一级'],
      [2, '二级标题'],
      [3, '三级标题'],
    ]);
  });

  it('computes CJK + Latin word count and reading time accurately', () => {
    const stats = computeDocumentStats('# 飞牛NAS\nHello world 测试文档');
    expect(stats.words).toBe(9); // 飞 牛 N A S(1) + Hello(1) + world(1) + 测 试 文 档(4) => 2 + 1 + 2 + 4 = 9
    expect(stats.readingMinutes).toBe(1);
  });

  it('renders math, mermaid, highlight, and task lists into Tiptap-compatible HTML', () => {
    const html = markdownToEditorHtml(
      '公式 $E=mc^2$ 与 \\(a+b\\) 和 ==重点==\n\n$$\nx^2\n$$\n\n```mermaid\nflowchart LR\nA-->B\n```\n\n- [x] 已完成\n- [ ] 待办\n',
    );
    expect(html).toContain('data-type="math-inline"');
    expect(html).toContain('data-type="math-block"');
    expect(html).toContain('data-type="mermaid-block"');
    expect(html).toContain('<mark>重点</mark>');
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
  });

  it('serializes ProseMirror JSON back to clean GFM Markdown', () => {
    const md = editorJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '加粗', marks: [{ type: 'bold' }] },
            { type: 'text', text: '与' },
            { type: 'mathInline', attrs: { latex: 'x+1', delim: 'dollar' } },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '完成开发' }] }],
            },
          ],
        },
        {
          type: 'mermaidBlock',
          attrs: { code: 'flowchart LR\nA-->B' },
        },
      ],
    });
    expect(md).toContain('# 标题');
    expect(md).toContain('**加粗**与$x+1$');
    expect(md).toContain('- [x] 完成开发');
    expect(md).toContain('```mermaid\nflowchart LR\nA-->B\n```');
  });

  it('formats Chinese spacing and punctuation without corrupting code, URLs, or math', () => {
    const raw = `---
title: fnOS测试
---

飞牛fnOS支持Markdown,非常好用!

行内代码 \`飞牛fnOS\` 与链接 [官网](https://developer.fnnas.com/docs) 与公式 $a+b=1$ 保持原样。

\`\`\`ts
const label = "飞牛fnOS不该被改";
\`\`\`
`;
    const formatted = formatChineseMarkdown(raw);
    expect(formatted).toContain('title: fnOS测试');
    expect(formatted).toContain('飞牛 fnOS 支持 Markdown，非常好用！');
    expect(formatted).toContain('`飞牛fnOS`');
    expect(formatted).toContain('https://developer.fnnas.com/docs');
    expect(formatted).toContain('const label = "飞牛fnOS不该被改";');
  });

  it('converts external links to numbered footnotes for WeChat publish and sanitizes XSS', () => {
    const md = '欢迎访问 [飞牛开发者中心](https://developer.fnnas.com) <script>alert(1)</script>';
    const res = buildPublishHtml(md, 'wechat');
    expect(res.footnotesCount).toBe(1);
    expect(res.html).toContain('[1]');
    expect(res.html).toContain('https://developer.fnnas.com');
    expect(res.html).not.toContain('<script>');
  });
});
