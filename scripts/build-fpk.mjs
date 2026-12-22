import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fpkDir = path.join(rootDir, 'fpk');
const forceNoSign = process.argv.includes('--nosign');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: rootDir, ...opts });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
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

console.log('2/5 Running typecheck + frontend + backend builds...');
run('npm', ['run', 'build']);

console.log('3/5 Ensuring lifecycle scripts are executable...');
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
  const target = path.join(fpkDir, 'cmd', script);
  if (fs.existsSync(target)) {
    fs.chmodSync(target, 0o755);
  }
}

console.log('4/5 Running fnOS package heuristic validator...');
run('python3', ['scripts/validate-fnos.py']);

console.log('5/5 Packing .fpk archive...');
const fnpackBin = findFnpack();
if (!fnpackBin) {
  console.log('\nfpk/ directory is built and validated, but fnpack was not found.');
  console.log('Install fnpack 1.3.4+ from https://developer.fnnas.com/docs/cli/fnpack/');
  process.exit(0);
}

const certCheck = spawnSync(fnpackBin, ['cert', 'status'], { encoding: 'utf8' });
const hasCert = certCheck.status === 0 && !/not configured/i.test(certCheck.stdout + certCheck.stderr);

if (hasCert && !forceNoSign) {
  console.log(`Detected local developer certificate via ${fnpackBin}. Building SIGNED release .fpk...`);
  run(fnpackBin, ['build', '--directory', fpkDir]);
} else {
  console.log(
    `\n[NOTE] Local developer certificate is not configured (or --nosign passed).` +
      `\nBuilding UNSIGNED debug .fpk via ${fnpackBin} (local testing only; DO NOT submit to store)...`,
  );
  run(fnpackBin, ['build', '--directory', fpkDir, '--nosign']);
}
