import { joinFrontMatter, splitFrontMatter } from './markdownCodec';

/**
 * One-click Chinese typography & spacing formatter (inspired by Blue Editor):
 * - Inserts space between CJK characters and ASCII alphanumerics
 * - Normalizes duplicate spaces and mixed Chinese/ASCII punctuation cleanly
 * - Strictly preserves fenced code blocks, inline code, URLs, math blocks, and YAML front matter
 */
export function formatChineseMarkdown(markdown: string): string {
  const { frontMatter, body } = splitFrontMatter(markdown);
  const protectedChunks: string[] = [];

  const stash = (match: string): string => {
    const idx = protectedChunks.length;
    protectedChunks.push(match);
    return `\uE000PROTECT${idx}\uE001`;
  };

  let text = body;
  // 1. Protect fenced code blocks
  text = text.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, stash);
  // 2. Protect block math
  text = text.replace(/\$\$[\s\S]*?\$\$/g, stash);
  text = text.replace(/\\\[[\s\S]*?\\\]/g, stash);
  // 3. Protect inline code
  text = text.replace(/`[^`\n]+`/g, stash);
  // 4. Protect inline math
  text = text.replace(/\\\([^\n]+?\\\)/g, stash);
  text = text.replace(/(?<!\\)\$(?!\s)[^$\n]+?(?<!\s)\$/g, stash);
  // 5. Protect markdown links/images URLs and raw URLs
  text = text.replace(/(!?\[[^\]]*\]\()([^)\s]+(?:\s+"[^"]*")?)(\))/g, (_m, a, url, c) => {
    return `${a}${stash(url)}${c}`;
  });
  text = text.replace(/https?:\/\/[^\s)<>]+/g, stash);

  // Insert spaces between CJK and Latin/digits (both directions)
  text = text.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2');
  text = text.replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');

  // Remove accidental spaces before Chinese full-width punctuation
  text = text.replace(/([\u4e00-\u9fff])\s+([，。！？；：、）】》」])/g, '$1$2');
  // Remove accidental spaces after Chinese opening brackets
  text = text.replace(/([（【《「])\s+([\u4e00-\u9fffA-Za-z0-9])/g, '$1$2');

  // Convert ASCII comma/semicolon/colon before CJK into full-width (preserves 1,000 and URLs)
  text = text.replace(/([A-Za-z0-9\u4e00-\u9fff]),([\u4e00-\u9fff])/g, '$1，$2');
  text = text.replace(/([A-Za-z0-9\u4e00-\u9fff]);([\u4e00-\u9fff])/g, '$1；$2');
  text = text.replace(/([\u4e00-\u9fff]):([\u4e00-\u9fff])/g, '$1：$2');
  text = text.replace(/([\u4e00-\u9fff])\?(\s|$)/g, '$1？$2');
  text = text.replace(/([\u4e00-\u9fff])!(\s|$)/g, '$1！$2');

  // Restore protected chunks in reverse order
  for (let i = protectedChunks.length - 1; i >= 0; i--) {
    text = text.replace(`\uE000PROTECT${i}\uE001`, () => protectedChunks[i]!);
  }

  return joinFrontMatter(frontMatter, text);
}
