import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverBundle = path.join(rootDir, 'fpk', 'app', 'server', 'index.mjs');

function unixGet(socketPath, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath, path: reqPath, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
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
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error('Timed out waiting for built server Unix Socket');
}

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnos-md-smoke-'));
const socketPath = path.join(tmpDir, 'app.sock');

const child = spawn(process.execPath, [serverBundle, '--dev', '--socket', socketPath], {
  cwd: rootDir,
  env: {
    ...process.env,
    TRIM_APPDEST: path.join(rootDir, 'fpk', 'app'),
    TRIM_PKGVAR: path.join(tmpDir, 'var'),
    TRIM_PKGETC: path.join(tmpDir, 'etc'),
    TRIM_PKGTMP: path.join(tmpDir, 'tmp'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  const health = await waitForSocket(socketPath);
  if (!JSON.parse(health.body).ok) throw new Error('Health payload not ok');

  const indexRes = await unixGet(socketPath, '/app/fnos-md-editor/');
  if (indexRes.status !== 200 || !indexRes.body.includes('<!doctype html>')) {
    throw new Error(`Unexpected index.html response: ${indexRes.status}`);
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

  console.log('E2E Unix Socket smoke test passed: health, index.html, callback.html, /api/me, /api/roots');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  // Verify graceful shutdown cleaned up socket file
  let socketStillExists = true;
  try {
    await fs.access(socketPath);
  } catch {
    socketStillExists = false;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
  if (socketStillExists) {
    throw new Error('Server did not clean up Unix Socket on SIGTERM');
  }
}
