let katexPromise: Promise<typeof import('katex')> | null = null;
let mermaidPromise: Promise<typeof import('mermaid')> | null = null;
let lastMermaidTheme: 'default' | 'dark' | null = null;
let mermaidCounter = 0;

/**
 * Lazy-load KaTeX + stylesheet on demand so plain text documents open instantaneously.
 */
export async function renderKatexHtml(latex: string, displayMode: boolean): Promise<string> {
  if (!katexPromise) {
    katexPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => mod);
  }
  const katex = (await katexPromise).default;
  return katex.renderToString(latex || ' ', {
    displayMode,
    throwOnError: false,
    strict: false,
    trust: false,
  });
}

/**
 * Lazy-load Mermaid on demand and automatically follow light/dark skin polarity.
 */
export async function renderMermaidSvg(
  code: string,
  isDark: boolean,
): Promise<{ svg: string; error?: string }> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid');
  }
  const mermaid = (await mermaidPromise).default;
  const theme = isDark ? 'dark' : 'default';
  if (lastMermaidTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
    });
    lastMermaidTheme = theme;
  }

  const trimmed = code.trim();
  if (!trimmed) {
    return { svg: '', error: 'Mermaid 图表代码为空' };
  }

  try {
    const id = `fnos-mermaid-${++mermaidCounter}`;
    const { svg } = await mermaid.render(id, trimmed);
    return { svg };
  } catch (err) {
    return {
      svg: '',
      error: err instanceof Error ? err.message : 'Mermaid 语法解析失败',
    };
  }
}
