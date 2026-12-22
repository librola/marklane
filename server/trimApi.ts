import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AclPermission, SemanticPathItem, TrimOpenApiClient } from './types.js';

const DEFAULT_TRIM_SOCKET = '/var/run/trim_open_gateway_apiscope.socket';
const TRIM_API_ENDPOINT = '/api/v1/trimapp';
const MAX_RESPONSE_BYTES = 1024 * 1024;

// Strict whitelist of backend Open API methods used by this application.
const ALLOWED_REQUESTS = new Set([
  'trim.system.getPlatformConfig',
  'trim.file.getSharedAccessibleFolders',
  'trim.file.delSharedAccessibleFolder',
  'trim.file.getUserAccessibleFolders',
  'trim.file.delUserAccessibleFolder',
  'trim.file.checkUserACL',
  'trim.file.convertPath',
]);

export class TrimApiError extends Error {
  readonly httpStatus?: number;
  readonly code?: number;
  readonly reqId?: string;

  constructor(
    message: string,
    details: { httpStatus?: number; code?: number; reqId?: string } = {},
  ) {
    super(message);
    this.name = 'TrimApiError';
    this.httpStatus = details.httpStatus;
    this.code = details.code;
    this.reqId = details.reqId;
  }
}

export interface RawTrimCallOptions {
  appName: string;
  req: string;
  data?: Record<string, unknown>;
  timeoutMs?: number;
  socketPath?: string;
}

/**
 * Call a fnOS backend Open API through the local Unix Socket.
 * Reads TRIM_API_TOKEN directly from process.env on every call without caching or logging.
 */
export async function callTrimApi<T = unknown>({
  appName,
  req,
  data = {},
  timeoutMs = 8000,
  socketPath = DEFAULT_TRIM_SOCKET,
}: RawTrimCallOptions): Promise<T> {
  if (typeof appName !== 'string' || appName.length === 0) {
    throw new TypeError('appName must be a non-empty string');
  }
  if (!ALLOWED_REQUESTS.has(req)) {
    throw new TypeError(`Unsupported or non-whitelisted req: ${req}`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new TypeError('data must be a plain object');
  }

  const token = process.env.TRIM_API_TOKEN;
  if (!token) {
    throw new TrimApiError('Trim Open API token is unavailable', {
      httpStatus: 401,
      code: 200004,
    });
  }

  const reqId = randomUUID();
  const payload = JSON.stringify({ reqId, req, appName, data });

  return new Promise<T>((resolve, reject) => {
    const request = http.request(
      {
        socketPath,
        path: TRIM_API_ENDPOINT,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;

        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            request.destroy(new TrimApiError('Trim API response exceeded limit', { reqId }));
            return;
          }
          chunks.push(chunk);
        });

        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: { code?: number; msg?: string; reqId?: string; data?: T };
          try {
            body = text ? (JSON.parse(text) as typeof body) : {};
          } catch {
            reject(
              new TrimApiError('Trim API returned invalid JSON', {
                httpStatus: response.statusCode,
                reqId,
              }),
            );
            return;
          }

          const statusCode = response.statusCode ?? 500;
          if (statusCode < 200 || statusCode >= 300) {
            reject(
              new TrimApiError(body.msg || 'Trim API HTTP error', {
                httpStatus: statusCode,
                code: body.code,
                reqId: body.reqId || reqId,
              }),
            );
            return;
          }

          if (body.code !== 0) {
            reject(
              new TrimApiError(body.msg || 'Trim API business error', {
                httpStatus: statusCode,
                code: body.code,
                reqId: body.reqId || reqId,
              }),
            );
            return;
          }

          resolve(body.data as T);
        });
      },
    );

    request.setTimeout(timeoutMs, () => {
      request.destroy(new TrimApiError('Trim API request timed out', { reqId }));
    });
    request.on('error', (err) => {
      reject(
        new TrimApiError(err.message || 'Trim API socket error', {
          httpStatus: 502,
          reqId,
        }),
      );
    });
    request.end(payload);
  });
}

