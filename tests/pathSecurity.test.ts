import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PathAccessError,
  PathAccessGuard,
  decodePathOnce,
  isPathWithinRoot,
  validateCanonicalPrefix,
} from '../server/pathSecurity.js';
import type { TrimOpenApiClient } from '../server/types.js';

describe('pathSecurity & ACL guard', () => {
  let tmpRoot: string;
  let allowedDir: string;
  let siblingDir: string;
  let outsideFile: string;
  let allowedFile: string;
  let symlinkEscape: string;

  const mockTrimApi = (aclOverrides: Record<string, { r: boolean; w: boolean; d: boolean }> = {}): TrimOpenApiClient => ({
    async getPlatformConfig() {
      return {};
    },
    async getSharedAccessibleFolders() {
      return [];
    },
    async delSharedAccessibleFolder() {},
    async getUserAccessibleFolders(uid: number) {
      return uid === 1000 ? [allowedDir] : [];
    },
    async delUserAccessibleFolder() {},
    async checkUserACL(_uid, paths) {
      return paths.map((p) => {
        const ov = aclOverrides[p];
        if (ov) return { path: p, readable: ov.r, writable: ov.w, deletable: ov.d };
        return { path: p, readable: true, writable: true, deletable: true };
      });
    },
    async convertPath(paths) {
      return paths.map((p) => ({ path: p, semanticPath: path.basename(p) }));
    },
  });

  beforeEach(async () => {
    tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fnos-md-sec-')));
    allowedDir = path.join(tmpRoot, 'share');
    siblingDir = path.join(tmpRoot, 'share-other');
    await fs.mkdir(allowedDir, { recursive: true });
    await fs.mkdir(siblingDir, { recursive: true });

    allowedFile = path.join(allowedDir, 'note.md');
    outsideFile = path.join(siblingDir, 'secret.md');
    symlinkEscape = path.join(allowedDir, 'escape.md');

    await fs.writeFile(allowedFile, '# ok\n', 'utf8');
    await fs.writeFile(outsideFile, '# secret\n', 'utf8');
    await fs.symlink(outsideFile, symlinkEscape);
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('rejects /volume-fake and relative traversal in production volume validation', () => {
    expect(validateCanonicalPrefix('/vol1/1000/notes/a.md')).toBe('/vol1/1000/notes/a.md');
    expect(() => validateCanonicalPrefix('/volume-fake/a.md')).toThrow(PathAccessError);
    expect(() => validateCanonicalPrefix('/etc/passwd')).toThrow(PathAccessError);
    expect(() => validateCanonicalPrefix('/vol1/1000/../secret.md')).toThrow(PathAccessError);
    expect(() => validateCanonicalPrefix('relative/path.md')).toThrow(PathAccessError);
  });

  it('decodes path at most once and blocks malformed encodings or control bytes', () => {
    expect(decodePathOnce('%2Fvol1%2Fnotes%2F%E4%B8%AD%E6%96%87.md')).toBe('/vol1/notes/中文.md');
    expect(() => decodePathOnce('%E0%A4%A')).toThrow(PathAccessError);
    expect(() => decodePathOnce('/vol1/a%00b.md')).toThrow(PathAccessError);
  });

  it('enforces strict directory boundary (blocks prefix spoofing /share vs /share-other)', () => {
    expect(isPathWithinRoot('/vol1/share/a.md', '/vol1/share')).toBe(true);
    expect(isPathWithinRoot('/vol1/share', '/vol1/share')).toBe(true);
    expect(isPathWithinRoot('/vol1/share-other/a.md', '/vol1/share')).toBe(false);
  });

  it('blocks symlink escape outside authorized root', async () => {
    const guard = new PathAccessGuard({
      trimApi: mockTrimApi(),
      devStorageRoot: tmpRoot,
    });

    await expect(guard.authorizeExistingPath(1000, symlinkEscape, 'read', false)).rejects.toThrow(
      PathAccessError,
    );
  });

  it('blocks access from another user UID and respects ACL read/write/delete separation', async () => {
    const guard = new PathAccessGuard({
      trimApi: mockTrimApi({
        [allowedFile]: { r: true, w: false, d: false },
      }),
      devStorageRoot: tmpRoot,
    });

    // User 2000 has no authorized roots
    await expect(guard.authorizeExistingPath(2000, allowedFile, 'read', false)).rejects.toThrow(
      PathAccessError,
    );

    // User 1000 can read, cannot write or delete
    const readRes = await guard.authorizeExistingPath(1000, allowedFile, 'read', false);
    expect(readRes.acl.readable).toBe(true);
    expect(readRes.acl.writable).toBe(false);

    await expect(guard.authorizeExistingPath(1000, allowedFile, 'write', false)).rejects.toThrow(
      '写入权限',
    );
    await expect(guard.authorizeExistingPath(1000, allowedFile, 'delete', false)).rejects.toThrow(
      '删除权限',
    );
  });

  it('supports single-file entry grant while keeping sibling directory unauthorized', async () => {
    const guard = new PathAccessGuard({
      trimApi: mockTrimApi(),
      devStorageRoot: tmpRoot,
    });

    // Entry open succeeds because ACL readable=true
    const entry = await guard.authorizeExistingPath(1000, outsideFile, 'read', true);
    expect(entry.withinFolderRoot).toBe(false);
    expect(entry.realPath).toBe(outsideFile);

    // Subsequent read of same file works via ephemeral single-file grant,
    // while creating a child inside siblingDir is still forbidden.
    await expect(guard.authorizeNewChildPath(1000, siblingDir, 'new.md')).rejects.toThrow(
      PathAccessError,
    );
  });
});
