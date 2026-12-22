import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EncodingLossError,
  decodeDocumentBuffer,
  encodeDocumentContent,
} from '../server/encoding.js';
import {
  FileConflictError,
  atomicSaveDocumentFile,
  readDocumentFile,
} from '../server/atomicFile.js';
import { HistoryStore } from '../server/historyStore.js';

describe('encoding, atomicSave, and HistoryStore', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnos-md-io-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('round-trips UTF-8 BOM, UTF-16LE, and GBK while preserving CRLF line endings', () => {
    const text = '# 飞牛文档\n第二行正文';

    for (const enc of ['utf-8', 'utf-8-bom', 'utf-16le', 'utf-16be', 'gbk', 'gb18030'] as const) {
      const encoded = encodeDocumentContent(text, enc, 'CRLF');
      const decoded = decodeDocumentBuffer(encoded, enc === 'gbk' ? 'gbk' : undefined);
      expect(decoded.content).toBe(text);
      expect(decoded.lineEnding).toBe('CRLF');
      expect(decoded.hasLossyBytes).toBe(false);
    }
  });

  it('rejects lossy save when legacy GBK cannot represent emojis', () => {
    expect(() => encodeDocumentContent('你好 🚀 飞牛', 'gbk', 'LF')).toThrow(EncodingLossError);
  });

  it('detects external concurrent modification via SHA-256 and blocks silent overwrite', async () => {
    const file = path.join(tmpDir, 'doc.md');
    await fs.writeFile(file, '# v1\n', 'utf8');

    const opened = await readDocumentFile(file);
    expect(opened.content).toBe('# v1\n');

    // Simulate external SMB edit on disk
    await fs.writeFile(file, '# v2 from SMB\n', 'utf8');

    // Saving with stale expectedSha256 must throw 409 FileConflictError
    await expect(
      atomicSaveDocumentFile({
        realPath: file,
        content: '# my local draft\n',
        encoding: 'utf-8',
        lineEnding: 'LF',
        expectedSha256: opened.sha256,
      }),
    ).rejects.toThrow(FileConflictError);

    // Disk file must remain untouched
    expect(await fs.readFile(file, 'utf8')).toBe('# v2 from SMB\n');

    // Force overwrite succeeds and leaves no stray temp files
    const saved = await atomicSaveDocumentFile({
      realPath: file,
      content: '# resolved draft\n',
      encoding: 'utf-8',
      lineEnding: 'LF',
      expectedSha256: opened.sha256,
      forceOverwrite: true,
    });
    expect(saved.sha256).toHaveLength(64);
    expect(await fs.readFile(file, 'utf8')).toBe('# resolved draft\n');
    const dirItems = await fs.readdir(tmpDir);
    expect(dirItems).toEqual(['doc.md']);
  });

  it('isolates Time Machine snapshots per user UID and deduplicates auto snapshots', async () => {
    const store = new HistoryStore(path.join(tmpDir, 'var'));
    const docPath = '/vol1/1000/notes/test.md';

    const s1 = await store.recordSnapshot(1000, docPath, '# v1\n', 'auto');
    const s1Dup = await store.recordSnapshot(1000, docPath, '# v1\n', 'auto');
    expect(s1?.id).toBe(s1Dup?.id);

    const s2 = await store.recordSnapshot(1000, docPath, '# v2\n更新内容', 'auto');
    expect(s2?.id).not.toBe(s1?.id);

    const listUser1000 = await store.listSnapshots(1000, docPath);
    const listUser2000 = await store.listSnapshots(2000, docPath);
    expect(listUser1000).toHaveLength(2);
    expect(listUser2000).toHaveLength(0);

    const restored = await store.getSnapshotContent(1000, docPath, s1!.id);
    expect(restored?.content).toBe('# v1\n');
  });
});
