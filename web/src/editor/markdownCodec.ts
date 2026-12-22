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

const FRONT_MATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const EMPTY_FRONT_MATTER_RE = /^\uFEFF?---\r?\n---(?:\r?\n|$)/;

export function splitFrontMatter(markdown: string): FrontMatterSplit {
  const emptyMatch = EMPTY_FRONT_MATTER_RE.exec(markdown);
  if (emptyMatch) {
    return {
      frontMatter: '',
      body: markdown.slice(emptyMatch[0].length),
    };
  }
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
  const fmLines =
    frontMatter === null ? 0 : (frontMatter === '' ? 0 : frontMatter.split('\n').length) + 2;
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const items: OutlineItem[] = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let headingIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!inFence) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1]![0]!;
        fenceLen = openMatch[1]!.length;
        continue;
      }
    } else {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
      }
      continue;
    }

    // ATX heading: only strip optional closing hashes when preceded by whitespace (preserves "## C#")
    const atxMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (atxMatch) {
      const cleaned = atxMatch[2]!.replace(/\s+#+\s*$/, '').replace(/[*_`~[\]]/g, '').trim();
      items.push({
        id: `heading-${headingIndex}`,
        level: atxMatch[1]!.length,
        text: cleaned || '无标题章节',
        line: fmLines + i + 1,
        index: headingIndex,
      });
      headingIndex++;
      continue;
    }

    // Setext heading: non-empty paragraph line followed by === or ---
    const nextLine = lines[i + 1];
    if (
      line.trim() &&
      !/^\s{0,3}(?:>|[-*+]\s|\d+\.\s)/.test(line) &&
      nextLine !== undefined &&
      /^\s{0,3}(=+|-+)\s*$/.test(nextLine)
    ) {
      const level = nextLine.trim().startsWith('=') ? 1 : 2;
      const cleaned = line.trim().replace(/[*_`~[\]]/g, '').trim();
      items.push({
        id: `heading-${headingIndex}`,
        level,
        text: cleaned || '无标题章节',
        line: fmLines + i + 1,
        index: headingIndex,
      });
      headingIndex++;
      i++; // consume underline
    }
  }
  return items;
}

export function computeDocumentStats(markdown: string, isPlainText = false): DocumentStats {
  const lines = markdown ? markdown.replace(/\r\n/g, '\n').split('\n').length : 0;
  const textSource = isPlainText ? markdown : splitFrontMatter(markdown).body;
  const stripped = isPlainText
    ? textSource
    : textSource
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`]*`/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_~\-|]/g, ' ');

  const cjkMatches = stripped.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? [];
  const latinMatches = stripped.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? [];
  const words = cjkMatches.length + latinMatches.length;
  const characters = textSource.replace(/\s/g, '').length;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 350));

  return { words, characters, lines, readingMinutes };
}
