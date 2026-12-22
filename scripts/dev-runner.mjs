import { spawn } from 'node:child_process';

const server = spawn('npm', ['run', 'dev:server'], { stdio: 'inherit', shell: false });
const web = spawn('npm', ['run', 'dev:web'], { stdio: 'inherit', shell: false });

const stopAll = () => {
  server.kill('SIGTERM');
  web.kill('SIGTERM');
  process.exit(0);
};

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
