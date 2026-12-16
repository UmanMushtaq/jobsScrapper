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
  // Chromium is heavy for a small Render instance, so the in-app scan reads pages with plain
  // web requests only. Set COMPANY_SCAN_BROWSER=true if the instance has memory to spare.
  const withBrowser = (process.env.COMPANY_SCAN_BROWSER ?? 'false').toLowerCase() === 'true';
  const args = withBrowser ? extraArgs : [...extraArgs, '--no-browser'];
  // On Render the code is compiled (dist), on a dev machine we run the TypeScript directly.
  const compiled = resolve('dist/job-search/company-scan/run.js');
  const [cmd, cmdArgs] = existsSync(compiled)
    ? [process.execPath, ['--max-old-space-size=160', compiled, ...args]]
    : ['npx', ['ts-node', '--transpile-only', 'src/job-search/company-scan/run.ts', ...args]];
  spawn(cmd, cmdArgs, { stdio: 'inherit', env: process.env }).on('error', (e) => log(`[company-scan] could not start: ${e.message}`));
  return true;
}

// isBusy tells us if the normal job run is working right now. We wait for it to finish,
// so the two never use the server's memory at the same time.
export function startCompanyScanTimer(log: (msg: string) => void, isBusy: () => boolean): NodeJS.Timeout | null {
  if ((process.env.COMPANY_SCAN_IN_APP ?? 'true').toLowerCase() === 'false') return null;
  const check = (): void => {
    if (!isScanDue() || isBusy()) return;
    if (startCompanyScanProcess(['--scheduled'], log)) log('[company-scan] scan is due, started it in its own process');
  };
  setTimeout(check, 10 * 60_000); // first look 10 minutes after startup, when the app has settled
  log('[company-scan] timer on, checks every 30 minutes (Mon, Wed, Fri at 08:00 Paris by default)');
  return setInterval(check, CHECK_EVERY_MS);
}
