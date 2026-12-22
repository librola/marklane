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
