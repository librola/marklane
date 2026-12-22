import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fpkTemplateDir = path.join(rootDir, 'fpk');
const backendDir = path.join(rootDir, 'backend');
const forceNoSign = process.argv.includes('--nosign');
const validateOnly = process.argv.includes('--validate-only');

const manifestRaw = fs.readFileSync(path.join(fpkTemplateDir, 'manifest'), 'utf8');
const appVersion = (/^version=(.+)$/m.exec(manifestRaw)?.[1] ?? '1.0.0').trim();

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: rootDir, ...opts });
  if (res.status !== 0) {
    const err = new Error(`Command failed (${res.status ?? 1}): ${cmd} ${args.join(' ')}`);
    err.exitCode = res.status ?? 1;
    throw err;
  }
}

function findFnpack() {
  const candidates = [
    'fnpack',
    path.join(process.env.HOME || '', '.local', 'bin', 'fnpack'),
    '/usr/local/bin/fnpack',
  ];
  for (const bin of candidates) {
    const check = spawnSync(bin, ['--help'], { stdio: 'pipe' });
    if (check.status === 0) return bin;
  }
  return null;
}

console.log('1/5 Generating fnOS PNG icons...');
run('python3', ['scripts/generate-icons.py']);

console.log('2/5 Running frontend typecheck & Vite build...');
run('npm', ['run', 'typecheck']);
run('npm', ['run', 'build:web']);

console.log('3/5 Running Go vet & Go tests...');
run('go', ['vet', './...'], { cwd: backendDir });
run('go', ['test', '-race', './...'], { cwd: backendDir });

const lifecycleScripts = [
  'main',
  'install_init',
  'install_callback',
  'upgrade_init',
  'upgrade_callback',
  'uninstall_init',
  'uninstall_callback',
  'config_init',
  'config_callback',
];
for (const script of lifecycleScripts) {
  const target = path.join(fpkTemplateDir, 'cmd', script);
  if (fs.existsSync(target)) {
    fs.chmodSync(target, 0o755);
  }
}

const fnpackBin = findFnpack();
if (!fnpackBin && !validateOnly) {
  console.error(
    'Error: fnpack 1.3.4+ not found in PATH (~/.local/bin/fnpack, /usr/local/bin/fnpack). ' +
      'Install from https://developer.fnnas.com/docs/cli/fnpack/ or pass --validate-only.',
  );
  process.exit(1);
}
let hasCert = false;
if (fnpackBin) {
  const certCheck = spawnSync(fnpackBin, ['cert', 'status'], { encoding: 'utf8' });
  hasCert =
    certCheck.status === 0 && !/not configured/i.test(certCheck.stdout + certCheck.stderr);
}
const isSigned = hasCert && !forceNoSign;
const suffix = isSigned ? '' : '-unsigned';
const TARGETS = [
  { platform: 'x86', goarch: 'amd64', outName: `fnos-md-editor-${appVersion}-x86${suffix}.fpk` },
  { platform: 'arm', goarch: 'arm64', outName: `fnos-md-editor-${appVersion}-arm${suffix}.fpk` },
];

function normalizePermissions(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      fs.chmodSync(full, 0o755);
      normalizePermissions(full);
    } else if (entry.isFile()) {
      fs.chmodSync(full, 0o644);
    }
  }
}

const stageBase = fs.mkdtempSync(path.join(os.tmpdir(), 'fnos-md-stage-'));
try {
  for (const target of TARGETS) {
    console.log(`\n4/5 Cross-compiling Go static binary for linux/${target.goarch} (platform=${target.platform})...`);
    const stageDir = path.join(stageBase, target.platform);
    fs.cpSync(fpkTemplateDir, stageDir, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        return (
          base !== '.local-dev-data' &&
          base !== '.DS_Store' &&
          !base.endsWith('.sock')
        );
      },
    });
    normalizePermissions(stageDir);
    for (const script of lifecycleScripts) {
      const targetScript = path.join(stageDir, 'cmd', script);
      if (fs.existsSync(targetScript)) {
        fs.chmodSync(targetScript, 0o755);
      }
    }

    // Remove any leftover files in stageDir/app/server and build the exact arch binary
    const serverDir = path.join(stageDir, 'app', 'server');
    fs.rmSync(serverDir, { recursive: true, force: true });
    fs.mkdirSync(serverDir, { recursive: true });

    const outBin = path.join(serverDir, 'fnos-md-editor');
    run('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', outBin, '.'], {
      cwd: backendDir,
      env: {
        ...process.env,
        CGO_ENABLED: '0',
        GOOS: 'linux',
        GOARCH: target.goarch,
      },
    });
    fs.chmodSync(outBin, 0o755);
    const binStat = fs.statSync(outBin);
    console.log(`Built ${target.platform} Go binary: ${(binStat.size / (1024 * 1024)).toFixed(2)} MB`);

    // Patch manifest platform field for this target architecture
    const manifestPath = path.join(stageDir, 'manifest');
    const manifestText = fs.readFileSync(manifestPath, 'utf8').replace(
      /^platform=.*/m,
      `platform=${target.platform}`,
    );
    fs.writeFileSync(manifestPath, manifestText, 'utf8');

    // Run fnOS heuristic validator against this exact staged arch directory
    run('python3', ['scripts/validate-fnos.py', stageDir]);

    if (!fnpackBin || validateOnly) {
      continue;
    }

    console.log(`5/5 Packing ${target.outName}...`);
    const workOutDir = path.join(stageBase, `out-${target.platform}`);
    fs.mkdirSync(workOutDir, { recursive: true });

    const packArgs = ['build', '--directory', stageDir];
    if (!isSigned) {
      packArgs.push('--nosign');
    }
    run(fnpackBin, packArgs, { cwd: workOutDir });

    const generatedFpk = path.join(workOutDir, 'fnos-md-editor.fpk');
    const finalDest = path.join(rootDir, target.outName);
    fs.copyFileSync(generatedFpk, finalDest);
    const fpkStat = fs.statSync(finalDest);
    console.log(
      `Ready: ${target.outName} (${(fpkStat.size / (1024 * 1024)).toFixed(2)} MB, ${isSigned ? 'SIGNED' : 'UNSIGNED debug'})`,
    );
  }

  // Prune only older versioned build outputs of the same signing tier
  if (fnpackBin && !validateOnly) {
    const expectedNames = new Set(TARGETS.map((t) => t.outName));
    const versionedPattern = isSigned
      ? /^fnos-md-editor-\d+\.\d+\.\d+-(x86|arm)(-unsigned)?\.fpk$/
      : /^fnos-md-editor-\d+\.\d+\.\d+-(x86|arm)-unsigned\.fpk$/;
    for (const file of fs.readdirSync(rootDir)) {
      if (versionedPattern.test(file) && !expectedNames.has(file)) {
        fs.rmSync(path.join(rootDir, file), { force: true });
        console.log(`Removed old package: ${file}`);
      }
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = typeof err?.exitCode === 'number' ? err.exitCode : 1;
} finally {
  fs.rmSync(stageBase, { recursive: true, force: true });
}

if (!process.exitCode && !validateOnly && !isSigned) {
  console.log('\n[NOTE] Built UNSIGNED debug .fpk files (local testing only; import developer cert before store submission).');
}
