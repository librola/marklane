import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppServer } from '../server/app.js';
import { callTrimApi, createUnixSocketTrimClient } from '../server/trimApi.js';

interface HttpResp {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: () => Record<string, unknown>;
}

function sendHttp(
  port: number,
  reqPath: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<HttpResp> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method: opts.method ?? 'GET',
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(opts.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: buf,
            json: () => JSON.parse(buf.toString('utf8') || '{}'),
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Unified Gateway Server + Unix Socket Trim Open API integration', () => {
  let tmpRoot: string;
  let mockTrimSocket: string;
  let mockTrimServer: http.Server;
  let appServer: http.Server;
  let appPort: number;
  let userNotesDir: string;
  let sharedReadOnlyDir: string;
  let unauthDir: string;
  let savedEnvToken: string | undefined;

  beforeEach(async () => {
    savedEnvToken = process.env.TRIM_API_TOKEN;
    process.env.TRIM_API_TOKEN = 'test-ephemeral-token-secret';

    tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fnos-md-api-')));
    userNotesDir = path.join(tmpRoot, 'notes');
    sharedReadOnlyDir = path.join(tmpRoot, 'shared');
    unauthDir = path.join(tmpRoot, 'unauth');
    const wwwDir = path.join(tmpRoot, 'www');
    const dataDir = path.join(tmpRoot, 'var');
    const etcDir = path.join(tmpRoot, 'etc');
    const tmpDir = path.join(tmpRoot, 'tmp');

    await Promise.all([
      fs.mkdir(userNotesDir, { recursive: true }),
      fs.mkdir(sharedReadOnlyDir, { recursive: true }),
      fs.mkdir(unauthDir, { recursive: true }),
      fs.mkdir(wwwDir, { recursive: true }),
      fs.mkdir(dataDir, { recursive: true }),
      fs.mkdir(etcDir, { recursive: true }),
      fs.mkdir(tmpDir, { recursive: true }),
    ]);

    await fs.writeFile(path.join(wwwDir, 'index.html'), '<html><body>OK</body></html>', 'utf8');
    await fs.writeFile(path.join(userNotesDir, 'hello.md'), '# 你好飞牛\n\n搜索关键词 AlphaBeta\n', 'utf8');
    await fs.writeFile(path.join(userNotesDir, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
    await fs.writeFile(path.join(sharedReadOnlyDir, 'guide.md'), '# 只读指南\n', 'utf8');
    await fs.writeFile(path.join(unauthDir, 'single.md'), '# 单文件\n![p](./pic.png)\n', 'utf8');
    await fs.writeFile(path.join(unauthDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    // Start mock fnOS Open API Unix Socket server
    mockTrimSocket = path.join(tmpRoot, 'trim-open-api.sock');
    mockTrimServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.headers.authorization !== 'Bearer test-ephemeral-token-secret') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 200004, msg: 'Unauthorized' }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const ok = (data: unknown) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ reqId: body.reqId, code: 0, msg: '', data }));
        };

        switch (body.req) {
          case 'trim.system.getPlatformConfig':
            ok({ systemLanguage: 'zh-CN', systemVersion: '1.2.1200' });
            break;
          case 'trim.file.getUserAccessibleFolders':
            ok({ paths: body.data?.uid === 1000 ? [userNotesDir] : [] });
            break;
          case 'trim.file.getSharedAccessibleFolders':
            ok({ paths: [sharedReadOnlyDir] });
            break;
          case 'trim.file.delSharedAccessibleFolder':
            ok({});
            break;
          case 'trim.file.checkUserACL': {
            const rawPaths: string[] = Array.isArray(body.data?.path) ? body.data.path : [body.data?.path];
            ok(
              rawPaths.map((p) => {
                const isShared = p === sharedReadOnlyDir || p.startsWith(sharedReadOnlyDir + path.sep);
                const isAllowed =
                  p.startsWith(userNotesDir) ||
                  isShared ||
                  p === path.join(unauthDir, 'single.md');
                return {
                  path: p,
                  readable: isAllowed,
                  writable: p.startsWith(userNotesDir),
                  deletable: p.startsWith(userNotesDir),
                };
              }),
            );
            break;
          }
          case 'trim.file.convertPath': {
            const rawPaths: string[] = body.data?.path ?? [];
            ok(
              rawPaths.map((p) => ({
                path: p,
                semanticPath: `我的文件/${path.basename(p)}`,
              })),
            );
            break;
          }
          default:
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ reqId: body.reqId, code: 200005, msg: 'Not Found' }));
        }
      });
    });

    await new Promise<void>((resolve) => mockTrimServer.listen(mockTrimSocket, resolve));

    const trimApi = createUnixSocketTrimClient('fnos-md-editor', mockTrimSocket);
    appServer = createAppServer({
      appName: 'fnos-md-editor',
      gatewayPrefix: '/app/fnos-md-editor',
      wwwDir,
      dataDir,
      etcDir,
      tmpDir,
      devMode: false,
      devStorageRoot: tmpRoot,
      trimApi,
    });

    await new Promise<void>((resolve) => {
      appServer.listen(0, '127.0.0.1', () => {
        const addr = appServer.address();
        appPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterEach(async () => {
    if (savedEnvToken === undefined) delete process.env.TRIM_API_TOKEN;
    else process.env.TRIM_API_TOKEN = savedEnvToken;

    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockTrimServer.close(() => resolve()));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('rejects non-whitelisted Trim Open API req values', async () => {
    await expect(
      callTrimApi({
        appName: 'fnos-md-editor',
        req: 'trim.evil.exec',
        socketPath: mockTrimSocket,
      }),
    ).rejects.toThrow('non-whitelisted');
  });

  it('enforces trusted X-Trim-Userid header and blocks non-admin shared root deletion', async () => {
    // Health works without auth
    const health = await sendHttp(appPort, '/app/fnos-md-editor/health');
    expect(health.status).toBe(200);

    // Missing gateway header -> 401
    const unauth = await sendHttp(appPort, '/app/fnos-md-editor/api/me');
    expect(unauth.status).toBe(401);

    // Regular user cannot delete shared folder even if spoofing body fields
    const delShared = await sendHttp(appPort, '/app/fnos-md-editor/api/roots/shared', {
      method: 'DELETE',
      headers: { 'X-Trim-Userid': '1000', 'X-Trim-Isadmin': '0', 'X-Trim-Username': 'alice' },
      body: { path: sharedReadOnlyDir },
    });
    expect(delShared.status).toBe(403);
    expect(delShared.json().code).toBe('ADMIN_REQUIRED');
  });

  it('enforces read-only ACL on shared documents and full CRUD + Time Machine + search on writable docs', async () => {
    const userHeaders = { 'X-Trim-Userid': '1000', 'X-Trim-Isadmin': '0', 'X-Trim-Username': 'alice' };

    // Read-only shared doc can be opened, but PUT & DELETE are rejected
    const sharedDocPath = path.join(sharedReadOnlyDir, 'guide.md');
    const openRo = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/file?path=${encodeURIComponent(sharedDocPath)}`,
      { headers: userHeaders },
    );
    expect(openRo.status).toBe(200);
    expect((openRo.json().permissions as { writable: boolean }).writable).toBe(false);

    const writeRo = await sendHttp(appPort, '/app/fnos-md-editor/api/file', {
      method: 'PUT',
      headers: userHeaders,
      body: { path: sharedDocPath, content: 'hack', encoding: 'utf-8', lineEnding: 'LF' },
    });
    expect(writeRo.status).toBe(403);

    // Open writable doc, update atomically, inspect Time Machine, and search
    const helloPath = path.join(userNotesDir, 'hello.md');
    const opened = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/file?path=${encodeURIComponent(helloPath)}`,
      { headers: userHeaders },
    );
    expect(opened.status).toBe(200);
    const initialSha = String(opened.json().sha256);

    const saved = await sendHttp(appPort, '/app/fnos-md-editor/api/file', {
      method: 'PUT',
      headers: userHeaders,
      body: {
        path: helloPath,
        content: '# 你好飞牛\n\n已更新内容 AlphaBeta\n',
        encoding: 'utf-8',
        lineEnding: 'LF',
        expectedSha256: initialSha,
      },
    });
    expect(saved.status).toBe(200);

    const history = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/history?path=${encodeURIComponent(helloPath)}`,
      { headers: userHeaders },
    );
    expect(history.status).toBe(200);
    expect((history.json().snapshots as unknown[]).length).toBeGreaterThanOrEqual(2);

    const search = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/search?root=${encodeURIComponent(userNotesDir)}&q=AlphaBeta`,
      { headers: userHeaders },
    );
    expect(search.status).toBe(200);
    expect((search.json().hits as unknown[]).length).toBe(1);
  });

  it('sandboxes SVG images and guides directory auth for single-file relative images', async () => {
    const userHeaders = { 'X-Trim-Userid': '1000', 'X-Trim-Isadmin': '0', 'X-Trim-Username': 'alice' };

    const svgRes = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/image?docPath=${encodeURIComponent(path.join(userNotesDir, 'hello.md'))}&src=${encodeURIComponent('./diagram.svg')}`,
      { headers: userHeaders },
    );
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers['content-security-policy']).toContain('sandbox');

    // Open single file outside folder roots, then try to load its relative image
    const singleDoc = path.join(unauthDir, 'single.md');
    const openSingle = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/file?path=${encodeURIComponent(singleDoc)}&entry=1`,
      { headers: userHeaders },
    );
    expect(openSingle.status).toBe(200);

    const imgRes = await sendHttp(
      appPort,
      `/app/fnos-md-editor/api/image?docPath=${encodeURIComponent(singleDoc)}&src=${encodeURIComponent('./pic.png')}`,
      { headers: userHeaders },
    );
    expect(imgRes.status).toBe(403);
    expect(imgRes.json().code).toBe('IMAGE_DIR_NOT_AUTHORIZED');
  });
});
