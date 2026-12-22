import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DirectoryEntry,
  SearchHit,
  TrimOpenApiClient,
} from './types.js';
import { PathAccessError, PathAccessGuard, isPathWithinRoot } from './pathSecurity.js';

const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdown', '.mkd', '.mdx', '.txt']);
const MAX_DIR_ITEMS = 1000;
const MAX_SEARCH_DEPTH = 8;
const MAX_SEARCH_FILES = 600;
const MAX_SEARCH_HITS = 300;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024; // 1 MiB per file in workspace search

export function isMarkdownFilename(name: string): boolean {
  return MARKDOWN_EXTS.has(path.extname(name).toLowerCase());
}

export async function convertPathsSafely(
  trimApi: TrimOpenApiClient,
  paths: string[],
  language: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (paths.length === 0) return result;
  try {
    const converted = await trimApi.convertPath(paths, language || 'zh-CN');
    for (const item of converted) {
      if (item?.path && item?.semanticPath) {
        result.set(item.path, item.semanticPath);
      }
    }
  } catch {
    // Fallback to basename so internal /vol paths are never leaked to the UI.
  }
  for (const p of paths) {
    if (!result.has(p)) {
      result.set(p, path.basename(p));
    }
  }
  return result;
}

export async function listDirectoryEntries(
  guard: PathAccessGuard,
  trimApi: TrimOpenApiClient,
  uid: number,
  rawDirPath: string,
  language: string,
): Promise<{
  dirPath: string;
  semanticPath: string;
  writable: boolean;
  entries: DirectoryEntry[];
  truncated: boolean;
}> {
  const { realPath: dirPath, acl: dirAcl } = await guard.authorizeExistingPath(
    uid,
    rawDirPath,
    'read',
    false,
  );

  const dirStat = await fs.lstat(dirPath);
  if (!dirStat.isDirectory()) {
    throw new PathAccessError('指定路径不是目录', 400, 'NOT_A_DIRECTORY');
  }

  const rawEntries = await fs.readdir(dirPath, { withFileTypes: true });
  const { allRealRoots } = await guard.getAuthorizedRoots(uid);

  const candidates: Array<{
    name: string;
    realPath: string;
    isDirectory: boolean;
    size: number;
    mtimeMs: number;
  }> = [];

  for (const dirent of rawEntries) {
    if (dirent.name.startsWith('.') && dirent.name !== '.github') continue;
    if (dirent.name.endsWith('.fnos-md-tmp')) continue;
    const childFull = path.join(dirPath, dirent.name);
    try {
      const lstat = await fs.lstat(childFull);
      if (lstat.isSymbolicLink()) {
        // Resolve symlink and drop if it escapes authorized roots.
        const real = await fs.realpath(childFull);
        if (!allRealRoots.some((root) => isPathWithinRoot(real, root))) {
          continue;
        }
        const realStat = await fs.stat(real);
        if (!realStat.isDirectory() && !realStat.isFile()) continue;
        candidates.push({
          name: dirent.name,
          realPath: real,
          isDirectory: realStat.isDirectory(),
          size: realStat.size,
          mtimeMs: realStat.mtimeMs,
        });
      } else if (lstat.isDirectory() || lstat.isFile()) {
        candidates.push({
          name: dirent.name,
          realPath: childFull,
          isDirectory: lstat.isDirectory(),
          size: lstat.size,
          mtimeMs: lstat.mtimeMs,
        });
      }
    } catch {
      // Skip vanished or unreadable entries.
    }
  }

  candidates.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' });
  });

  const truncated = candidates.length > MAX_DIR_ITEMS;
  const sliced = candidates.slice(0, MAX_DIR_ITEMS);
  const childPaths = sliced.map((c) => c.realPath);

  const [acls, semanticMap] = await Promise.all([
    childPaths.length > 0 ? trimApi.checkUserACL(uid, childPaths).catch(() => []) : Promise.resolve([]),
    convertPathsSafely(trimApi, [dirPath, ...childPaths], language),
  ]);

  const aclMap = new Map(acls.map((item) => [item.path, item]));
  const entries: DirectoryEntry[] = [];

  for (const item of sliced) {
    const acl = aclMap.get(item.realPath);
    if (!acl?.readable) continue;
    const isMd = !item.isDirectory && isMarkdownFilename(item.name);
    if (!item.isDirectory && !isMd) continue;

    entries.push({
      name: item.name,
      path: item.realPath,
      semanticPath: semanticMap.get(item.realPath) ?? item.name,
      isDirectory: item.isDirectory,
      isMarkdown: isMd,
      size: item.size,
      mtimeMs: item.mtimeMs,
      writable: Boolean(acl.writable),
      deletable: Boolean(acl.deletable),
    });
  }

  return {
    dirPath,
    semanticPath: semanticMap.get(dirPath) ?? path.basename(dirPath),
    writable: dirAcl.writable,
    entries,
    truncated,
  };
}

