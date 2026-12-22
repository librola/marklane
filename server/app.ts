import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AuthError, extractGatewayUser } from './auth.js';
import {
  EncodingLossError,
  decodeDocumentBuffer,
  isSupportedEncoding,
} from './encoding.js';
import {
  FileConflictError,
  FileTooLargeError,
  atomicSaveDocumentFile,
  readDocumentFile,
} from './atomicFile.js';
import { HistoryStore } from './historyStore.js';
import { readDocumentImage, saveUploadedImage } from './imageService.js';
import {
  PathAccessError,
  PathAccessGuard,
  validateSafeEntryName,
} from './pathSecurity.js';
import { TrimApiError } from './trimApi.js';
import type { LineEnding, ServerConfig, SupportedEncoding } from './types.js';
import {
  convertPathsSafely,
  listDirectoryEntries,
  searchWorkspaceFiles,
} from './workspaceService.js';

const MAX_JSON_BODY_BYTES = 18 * 1024 * 1024; // Allow up to 16 MiB markdown + JSON overhead

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        reject(new PathAccessError('请求体过大', 413, 'PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new PathAccessError('请求体必须是 JSON 对象', 400, 'INVALID_JSON'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new PathAccessError('JSON 解析失败', 400, 'INVALID_JSON'));
      }
    });

    req.on('error', reject);
  });
}

function getHeaderLanguage(req: IncomingMessage): string {
  const accept = req.headers['x-fnos-language'] ?? req.headers['accept-language'];
  const raw = Array.isArray(accept) ? accept[0] : accept;
  if (!raw) return 'zh-CN';
  const primary = raw.split(',')[0]?.trim();
  return primary && primary.length <= 32 ? primary : 'zh-CN';
}

