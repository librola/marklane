import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { TrimOpenApiClient } from './types.js';
import {
  PathAccessError,
  PathAccessGuard,
  decodePathOnce,
  validateSafeEntryName,
} from './pathSecurity.js';
import { convertPathsSafely } from './workspaceService.js';

const MAX_IMAGE_READ_BYTES = 15 * 1024 * 1024; // 15 MiB
const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MiB

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
};

export interface ImageReadResult {
  buffer: Buffer;
  mimeType: string;
  isSvg: boolean;
}

/**
 * Safely resolve and read a local image referenced by a Markdown document.
 * Enforces authorized roots, symlink safety, and per-user ACL.
 * If the document was opened via single-file grant and its parent folder is not authorized,
 * returns IMAGE_DIR_NOT_AUTHORIZED with semantic parent path so UI can guide one-click folder auth.
 */
export async function readDocumentImage(
  guard: PathAccessGuard,
  trimApi: TrimOpenApiClient,
  uid: number,
  rawDocPath: string,
  rawSrc: string,
  language: string,
): Promise<ImageReadResult> {
  const { realPath: realDoc } = await guard.authorizeExistingPath(uid, rawDocPath, 'read', true);
  const decodedSrc = decodePathOnce(rawSrc).split(/[?#]/)[0] ?? '';
  if (!decodedSrc) {
    throw new PathAccessError('图片路径无效', 400, 'INVALID_IMAGE_PATH');
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decodedSrc)) {
    throw new PathAccessError('不允许代理外部协议图片', 400, 'INVALID_IMAGE_PATH');
  }

  const candidate = path.isAbsolute(decodedSrc)
    ? decodedSrc
    : path.resolve(path.dirname(realDoc), decodedSrc);

  const ext = path.extname(candidate).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    throw new PathAccessError('不支持的图片格式', 415, 'UNSUPPORTED_IMAGE_TYPE');
  }

  try {
    const { realPath: realImg } = await guard.authorizeExistingPath(uid, candidate, 'read', false);
    const stat = await fs.stat(realImg);
    if (!stat.isFile()) {
      throw new PathAccessError('图片不是普通文件', 404, 'NOT_FOUND');
    }
    if (stat.size > MAX_IMAGE_READ_BYTES) {
      throw new PathAccessError('图片超过 15 MiB 限制', 413, 'IMAGE_TOO_LARGE');
    }
    const buffer = await fs.readFile(realImg);
    return { buffer, mimeType, isSvg: ext === '.svg' };
  } catch (err) {
    if (err instanceof PathAccessError && err.code === 'NOT_AUTHORIZED') {
      const parentDir = path.dirname(realDoc);
      const semanticMap = await convertPathsSafely(trimApi, [parentDir], language);
      throw new PathAccessError(
        '当前文档仅获得单文件授权，需授权文档所在目录才能加载本地图片',
        403,
        'IMAGE_DIR_NOT_AUTHORIZED',
        {
          parentDir,
          semanticParentDir: semanticMap.get(parentDir) ?? path.basename(parentDir),
        },
      );
    }
    throw err;
  }
}

export interface ImageUploadOptions {
  docPath: string;
  mimeType: string;
  base64Data: string;
  originalName?: string;
  mode?: 'doc-assets' | 'shared-assets';
}

export async function saveUploadedImage(
  guard: PathAccessGuard,
  uid: number,
  options: ImageUploadOptions,
): Promise<{ relativeMarkdownPath: string; absolutePath: string; byteLength: number }> {
  const ext = EXT_BY_MIME[options.mimeType.toLowerCase()];
  if (!ext) {
    throw new PathAccessError('仅支持上传 PNG/JPEG/WebP/GIF/AVIF 图片', 415, 'UNSUPPORTED_IMAGE_TYPE');
  }

  const { realPath: realDoc, withinFolderRoot } = await guard.authorizeExistingPath(
    uid,
    options.docPath,
    'write',
    true,
  );

  if (!withinFolderRoot) {
    throw new PathAccessError(
      '单文件打开模式无法在同级目录新建图片文件夹，请先授权文档所在目录',
      403,
      'IMAGE_DIR_NOT_AUTHORIZED',
      { parentDir: path.dirname(realDoc) },
    );
  }

  const rawBase64 = options.base64Data.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new PathAccessError('图片大小不合法（最大 10 MiB）', 413, 'IMAGE_TOO_LARGE');
  }

  const parentDir = path.dirname(realDoc);
  const docStem = path.basename(realDoc, path.extname(realDoc));
  const folderName =
    options.mode === 'shared-assets'
      ? 'assets'
      : validateSafeEntryName(`${docStem}.assets`);

  const { targetPath: assetsDir } = await guard.authorizeNewChildPath(uid, parentDir, folderName);
  await fs.mkdir(assetsDir, { recursive: true });

  const cleanStem = (options.originalName ? path.basename(options.originalName, path.extname(options.originalName)) : 'image')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'image';

  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const fileName = validateSafeEntryName(`${cleanStem}-${stamp}-${randomBytes(3).toString('hex')}${ext}`);
  const { targetPath: targetFile } = await guard.authorizeNewChildPath(uid, assetsDir, fileName);

  await fs.writeFile(targetFile, buffer, { flag: 'wx' });

  const relPath = `./${encodeURI(folderName)}/${encodeURI(fileName)}`;
  return {
    relativeMarkdownPath: relPath,
    absolutePath: targetFile,
    byteLength: buffer.byteLength,
  };
}
