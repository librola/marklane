import fs from 'node:fs/promises';
import path from 'node:path';
import type { AclPermission, TrimOpenApiClient } from './types.js';

export class PathAccessError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 403,
    code = 'FORBIDDEN',
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PathAccessError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const VALID_FNOS_VOL_RE = /^\/vol[0-9]+(?:\/|$)/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Decode a URI path component at most once; reject invalid encodings or control bytes.
 */
export function decodePathOnce(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new PathAccessError('文件路径不能为空', 400, 'INVALID_PATH');
  }
  if (raw.length > 4096) {
    throw new PathAccessError('文件路径过长', 400, 'INVALID_PATH');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new PathAccessError('文件路径包含非法编码', 400, 'INVALID_ENCODING');
  }
  if (CONTROL_CHARS_RE.test(decoded) || decoded.includes('\\')) {
    throw new PathAccessError('文件路径包含非法字符', 400, 'INVALID_PATH');
  }
  return decoded;
}

/**
 * Validate raw filesystem path syntax without relying on naive startsWith('/vol').
 */
export function validateCanonicalPrefix(
  candidate: string,
  devStorageRoot?: string,
): string {
  if (!path.isAbsolute(candidate)) {
    throw new PathAccessError('仅允许绝对路径', 400, 'INVALID_PATH');
  }
  if (CONTROL_CHARS_RE.test(candidate) || candidate.includes('\\')) {
    throw new PathAccessError('路径包含非法字符', 400, 'INVALID_PATH');
  }

  const segments = candidate.split('/');
  if (segments.includes('..') || segments.includes('.')) {
    throw new PathAccessError('路径不得包含相对跳转段', 400, 'PATH_TRAVERSAL');
  }

  const normalized = path.posix.normalize(candidate);
  if (devStorageRoot) {
    const devNorm = path.resolve(devStorageRoot);
    if (normalized === devNorm || normalized.startsWith(devNorm + path.sep)) {
      return normalized;
    }
    throw new PathAccessError('路径不在开发沙箱允许目录内', 403, 'OUTSIDE_VOLUME');
  }

  if (!VALID_FNOS_VOL_RE.test(normalized)) {
    throw new PathAccessError('仅允许访问真实 /vol* 存储卷路径', 403, 'OUTSIDE_VOLUME');
  }
  return normalized;
}

export function isPathWithinRoot(realTarget: string, realRoot: string): boolean {
  if (realTarget === realRoot) return true;
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  return realTarget.startsWith(prefix);
}

export function validateSafeEntryName(name: string): string {
  if (typeof name !== 'string') {
    throw new PathAccessError('文件名无效', 400, 'INVALID_NAME');
  }
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.length > 255 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    CONTROL_CHARS_RE.test(trimmed)
  ) {
    throw new PathAccessError('文件名包含非法字符', 400, 'INVALID_NAME');
  }
  return trimmed;
}

export interface AuthorizedFileGuardOptions {
  trimApi: TrimOpenApiClient;
  devStorageRoot?: string;
}

/**
 * Tracks ephemeral single-file grants opened via fnOS fileTypes entry or pickUserFile(directory:false)
 * per trusted gateway UID. Every access still undergoes full realpath + volume + ACL checks.
 */
export class PathAccessGuard {
  private readonly trimApi: TrimOpenApiClient;
  private readonly devStorageRoot?: string;
  private readonly singleFileGrants = new Map<number, Set<string>>();

  constructor({ trimApi, devStorageRoot }: AuthorizedFileGuardOptions) {
    this.trimApi = trimApi;
    this.devStorageRoot = devStorageRoot;
  }

  async registerSingleFileGrant(uid: number, rawPath: string): Promise<string> {
    const normalized = validateCanonicalPrefix(rawPath, this.devStorageRoot);
    let realTarget: string;
    try {
      realTarget = await fs.realpath(normalized);
    } catch {
      throw new PathAccessError('目标文件不存在或不可访问', 404, 'NOT_FOUND');
    }
    validateCanonicalPrefix(realTarget, this.devStorageRoot);
    const acl = await this.checkSingleAcl(uid, realTarget);
    if (!acl.readable) {
      throw new PathAccessError('当前用户对该文件无读取权限', 403, 'ACL_DENIED');
    }
    let set = this.singleFileGrants.get(uid);
    if (!set) {
      set = new Set<string>();
      this.singleFileGrants.set(uid, set);
    }
    if (set.size >= 256) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
    set.add(realTarget);
    return realTarget;
  }

