import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { decodeDocumentBuffer, encodeDocumentContent, sha256Buffer } from './encoding.js';
import type { DecodedDocument, LineEnding, SupportedEncoding } from './types.js';

export const MAX_OPEN_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap for NAS web editor
export const LARGE_FILE_THRESHOLD_BYTES = 2 * 1024 * 1024; // >2 MiB auto-switches to CodeMirror source mode

export class FileConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'FILE_CONFLICT';
  readonly diskSha256: string;
  readonly diskContent: string;
  readonly diskMtimeMs: number;

  constructor(diskSha256: string, diskContent: string, diskMtimeMs: number) {
    super('文件已被外部程序或其他设备修改，已阻止静默覆盖');
    this.name = 'FileConflictError';
    this.diskSha256 = diskSha256;
    this.diskContent = diskContent;
    this.diskMtimeMs = diskMtimeMs;
  }
}

export class FileTooLargeError extends Error {
  readonly statusCode = 413;
  readonly code = 'FILE_TOO_LARGE';
  constructor(byteLength: number) {
    super(`文件体积 ${(byteLength / (1024 * 1024)).toFixed(2)} MiB 超过编辑上限（16 MiB）`);
    this.name = 'FileTooLargeError';
  }
}

export async function readDocumentFile(
  realPath: string,
  explicitEncoding?: SupportedEncoding,
): Promise<DecodedDocument & { mtimeMs: number; largeFileMode: boolean }> {
  const stat = await fs.stat(realPath);
  if (!stat.isFile()) {
    throw new Error('目标不是普通文件');
  }
  if (stat.size > MAX_OPEN_FILE_BYTES) {
    throw new FileTooLargeError(stat.size);
  }
  const buffer = await fs.readFile(realPath);
  const decoded = decodeDocumentBuffer(buffer, explicitEncoding);
  return {
    ...decoded,
    mtimeMs: stat.mtimeMs,
    largeFileMode: buffer.byteLength > LARGE_FILE_THRESHOLD_BYTES,
  };
}

export interface AtomicSaveOptions {
  realPath: string;
  content: string;
  encoding: SupportedEncoding;
  lineEnding: LineEnding;
  expectedSha256?: string;
  forceOverwrite?: boolean;
}

export interface AtomicSaveResult {
  sha256: string;
  byteLength: number;
  mtimeMs: number;
  previousBuffer?: Buffer;
}

/**
 * Atomically write a Markdown document to disk:
 * 1. Check current disk SHA-256 against expectedSha256 (prevent silent overwrite from SMB / other devices).
 * 2. Encode with lossless check.
 * 3. Write adjacent temp file, fsync, re-check disk hash, then atomic rename.
 */
export async function atomicSaveDocumentFile({
  realPath,
  content,
  encoding,
  lineEnding,
  expectedSha256,
  forceOverwrite = false,
}: AtomicSaveOptions): Promise<AtomicSaveResult> {
  const encodedBuffer = encodeDocumentContent(content, encoding, lineEnding);
  if (encodedBuffer.byteLength > MAX_OPEN_FILE_BYTES) {
    throw new FileTooLargeError(encodedBuffer.byteLength);
  }

  let previousBuffer: Buffer | undefined;
  let currentDiskSha: string | undefined;
  let originalMode = 0o644;

  try {
    const stat = await fs.lstat(realPath);
    if (stat.isSymbolicLink()) {
      throw new Error('拒绝直接覆盖符号链接');
    }
    originalMode = stat.mode & 0o777;
    previousBuffer = await fs.readFile(realPath);
    currentDiskSha = sha256Buffer(previousBuffer);

    if (!forceOverwrite && expectedSha256 && currentDiskSha !== expectedSha256) {
      const diskDecoded = decodeDocumentBuffer(previousBuffer, encoding);
      throw new FileConflictError(currentDiskSha, diskDecoded.content, stat.mtimeMs);
    }
  } catch (err) {
    if (err instanceof FileConflictError) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') throw err;
  }

  const dir = path.dirname(realPath);
  const base = path.basename(realPath);
  const tempName = `.${base}.fnos-md-tmp.${randomBytes(6).toString('hex')}`;
  const tempPath = path.join(dir, tempName);

  const handle = await fs.open(tempPath, 'wx', originalMode);
  try {
    await handle.writeFile(encodedBuffer);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
  await handle.close();

  try {
    // Re-verify disk hash right before atomic swap to minimize TOCTOU window.
    if (!forceOverwrite && expectedSha256) {
      try {
        const latestStat = await fs.lstat(realPath);
        if (latestStat.isSymbolicLink()) {
          throw new Error('目标路径在写入期间被替换为符号链接');
        }
        const latestBuf = await fs.readFile(realPath);
        const latestSha = sha256Buffer(latestBuf);
        if (latestSha !== expectedSha256) {
          const diskDecoded = decodeDocumentBuffer(latestBuf, encoding);
          throw new FileConflictError(latestSha, diskDecoded.content, latestStat.mtimeMs);
        }
      } catch (err) {
        if (err instanceof FileConflictError) throw err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') throw err;
      }
    }

    await fs.rename(tempPath, realPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }

  const newStat = await fs.stat(realPath);
  return {
    sha256: sha256Buffer(encodedBuffer),
    byteLength: encodedBuffer.byteLength,
    mtimeMs: newStat.mtimeMs,
    previousBuffer,
  };
}
