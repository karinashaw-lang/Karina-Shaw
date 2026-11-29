// Runs the API (demo mode, embedded Postgres unless DATABASE_URL is set) and Vite together.
import { spawn } from 'node:child_process';

const env = { TALLY_DEMO: '1', ...process.env };
const procs = [
  spawn('npx', ['tsx', 'watch', 'server/index.ts'], { stdio: 'inherit', env }),
  spawn('npx', ['vite'], { stdio: 'inherit', env }),
];
const stop = () => { for (const p of procs) p.kill('SIGTERM'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { if (code) stop(); });