export async function searchWorkspaceFiles(
  guard: PathAccessGuard,
  trimApi: TrimOpenApiClient,
  uid: number,
  rawRootPath: string,
  query: string,
  options: { regex?: boolean; caseSensitive?: boolean; language: string },
): Promise<{ hits: SearchHit[]; scannedFiles: number; skippedFiles: number; truncated: boolean }> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { hits: [], scannedFiles: 0, skippedFiles: 0, truncated: false };
  }
  if (trimmed.length > 200) {
    throw new PathAccessError('搜索词过长', 400, 'INVALID_QUERY');
  }

  let matcher: RegExp;
  try {
    const flags = options.caseSensitive ? 'g' : 'gi';
    const pattern = options.regex
      ? trimmed
      : trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matcher = new RegExp(pattern, flags);
  } catch {
    throw new PathAccessError('正则表达式语法无效', 400, 'INVALID_REGEX');
  }

  const { realPath: rootDir } = await guard.authorizeExistingPath(uid, rawRootPath, 'read', false);
  const { allRealRoots } = await guard.getAuthorizedRoots(uid);

  const hits: SearchHit[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;
  let truncated = false;
  const visitedDirs = new Set<string>();

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > MAX_SEARCH_DEPTH || scannedFiles >= MAX_SEARCH_FILES || hits.length >= MAX_SEARCH_HITS) {
      truncated = true;
      return;
    }
    if (visitedDirs.has(currentDir)) return;
    visitedDirs.add(currentDir);

    let dirents;
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      skippedFiles++;
      return;
    }

    const fileBatch: string[] = [];
    const subDirs: string[] = [];

    for (const d of dirents) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const full = path.join(currentDir, d.name);
      try {
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) continue; // Do not follow symlinks during recursive search.
        if (st.isDirectory()) {
          if (allRealRoots.some((root) => isPathWithinRoot(full, root))) {
            subDirs.push(full);
          }
        } else if (st.isFile() && isMarkdownFilename(d.name)) {
          if (st.size > MAX_SEARCH_FILE_BYTES) {
            skippedFiles++;
            continue;
          }
          fileBatch.push(full);
        }
      } catch {
        skippedFiles++;
      }
    }

    if (fileBatch.length > 0) {
      const acls = await trimApi.checkUserACL(uid, fileBatch).catch(() => []);
      const readableSet = new Set(acls.filter((a) => a.readable).map((a) => a.path));

      for (const filePath of fileBatch) {
        if (scannedFiles >= MAX_SEARCH_FILES || hits.length >= MAX_SEARCH_HITS) {
          truncated = true;
          break;
        }
        if (!readableSet.has(filePath)) {
          skippedFiles++;
          continue;
        }
        scannedFiles++;
        let text: string;
        try {
          text = await fs.readFile(filePath, 'utf8');
        } catch {
          skippedFiles++;
          continue;
        }

        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const lineText = lines[i] ?? '';
          matcher.lastIndex = 0;
          const m = matcher.exec(lineText);
          if (m) {
            hits.push({
              path: filePath,
              semanticPath: '',
              name: path.basename(filePath),
              line: i + 1,
              column: m.index + 1,
              preview: lineText.trim().slice(0, 160),
            });
            if (hits.length >= MAX_SEARCH_HITS) {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    for (const sub of subDirs) {
      if (scannedFiles >= MAX_SEARCH_FILES || hits.length >= MAX_SEARCH_HITS) {
        truncated = true;
        break;
      }
      await walk(sub, depth + 1);
    }
  }

  await walk(rootDir, 0);

  const uniquePaths = Array.from(new Set(hits.map((h) => h.path)));
  const semanticMap = await convertPathsSafely(trimApi, uniquePaths, options.language);
  for (const hit of hits) {
    hit.semanticPath = semanticMap.get(hit.path) ?? hit.name;
  }

  return { hits, scannedFiles, skippedFiles, truncated };
}
