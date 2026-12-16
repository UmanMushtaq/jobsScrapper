// Starts the company scan from inside the running app, so Render needs no extra cron job.
// The scan runs as its own process, which keeps the web app responsive and lets it take
// the lock that pauses the other sources. Switch it off with COMPANY_SCAN_IN_APP=false.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { isCompanyScanRunning } from './lock';
import { isScanDue } from './schedule';

const CHECK_EVERY_MS = 30 * 60 * 1000;

/** Starts one scan in a separate process. Returns false if one is already running. */
export function startCompanyScanProcess(extraArgs: string[], log: (msg: string) => void): boolean {
  if (isCompanyScanRunning()) return false;
  // On Render the code is compiled (dist), on a dev machine we run the TypeScript directly.
  const compiled = resolve('dist/job-search/company-scan/run.js');
  const [cmd, args] = existsSync(compiled)
    ? [process.execPath, [compiled, ...extraArgs]]
    : ['npx', ['ts-node', '--transpile-only', 'src/job-search/company-scan/run.ts', ...extraArgs]];
  spawn(cmd, args, { stdio: 'inherit', env: process.env }).on('error', (e) => log(`[company-scan] could not start: ${e.message}`));
  return true;
}

export function startCompanyScanTimer(log: (msg: string) => void): NodeJS.Timeout | null {
  if ((process.env.COMPANY_SCAN_IN_APP ?? 'true').toLowerCase() === 'false') return null;
  const check = (): void => {
    if (!isScanDue()) return;
    if (startCompanyScanProcess(['--scheduled'], log)) log('[company-scan] scan is due, started it in its own process');
  };
  setTimeout(check, 60_000); // first look a minute after the app starts
  log('[company-scan] timer on, checks every 30 minutes (Mon, Wed, Fri at 08:00 Paris by default)');
  return setInterval(check, CHECK_EVERY_MS);
}
