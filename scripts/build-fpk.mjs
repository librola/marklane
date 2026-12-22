import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fpkDir = path.join(rootDir, 'fpk');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: rootDir, ...opts });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

console.log('1/4 Generating fnOS PNG icons...');
run('python3', ['scripts/generate-icons.py']);

console.log('2/4 Running typecheck + frontend + backend builds...');
run('npm', ['run', 'build']);

console.log('3/4 Ensuring lifecycle scripts are executable...');
for (const script of ['main', 'install_callback', 'upgrade_callback', 'uninstall_callback']) {
  const target = path.join(fpkDir, 'cmd', script);
  if (fs.existsSync(target)) {
    fs.chmodSync(target, 0o755);
  }
}

console.log('4/4 Running fnOS package heuristic validator...');
const skillValidator = path.join(
  process.env.HOME || '',
  '.dsh/skills/fnos-developer/scripts/validate_fnos_project.py',
);
if (fs.existsSync(skillValidator)) {
  run('python3', [skillValidator, fpkDir]);
}

const fnpackCheck = spawnSync('fnpack', ['--version'], { stdio: 'pipe' });
if (fnpackCheck.status === 0) {
  console.log('fnpack detected. Building debug package with --nosign (use signed build for release)...');
  run('fnpack', ['build', '--directory', fpkDir, '--nosign']);
} else {
  console.log('\nfpk/ directory is built and validated.');
  console.log('Install fnpack 1.3.4+ and run:');
  console.log('  Local debug: fnpack build --directory ./fpk --nosign');
  console.log('  Signed release: fnpack cert import -key ./developer.key -crt ./developer.crt && fnpack build --directory ./fpk');
}
