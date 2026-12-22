// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  computeDocumentStats,
  extractOutline,
  joinFrontMatter,
  splitFrontMatter,
} from '../web/src/editor/markdownCodec';
import { renderMarkdownToCleanHtml } from '../web/src/editor/exportDocument';

describe('markdownCodec and exportDocument', () => {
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

  it('preserves trailing # in titles like "## C#", handles 4-backtick fences, Setext headings, and empty front matter', () => {
    const md = `---\n---\n# C# 指南\n\n\`\`\`\`markdown\n\`\`\`js\n# still inside 4-backtick fence\n\`\`\`\n\`\`\`\`\n\n## C#\n\nSetext 标题\n---\n`;
    const { frontMatter } = splitFrontMatter(md);
    expect(frontMatter).toBe('');
    const outline = extractOutline(md);
    expect(outline.map((i) => [i.level, i.text])).toEqual([
      [1, 'C# 指南'],
      [2, 'C#'],
      [2, 'Setext 标题'],
    ]);
  });

  it('computes CJK + Latin word count and reading time accurately', () => {
    const stats = computeDocumentStats('# 飞牛NAS\nHello world 测试文档');
    expect(stats.words).toBe(9);
    expect(stats.readingMinutes).toBe(1);
    expect(computeDocumentStats('').readingMinutes).toBe(0);
    const txtStats = computeDocumentStats('--- keep --- `code`', true);
    expect(txtStats.words).toBe(2);
  });

  it('renders clean export HTML without leaking front matter and sanitizes XSS payloads', async () => {
    const md = '---\ntitle: SecretMeta\n---\n\n# 标题\n\n欢迎访问 [飞牛开发者中心](https://developer.fnnas.com) <script>alert(1)</script>';
    const html = await renderMarkdownToCleanHtml(md);
    expect(html).toContain('<h1');
    expect(html).toContain('https://developer.fnnas.com');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('SecretMeta');
  });
});
