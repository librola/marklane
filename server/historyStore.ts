import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { HistorySnapshotMeta } from './types.js';

const MAX_SNAPSHOTS_PER_DOC = 100;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024; // 4 MiB per snapshot

interface DocHistoryIndex {
  docKey: string;
  entries: HistorySnapshotMeta[];
}

function hashKey(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function summarizeContent(content: string): string {
  const firstLine = content
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return '（空文档）';
  return firstLine.replace(/^#+\s*/, '').slice(0, 60);
}

/**
 * Local Time Machine snapshot store stored inside TRIM_PKGVAR.
 * Strictly partitioned per trusted gateway UID with content-addressed deduplication.
 */
export class HistoryStore {
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.join(dataDir, 'history');
  }

  private userRoot(uid: number): string {
    return path.join(this.baseDir, `u_${uid}`);
  }

  private objectsDir(uid: number): string {
    return path.join(this.userRoot(uid), 'objects');
  }

  private indexPath(uid: number, realFilePath: string): string {
    const docKey = hashKey(realFilePath);
    return path.join(this.userRoot(uid), 'index', `${docKey}.json`);
  }

  private async ensureDirs(uid: number): Promise<void> {
    await fs.mkdir(this.objectsDir(uid), { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(this.userRoot(uid), 'index'), { recursive: true, mode: 0o700 });
  }

  private async readIndex(uid: number, realFilePath: string): Promise<DocHistoryIndex> {
    const docKey = hashKey(realFilePath);
    const idxFile = this.indexPath(uid, realFilePath);
    try {
      const raw = await fs.readFile(idxFile, 'utf8');
      const parsed = JSON.parse(raw) as DocHistoryIndex;
      if (Array.isArray(parsed.entries)) {
        return parsed;
      }
    } catch {
      // Missing or corrupted index starts clean without throwing.
    }
    return { docKey, entries: [] };
  }

  private async writeIndex(uid: number, realFilePath: string, index: DocHistoryIndex): Promise<void> {
    await this.ensureDirs(uid);
    const idxFile = this.indexPath(uid, realFilePath);
    const tmpFile = `${idxFile}.${randomUUID()}.tmp`;
    await fs.writeFile(tmpFile, JSON.stringify(index, null, 2), { mode: 0o600 });
    await fs.rename(tmpFile, idxFile);
  }

  async recordSnapshot(
    uid: number,
    realFilePath: string,
    content: string,
    reason: HistorySnapshotMeta['reason'],
  ): Promise<HistorySnapshotMeta | null> {
    const buf = Buffer.from(content, 'utf8');
    if (buf.byteLength > MAX_SNAPSHOT_BYTES) {
      return null;
    }

    await this.ensureDirs(uid);
    const sha256 = hashKey(content);
    const index = await this.readIndex(uid, realFilePath);

    // Avoid flooding history with duplicate auto snapshots of identical text.
    const latest = index.entries[0];
    if (reason === 'auto' && latest && latest.sha256 === sha256) {
      return latest;
    }

    const objectPath = path.join(this.objectsDir(uid), `${sha256}.md`);
    try {
      await fs.access(objectPath);
    } catch {
      const tmpObj = `${objectPath}.${randomUUID()}.tmp`;
      await fs.writeFile(tmpObj, buf, { mode: 0o600 });
      await fs.rename(tmpObj, objectPath);
    }

    const entry: HistorySnapshotMeta = {
      id: randomUUID(),
      createdAt: Date.now(),
      reason,
      sha256,
      byteLength: buf.byteLength,
      lineCount: content ? content.split('\n').length : 0,
      summary: summarizeContent(content),
    };

    index.entries.unshift(entry);
    if (index.entries.length > MAX_SNAPSHOTS_PER_DOC) {
      index.entries = index.entries.slice(0, MAX_SNAPSHOTS_PER_DOC);
    }

    await this.writeIndex(uid, realFilePath, index);
    return entry;
  }

  async listSnapshots(uid: number, realFilePath: string): Promise<HistorySnapshotMeta[]> {
    const index = await this.readIndex(uid, realFilePath);
    return index.entries;
  }

  async getSnapshotContent(
    uid: number,
    realFilePath: string,
    snapshotId: string,
  ): Promise<{ meta: HistorySnapshotMeta; content: string } | null> {
    const index = await this.readIndex(uid, realFilePath);
    const meta = index.entries.find((e) => e.id === snapshotId);
    if (!meta) return null;
    if (!/^[a-f0-9]{64}$/.test(meta.sha256)) return null;

    const objectPath = path.join(this.objectsDir(uid), `${meta.sha256}.md`);
    try {
      const content = await fs.readFile(objectPath, 'utf8');
      return { meta, content };
    } catch {
      return null;
    }
  }
}