export function createAppServer(config: ServerConfig): http.Server {
  const prefix = config.gatewayPrefix.replace(/\/+$/, '');
  const guard = new PathAccessGuard({
    trimApi: config.trimApi,
    devStorageRoot: config.devStorageRoot,
  });
  const historyStore = new HistoryStore(config.dataDir);
  const resolvedWwwDir = path.resolve(config.wwwDir);

  async function serveStatic(relPath: string, res: ServerResponse): Promise<void> {
    let cleanRel = relPath.replace(/^\/+/, '');
    if (!cleanRel || cleanRel === '/') {
      cleanRel = 'index.html';
    }
    if (cleanRel.includes('..') || cleanRel.includes('\0') || cleanRel.includes('\\')) {
      sendJson(res, 400, { code: 'INVALID_PATH', message: 'Invalid asset path' });
      return;
    }

    const candidate = path.resolve(resolvedWwwDir, cleanRel);
    if (candidate !== resolvedWwwDir && !candidate.startsWith(resolvedWwwDir + path.sep)) {
      sendJson(res, 403, { code: 'FORBIDDEN', message: 'Asset outside web root' });
      return;
    }

    let target = candidate;
    try {
      const st = await fs.stat(target);
      if (st.isDirectory()) {
        target = path.join(target, 'index.html');
      }
    } catch {
      // SPA fallback only for non-asset navigation paths.
      if (!path.extname(cleanRel)) {
        target = path.join(resolvedWwwDir, 'index.html');
      } else {
        sendJson(res, 404, { code: 'NOT_FOUND', message: 'Static asset not found' });
        return;
      }
    }

    try {
      const data = await fs.readFile(target);
      const ext = path.extname(target).toLowerCase();
      const mime = STATIC_MIME[ext] ?? 'application/octet-stream';
      const isHashedAsset = cleanRel.startsWith('assets/');
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.byteLength,
        'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    } catch {
      sendJson(res, 404, { code: 'NOT_FOUND', message: 'Static asset not found' });
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    // Strip unified gateway prefix; reject unrelated prefixes in production.
    let subPath: string;
    if (pathname === prefix || pathname === `${prefix}/`) {
      subPath = '/';
    } else if (pathname.startsWith(`${prefix}/`)) {
      subPath = pathname.slice(prefix.length);
    } else if (config.devMode) {
      subPath = pathname;
    } else {
      sendJson(res, 404, { code: 'NOT_FOUND', message: 'Route outside gateway prefix' });
      return;
    }

    // Lightweight health endpoint for cmd/main Unix Socket probe (no user context required).
    if (subPath === '/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, appName: config.appName, mode: config.devMode ? 'dev' : 'fnos' });
      return;
    }

    // Non-API requests serve the built frontend or callback.html.
    if (!subPath.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' });
        return;
      }
      await serveStatic(subPath, res);
      return;
    }

    // All API routes require trusted fnOS Unified Gateway user identity.
    const user = extractGatewayUser(req, config.devMode);
    const language = getHeaderLanguage(req);

    // 1. User & platform info
    if (subPath === '/api/me' && method === 'GET') {
      let platform: { systemLanguage?: string; systemVersion?: string } = {};
      try {
        platform = await config.trimApi.getPlatformConfig();
      } catch {
        // Platform config is optional when token/scope is unavailable in test setups.
      }
      sendJson(res, 200, {
        user: {
          username: user.username,
          isAdmin: user.isAdmin,
        },
        devMode: config.devMode,
        appName: config.appName,
        gatewayPrefix: prefix,
        platform,
      });
      return;
    }

    // 2. Authorized roots (personal + admin shared)
    if (subPath === '/api/roots' && method === 'GET') {
      const { userRoots, sharedRoots } = await guard.getAuthorizedRoots(user.uid);
      const allPaths = Array.from(new Set([...userRoots, ...sharedRoots]));
      const [acls, semanticMap] = await Promise.all([
        allPaths.length > 0 ? config.trimApi.checkUserACL(user.uid, allPaths).catch(() => []) : Promise.resolve([]),
        convertPathsSafely(config.trimApi, allPaths, language),
      ]);
      const aclMap = new Map(acls.map((a) => [a.path, a]));

      const mapRoot = (p: string, scope: 'user' | 'shared') => {
        const acl = aclMap.get(p);
        if (!acl?.readable) return null;
        return {
          path: p,
          semanticPath: semanticMap.get(p) ?? path.basename(p),
          name: path.basename(p),
          scope,
          writable: Boolean(acl.writable),
          deletable: Boolean(acl.deletable),
        };
      };

      sendJson(res, 200, {
        userRoots: userRoots.map((p) => mapRoot(p, 'user')).filter(Boolean),
        sharedRoots: sharedRoots.map((p) => mapRoot(p, 'shared')).filter(Boolean),
      });
      return;
    }

    if (subPath === '/api/roots/user' && method === 'DELETE') {
      const body = await readJsonBody(req);
      const targetPath = typeof body.path === 'string' ? body.path : '';
      if (!targetPath) {
        sendJson(res, 400, { code: 'INVALID_PARAMS', message: '缺少目录路径' });
        return;
      }
      await config.trimApi.delUserAccessibleFolder(user.uid, targetPath);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (subPath === '/api/roots/shared' && method === 'DELETE') {
      if (!user.isAdmin) {
        sendJson(res, 403, { code: 'ADMIN_REQUIRED', message: '仅管理员可移除共享授权目录' });
        return;
      }
      const body = await readJsonBody(req);
      const targetPath = typeof body.path === 'string' ? body.path : '';
      if (!targetPath) {
        sendJson(res, 400, { code: 'INVALID_PARAMS', message: '缺少目录路径' });
        return;
      }
      await config.trimApi.delSharedAccessibleFolder(targetPath);
      sendJson(res, 200, { ok: true });
      return;
    }

    // 3. Directory tree listing
    if (subPath === '/api/tree' && method === 'GET') {
      const dir = parsedUrl.searchParams.get('dir') ?? '';
      const result = await listDirectoryEntries(guard, config.trimApi, user.uid, dir, language);
      sendJson(res, 200, result);
      return;
    }

    // 4. Open document file (supports single-file entry from fnOS File Manager)
    if (subPath === '/api/file' && method === 'GET') {
      const rawPath = parsedUrl.searchParams.get('path') ?? '';
      const rawEncoding = parsedUrl.searchParams.get('encoding') ?? '';
      const isEntry = parsedUrl.searchParams.get('entry') === '1';

      let explicitEncoding: SupportedEncoding | undefined;
      if (rawEncoding) {
        if (!isSupportedEncoding(rawEncoding)) {
          sendJson(res, 400, { code: 'UNSUPPORTED_ENCODING', message: `不支持的编码: ${rawEncoding}` });
          return;
        }
        explicitEncoding = rawEncoding;
      }

      const { realPath, acl, withinFolderRoot } = await guard.authorizeExistingPath(
        user.uid,
        rawPath,
        'read',
        isEntry,
      );

      const fileData = await readDocumentFile(realPath, explicitEncoding);
      const semanticMap = await convertPathsSafely(config.trimApi, [realPath], language);

      // Ensure an initial baseline snapshot exists in Time Machine on first open.
      const existingHistory = await historyStore.listSnapshots(user.uid, realPath);
      if (existingHistory.length === 0) {
        await historyStore.recordSnapshot(user.uid, realPath, fileData.content, 'initial').catch(() => undefined);
      }

      sendJson(res, 200, {
        path: realPath,
        semanticPath: semanticMap.get(realPath) ?? path.basename(realPath),
        name: path.basename(realPath),
        content: fileData.content,
        encoding: fileData.encoding,
        lineEnding: fileData.lineEnding,
        byteLength: fileData.byteLength,
        mtimeMs: fileData.mtimeMs,
        sha256: fileData.sha256,
        hasLossyBytes: fileData.hasLossyBytes,
        largeFileMode: fileData.largeFileMode,
        withinFolderRoot,
        permissions: {
          readable: acl.readable,
          writable: acl.writable,
          deletable: acl.deletable,
        },
      });
      return;
    }

    // 5. Save document file atomically with conflict detection + Time Machine snapshot
    if (subPath === '/api/file' && method === 'PUT') {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === 'string' ? body.path : '';
      const content = typeof body.content === 'string' ? body.content : null;
      const rawEncoding = typeof body.encoding === 'string' ? body.encoding : 'utf-8';
      const lineEnding: LineEnding = body.lineEnding === 'CRLF' ? 'CRLF' : 'LF';
      const expectedSha256 = typeof body.expectedSha256 === 'string' ? body.expectedSha256 : undefined;
      const forceOverwrite = body.forceOverwrite === true;

      if (content === null) {
        sendJson(res, 400, { code: 'INVALID_PARAMS', message: '缺少正文内容' });
        return;
      }
      if (!isSupportedEncoding(rawEncoding)) {
        sendJson(res, 400, { code: 'UNSUPPORTED_ENCODING', message: `不支持的编码: ${rawEncoding}` });
        return;
      }

      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'write', false);
      const saveResult = await atomicSaveDocumentFile({
        realPath,
        content,
        encoding: rawEncoding,
        lineEnding,
        expectedSha256,
        forceOverwrite,
      });

      // Record previous version if changed and record current saved version into Time Machine.
      if (saveResult.previousBuffer) {
        const prevDecoded = decodeDocumentBuffer(saveResult.previousBuffer, rawEncoding);
        if (prevDecoded.content !== content) {
          await historyStore.recordSnapshot(user.uid, realPath, prevDecoded.content, 'auto').catch(() => undefined);
        }
      }
      await historyStore.recordSnapshot(user.uid, realPath, content, 'auto').catch(() => undefined);

      sendJson(res, 200, {
        ok: true,
        path: realPath,
        sha256: saveResult.sha256,
        byteLength: saveResult.byteLength,
        mtimeMs: saveResult.mtimeMs,
      });
      return;
    }

    // 6. Create new markdown file or subfolder
    if (subPath === '/api/file/create' && method === 'POST') {
      const body = await readJsonBody(req);
      const parentDir = typeof body.parentDir === 'string' ? body.parentDir : '';
      const rawName = typeof body.name === 'string' ? body.name : '';
      const kind = body.kind === 'directory' ? 'directory' : 'file';
      const initialContent = typeof body.content === 'string' ? body.content : '';

      const safeName = validateSafeEntryName(rawName);
      const finalName =
        kind === 'file' && !path.extname(safeName) ? `${safeName}.md` : safeName;

      const { targetPath } = await guard.authorizeNewChildPath(user.uid, parentDir, finalName);

      try {
        await fs.lstat(targetPath);
        sendJson(res, 409, { code: 'ALREADY_EXISTS', message: '同名文件或目录已存在' });
        return;
      } catch {
        // Expected ENOENT
      }

      if (kind === 'directory') {
        await fs.mkdir(targetPath);
      } else {
        await fs.writeFile(targetPath, initialContent, { encoding: 'utf8', flag: 'wx' });
      }

      const semanticMap = await convertPathsSafely(config.trimApi, [targetPath], language);
      sendJson(res, 201, {
        ok: true,
        path: targetPath,
        name: finalName,
        kind,
        semanticPath: semanticMap.get(targetPath) ?? finalName,
      });
      return;
    }

    // 7. Rename file or directory within the same authorized folder
    if (subPath === '/api/file/rename' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === 'string' ? body.path : '';
      const newName = validateSafeEntryName(typeof body.newName === 'string' ? body.newName : '');

      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'write', false);
      const parentDir = path.dirname(realPath);
      const { targetPath } = await guard.authorizeNewChildPath(user.uid, parentDir, newName);

      if (targetPath === realPath) {
        sendJson(res, 200, { ok: true, path: realPath, name: newName });
        return;
      }
      try {
        await fs.lstat(targetPath);
        sendJson(res, 409, { code: 'ALREADY_EXISTS', message: '目标名称已存在' });
        return;
      } catch {
        // Expected ENOENT
      }

      await fs.rename(realPath, targetPath);
      const semanticMap = await convertPathsSafely(config.trimApi, [targetPath], language);
      sendJson(res, 200, {
        ok: true,
        path: targetPath,
        name: newName,
        semanticPath: semanticMap.get(targetPath) ?? newName,
      });
      return;
    }

    // 8. Delete file or empty directory (strictly requires deletable ACL)
    if (subPath === '/api/file' && method === 'DELETE') {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === 'string' ? body.path : '';
      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'delete', false);

      const stat = await fs.lstat(realPath);
      if (stat.isSymbolicLink()) {
        sendJson(res, 403, { code: 'SYMLINK_BLOCKED', message: '不支持删除符号链接' });
        return;
      }
      if (stat.isDirectory()) {
        const items = await fs.readdir(realPath);
        if (items.length > 0) {
          sendJson(res, 409, { code: 'DIR_NOT_EMPTY', message: '为防止误删，仅允许删除空文件夹' });
          return;
        }
        await fs.rmdir(realPath);
      } else {
        await fs.unlink(realPath);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // 9. Workspace full-text search
    if (subPath === '/api/search' && method === 'GET') {
      const root = parsedUrl.searchParams.get('root') ?? '';
      const q = parsedUrl.searchParams.get('q') ?? '';
      const regex = parsedUrl.searchParams.get('regex') === '1';
      const caseSensitive = parsedUrl.searchParams.get('caseSensitive') === '1';

      const result = await searchWorkspaceFiles(guard, config.trimApi, user.uid, root, q, {
        regex,
        caseSensitive,
        language,
      });
      sendJson(res, 200, result);
      return;
    }

    // 10. Local Time Machine history endpoints
    if (subPath === '/api/history' && method === 'GET') {
      const rawPath = parsedUrl.searchParams.get('path') ?? '';
      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'read', false);
      const snapshots = await historyStore.listSnapshots(user.uid, realPath);
      sendJson(res, 200, { path: realPath, snapshots });
      return;
    }

    if (subPath === '/api/history/content' && method === 'GET') {
      const rawPath = parsedUrl.searchParams.get('path') ?? '';
      const id = parsedUrl.searchParams.get('id') ?? '';
      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'read', false);
      const snapshot = await historyStore.getSnapshotContent(user.uid, realPath, id);
      if (!snapshot) {
        sendJson(res, 404, { code: 'NOT_FOUND', message: '未找到对应的历史快照' });
        return;
      }
      sendJson(res, 200, snapshot);
      return;
    }

    if (subPath === '/api/history/snapshot' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === 'string' ? body.path : '';
      const content = typeof body.content === 'string' ? body.content : '';
      const reason = body.reason === 'pre-restore' ? 'pre-restore' : 'manual';
      const { realPath } = await guard.authorizeExistingPath(user.uid, rawPath, 'read', false);
      const meta = await historyStore.recordSnapshot(user.uid, realPath, content, reason);
      sendJson(res, 201, { ok: true, snapshot: meta });
      return;
    }

    // 11. Authorized local image proxy
    if (subPath === '/api/image' && method === 'GET') {
      const docPath = parsedUrl.searchParams.get('docPath') ?? '';
      const src = parsedUrl.searchParams.get('src') ?? '';
      const img = await readDocumentImage(guard, config.trimApi, user.uid, docPath, src, language);
      const headers: Record<string, string | number> = {
        'Content-Type': img.mimeType,
        'Content-Length': img.buffer.byteLength,
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
      };
      if (img.isSvg) {
        // Strict sandbox CSP prevents script execution in untrusted SVGs.
        headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
      }
      res.writeHead(200, headers);
      res.end(img.buffer);
      return;
    }

    // 12. Controlled image upload (clipboard paste / drag-and-drop)
    if (subPath === '/api/image/upload' && method === 'POST') {
      const body = await readJsonBody(req);
      const docPath = typeof body.docPath === 'string' ? body.docPath : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
      const base64Data = typeof body.base64Data === 'string' ? body.base64Data : '';
      const originalName = typeof body.originalName === 'string' ? body.originalName : undefined;
      const mode = body.mode === 'shared-assets' ? 'shared-assets' : 'doc-assets';

      const saved = await saveUploadedImage(guard, user.uid, {
        docPath,
        mimeType,
        base64Data,
        originalName,
        mode,
      });
      sendJson(res, 201, { ok: true, ...saved });
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', message: 'API route not found' });
  }

  return http.createServer((req, res) => {
    handleRequest(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof AuthError) {
        sendJson(res, err.statusCode, { code: 'UNAUTHORIZED', message: err.message });
        return;
      }
      if (err instanceof PathAccessError) {
        sendJson(res, err.statusCode, {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        });
        return;
      }
      if (err instanceof FileConflictError) {
        sendJson(res, err.statusCode, {
          code: err.code,
          message: err.message,
          diskSha256: err.diskSha256,
          diskContent: err.diskContent,
          diskMtimeMs: err.diskMtimeMs,
        });
        return;
      }
      if (err instanceof FileTooLargeError) {
        sendJson(res, err.statusCode, { code: err.code, message: err.message });
        return;
      }
      if (err instanceof EncodingLossError) {
        sendJson(res, 422, { code: 'ENCODING_LOSS', message: err.message, encoding: err.encoding });
        return;
      }
      if (err instanceof TrimApiError) {
        const status = err.httpStatus && err.httpStatus >= 400 ? err.httpStatus : 502;
        console.error(`[trim-api] status=${status} code=${err.code ?? 'none'} reqId=${err.reqId ?? 'none'}`);
        sendJson(res, status, {
          code: 'TRIM_API_ERROR',
          apiCode: err.code,
          reqId: err.reqId,
          message: err.message,
        });
        return;
      }

      console.error('[server] unhandled error:', err instanceof Error ? err.message : 'unknown');
      sendJson(res, 500, { code: 'INTERNAL_ERROR', message: '服务器内部错误' });
    });
  });
}