  async getAuthorizedRoots(uid: number): Promise<{
    userRoots: string[];
    sharedRoots: string[];
    allRealRoots: string[];
  }> {
    const [userRaw, sharedRaw] = await Promise.all([
      this.trimApi.getUserAccessibleFolders(uid).catch(() => []),
      this.trimApi.getSharedAccessibleFolders().catch(() => []),
    ]);

    const resolveValid = async (items: string[]): Promise<string[]> => {
      const out: string[] = [];
      for (const item of items) {
        try {
          const normalized = validateCanonicalPrefix(item, this.devStorageRoot);
          const real = await fs.realpath(normalized);
          validateCanonicalPrefix(real, this.devStorageRoot);
          out.push(real);
        } catch {
          // Skip invalid or vanished folders rather than crashing the whole listing.
        }
      }
      return Array.from(new Set(out));
    };

    const [userRoots, sharedRoots] = await Promise.all([
      resolveValid(userRaw),
      resolveValid(sharedRaw),
    ]);

    return {
      userRoots,
      sharedRoots,
      allRealRoots: Array.from(new Set([...userRoots, ...sharedRoots])),
    };
  }

  async checkSingleAcl(uid: number, realPath: string): Promise<AclPermission> {
    try {
      const [perm] = await this.trimApi.checkUserACL(uid, [realPath]);
      return (
        perm ?? {
          path: realPath,
          readable: false,
          writable: false,
          deletable: false,
        }
      );
    } catch {
      return {
        path: realPath,
        readable: false,
        writable: false,
        deletable: false,
      };
    }
  }

  /**
   * Resolve and authorize an existing file or directory path for the given operation.
   */
  async authorizeExistingPath(
    uid: number,
    rawPath: string,
    requiredOp: 'read' | 'write' | 'delete',
    allowSingleFileEntry = false,
  ): Promise<{ realPath: string; acl: AclPermission; withinFolderRoot: boolean }> {
    const normalized = validateCanonicalPrefix(rawPath, this.devStorageRoot);
    let realTarget: string;
    try {
      realTarget = await fs.realpath(normalized);
    } catch {
      throw new PathAccessError('路径不存在或无法访问', 404, 'NOT_FOUND');
    }

    // Re-check volume constraint after resolving symlinks to block symlink escape.
    validateCanonicalPrefix(realTarget, this.devStorageRoot);

    const { allRealRoots } = await this.getAuthorizedRoots(uid);
    const withinFolderRoot = allRealRoots.some((root) => isPathWithinRoot(realTarget, root));
    const hasSingleGrant = this.singleFileGrants.get(uid)?.has(realTarget) ?? false;

    if (!withinFolderRoot && !hasSingleGrant) {
      if (allowSingleFileEntry) {
        // File opened directly from fnOS File Manager with automatic single-file grant:
        // verify ACL strictly before registering this single file.
        const entryAcl = await this.checkSingleAcl(uid, realTarget);
        if (!entryAcl.readable) {
          throw new PathAccessError('当前用户无权访问该文件', 403, 'ACL_DENIED');
        }
        await this.registerSingleFileGrant(uid, realTarget);
        if (requiredOp === 'write' && !entryAcl.writable) {
          throw new PathAccessError('当前用户对该文件无写入权限', 403, 'ACL_DENIED');
        }
        if (requiredOp === 'delete' && !entryAcl.deletable) {
          throw new PathAccessError('当前用户对该文件无删除权限', 403, 'ACL_DENIED');
        }
        return { realPath: realTarget, acl: entryAcl, withinFolderRoot: false };
      }

      throw new PathAccessError('路径不在已授权目录范围内', 403, 'NOT_AUTHORIZED', {
        parentDir: path.dirname(realTarget),
      });
    }

    const acl = await this.checkSingleAcl(uid, realTarget);
    if (requiredOp === 'read' && !acl.readable) {
      throw new PathAccessError('当前用户无读取权限', 403, 'ACL_DENIED');
    }
    if (requiredOp === 'write' && !acl.writable) {
      throw new PathAccessError('当前用户无写入权限', 403, 'ACL_DENIED');
    }
    if (requiredOp === 'delete' && !acl.deletable) {
      throw new PathAccessError('当前用户无删除权限', 403, 'ACL_DENIED');
    }

    return { realPath: realTarget, acl, withinFolderRoot };
  }

  /**
   * Authorize creating a new file or subdirectory inside an authorized parent folder.
   */
  async authorizeNewChildPath(
    uid: number,
    parentRawPath: string,
    entryName: string,
  ): Promise<{ realParent: string; targetPath: string }> {
    const safeName = validateSafeEntryName(entryName);
    const { realPath: realParent } = await this.authorizeExistingPath(
      uid,
      parentRawPath,
      'write',
      false,
    );

    const stat = await fs.lstat(realParent);
    if (!stat.isDirectory()) {
      throw new PathAccessError('父路径不是目录', 400, 'NOT_A_DIRECTORY');
    }

    const targetPath = path.join(realParent, safeName);
    // Guard against pre-existing symlink at target location.
    try {
      const existingStat = await fs.lstat(targetPath);
      if (existingStat.isSymbolicLink()) {
        throw new PathAccessError('目标位置存在符号链接，已拒绝写入', 403, 'SYMLINK_BLOCKED');
      }
    } catch (err) {
      if (err instanceof PathAccessError) throw err;
      // ENOENT is expected for new child.
    }

    return { realParent, targetPath };
  }
}