export function createUnixSocketTrimClient(
  appName: string,
  socketPath = DEFAULT_TRIM_SOCKET,
): TrimOpenApiClient {
  return {
    async getPlatformConfig() {
      const data = await callTrimApi<{ systemLanguage?: string; systemVersion?: string }>({
        appName,
        req: 'trim.system.getPlatformConfig',
        data: {},
        socketPath,
      });
      return data ?? {};
    },

    async getSharedAccessibleFolders() {
      const data = await callTrimApi<{ paths?: string[] }>({
        appName,
        req: 'trim.file.getSharedAccessibleFolders',
        data: {},
        socketPath,
      });
      return Array.isArray(data?.paths) ? data.paths.filter((p) => typeof p === 'string') : [];
    },

    async delSharedAccessibleFolder(targetPath: string) {
      await callTrimApi({
        appName,
        req: 'trim.file.delSharedAccessibleFolder',
        data: { path: targetPath },
        socketPath,
      });
    },

    async getUserAccessibleFolders(uid: number) {
      const data = await callTrimApi<{ paths?: string[] }>({
        appName,
        req: 'trim.file.getUserAccessibleFolders',
        data: { uid },
        socketPath,
      });
      return Array.isArray(data?.paths) ? data.paths.filter((p) => typeof p === 'string') : [];
    },

    async delUserAccessibleFolder(uid: number, targetPath: string) {
      await callTrimApi({
        appName,
        req: 'trim.file.delUserAccessibleFolder',
        data: { uid, path: targetPath },
        socketPath,
      });
    },

    async checkUserACL(uid: number, paths: string[]) {
      if (paths.length === 0) return [];
      const data = await callTrimApi<AclPermission[]>({
        appName,
        req: 'trim.file.checkUserACL',
        data: { uid, path: paths },
        socketPath,
      });
      if (!Array.isArray(data)) {
        return paths.map((p) => ({ path: p, readable: false, writable: false, deletable: false }));
      }
      const map = new Map(data.map((item) => [item.path, item]));
      return paths.map((p) => {
        const entry = map.get(p);
        return {
          path: p,
          readable: Boolean(entry?.readable),
          writable: Boolean(entry?.writable),
          deletable: Boolean(entry?.deletable),
        };
      });
    },

    async convertPath(paths: string[], language: string) {
      if (paths.length === 0) return [];
      const lang = language || 'zh-CN';
      const data = await callTrimApi<SemanticPathItem[]>({
        appName,
        req: 'trim.file.convertPath',
        data: { path: paths, language: lang },
        socketPath,
      });
      if (!Array.isArray(data)) {
        return paths.map((p) => ({ path: p, semanticPath: path.basename(p) }));
      }
      return data;
    },
  };
}

/**
 * Local sandbox Trim API mock used ONLY when the server is launched with explicit `--dev`.
 */
export function createDevMockTrimClient(storageRoot: string): TrimOpenApiClient {
  const userFolders = new Map<number, Set<string>>();
  const sharedFolders = new Set<string>();
  const personalRoot = path.join(storageRoot, 'notes');
  const sharedRoot = path.join(storageRoot, 'shared-readonly');
  userFolders.set(1000, new Set([personalRoot]));
  sharedFolders.add(sharedRoot);

  return {
    async getPlatformConfig() {
      return { systemLanguage: 'zh-CN', systemVersion: '1.2.1200-dev' };
    },
    async getSharedAccessibleFolders() {
      return Array.from(sharedFolders);
    },
    async delSharedAccessibleFolder(targetPath: string) {
      sharedFolders.delete(targetPath);
    },
    async getUserAccessibleFolders(uid: number) {
      return Array.from(userFolders.get(uid) ?? []);
    },
    async delUserAccessibleFolder(uid: number, targetPath: string) {
      userFolders.get(uid)?.delete(targetPath);
    },
    async checkUserACL(_uid: number, paths: string[]) {
      const results: AclPermission[] = [];
      for (const p of paths) {
        try {
          await fs.access(p);
          const isReadOnly = p === sharedRoot || p.startsWith(sharedRoot + path.sep);
          results.push({
            path: p,
            readable: true,
            writable: !isReadOnly,
            deletable: !isReadOnly,
          });
        } catch {
          results.push({ path: p, readable: false, writable: false, deletable: false });
        }
      }
      return results;
    },
    async convertPath(paths: string[], language: string) {
      const isZh = language.toLowerCase().startsWith('zh');
      return paths.map((p) => {
        if (p === personalRoot || p.startsWith(personalRoot + path.sep)) {
          const rel = path.relative(personalRoot, p);
          const prefix = isZh ? '我的文件/笔记库' : 'My Files/Notes';
          return { path: p, semanticPath: rel ? `${prefix}/${rel.replaceAll('\\', '/')}` : prefix };
        }
        if (p === sharedRoot || p.startsWith(sharedRoot + path.sep)) {
          const rel = path.relative(sharedRoot, p);
          const prefix = isZh ? '共享文档/只读参考' : 'Shared/ReadOnly';
          return { path: p, semanticPath: rel ? `${prefix}/${rel.replaceAll('\\', '/')}` : prefix };
        }
        return { path: p, semanticPath: path.basename(p) };
      });
    },
  };
}
