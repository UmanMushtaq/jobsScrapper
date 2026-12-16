// A small lock file so the company scan has the machine to itself.
// While it exists, the normal job run will not start, and one that is already going
// stops before it moves on to its next source.
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dataFile } from './paths';

const LOCK_FILE = (): string => dataFile('.company-scan.lock');
// If a scan crashed and left the lock behind, ignore it after 3 hours.
const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

interface LockInfo { pid: number; startedAt: number }

function processIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function isCompanyScanRunning(): boolean {
  try {
    const info = JSON.parse(readFileSync(LOCK_FILE(), 'utf8')) as LockInfo;
    if (Date.now() - info.startedAt > STALE_AFTER_MS || !processIsAlive(info.pid)) {
      unlinkSync(LOCK_FILE());
      return false;
    }
    return true;
  } catch {
    return false; // no lock file, so nothing is running
  }
}

export function acquireCompanyScanLock(): boolean {
  if (isCompanyScanRunning()) return false;
  writeFileSync(LOCK_FILE(), JSON.stringify({ pid: process.pid, startedAt: Date.now() } satisfies LockInfo));
  return true;
}

export function releaseCompanyScanLock(): void {
  try {
    const info = JSON.parse(readFileSync(LOCK_FILE(), 'utf8')) as LockInfo;
    if (info.pid === process.pid) unlinkSync(LOCK_FILE());
  } catch { /* lock is already gone, fine */ }
}
