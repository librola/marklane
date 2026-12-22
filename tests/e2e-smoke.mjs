import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = path.join(rootDir, 'backend');

function unixGet(socketPath, reqPath, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: reqPath, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms: ${reqPath}`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitForSocket(socketPath, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await unixGet(socketPath, '/app/fnos-md-editor/health');
      if (res.status === 200) return res;
    } catch {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw new Error('Timed out waiting for Go server Unix Socket');
}

// Use short /tmp directory so Unix socket path stays well below macOS 104-byte sun_path limit
const tmpDir = await fs.mkdtemp('/tmp/fnos-go-smoke-');
const binPath = path.join(tmpDir, 'fnos-md-editor');
const socketPath = path.join(tmpDir, 'app.sock');

const buildRes = spawnSync('go', ['build', '-o', binPath, '.'], {
  cwd: backendDir,
  stdio: 'inherit',
});
if (buildRes.status !== 0) {
  await fs.rm(tmpDir, { recursive: true, force: true });
  process.exit(buildRes.status ?? 1);
}

const child = spawn(binPath, ['--dev', '--socket', socketPath], {
  cwd: tmpDir,
  env: {
    ...process.env,
    TRIM_APPDEST: path.join(rootDir, 'fpk', 'app'),
    TRIM_PKGVAR: path.join(tmpDir, 'var'),
    TRIM_PKGETC: path.join(tmpDir, 'etc'),
    TRIM_PKGTMP: path.join(tmpDir, 'tmp'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const childExitPromise = new Promise((resolve) => {
  child.once('exit', resolve);
  child.once('error', resolve);
});

try {
  const health = await waitForSocket(socketPath);
  if (!JSON.parse(health.body).ok) throw new Error('Health payload not ok');

  const indexRes = await unixGet(socketPath, '/app/fnos-md-editor');
  if (indexRes.status !== 200 || !indexRes.body.includes('<!doctype html>')) {
    throw new Error(`Unexpected no-slash index.html response: ${indexRes.status}`);
  }
  const assetRefs = [...indexRes.body.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  if (assetRefs.length === 0) {
    throw new Error('index.html has no asset references');
  }
  for (const ref of assetRefs) {
    if (!ref.startsWith('/app/fnos-md-editor/assets/') && ref !== '/app/fnos-md-editor/icon.svg') {
      throw new Error(`Asset ref must use absolute gateway prefix to avoid no-slash 404: ${ref}`);
    }
    const assetRes = await unixGet(socketPath, ref);
    if (assetRes.status !== 200) {
      throw new Error(`Asset ${ref} returned HTTP ${assetRes.status}`);
    }
  }

  const openRes = await unixGet(socketPath, '/app/fnos-md-editor/open?path=/vol1/1000/test.md');
  if (openRes.status !== 200 || !openRes.body.includes('<!doctype html>')) {
    throw new Error(`Unexpected /open route response: ${openRes.status}`);
  }

  const cbRes = await unixGet(socketPath, '/app/fnos-md-editor/callback.html');
  if (cbRes.status !== 200 || !cbRes.body.includes('授权回调')) {
    throw new Error(`Unexpected callback.html response: ${cbRes.status}`);
  }

  const meRes = await unixGet(socketPath, '/app/fnos-md-editor/api/me');
  if (meRes.status !== 200 || !JSON.parse(meRes.body).devMode) {
    throw new Error(`Unexpected /api/me response: ${meRes.status}`);
  }

  const rootsRes = await unixGet(socketPath, '/app/fnos-md-editor/api/roots');
  const rootsJson = JSON.parse(rootsRes.body);
  if (rootsRes.status !== 200 || rootsJson.userRoots.length === 0) {
    throw new Error(`Unexpected /api/roots response: ${rootsRes.body}`);
  }

  console.log('Go binary E2E Unix Socket smoke test passed: health, index.html, callback.html, /api/me, /api/roots');
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
  }
  await Promise.race([
    childExitPromise,
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);
  let socketStillExists = true;
  try {
    await fs.access(socketPath);
  } catch {
    socketStillExists = false;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
  if (socketStillExists) {
    throw new Error('Go server did not clean up Unix Socket on SIGTERM');
  }
}
