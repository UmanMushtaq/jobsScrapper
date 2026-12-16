// Live progress of a running scan. The scan writes this file as it goes, and the
// /company-jobs page reads it every couple of seconds, so you can watch the companies
// being checked one after another.
import { readFileSync, writeFileSync } from 'node:fs';
import { ScannedJob } from './classify';
import { isCompanyScanRunning } from './lock';
import { dataFile } from './paths';

export interface ProgressEntry {
  company: string;
  tier: number;
  status: 'roles' | 'none' | 'unreadable'; // roles = matching jobs found, none = read fine but no match
  roles: number;
  via: string;
  note: string;
  seconds: number;
  at: string;
}

export interface ProgressState {
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  done: number;
  current: string[]; // companies being read right now
  log: ProgressEntry[]; // newest first
  found: ScannedJob[]; // matching roles found so far in this scan
}

const FILE = (): string => dataFile('company_scan_progress.json');

export function readProgress(): ProgressState | null {
  try {
    const state = JSON.parse(readFileSync(FILE(), 'utf8')) as ProgressState;
    // If the scan process died without saying so, do not show it as running forever.
    if (state.running && !isCompanyScanRunning()) return { ...state, running: false, current: [] };
    return state;
  } catch {
    return null;
  }
}

export class ScanProgress {
  private state: ProgressState;
  private lastWrite = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(total: number) {
    this.state = { running: true, startedAt: new Date().toISOString(), finishedAt: null, total, done: 0, current: [], log: [], found: [] };
    this.flush();
  }

  begin(company: string): void {
    this.state.current.push(company);
    this.save();
  }

  finish(entry: Omit<ProgressEntry, 'at'>, newJobs: ScannedJob[]): void {
    this.state.current = this.state.current.filter((c) => c !== entry.company);
    this.state.done += 1;
    this.state.log.unshift({ ...entry, at: new Date().toISOString() });
    this.state.found.push(...newJobs);
    this.save();
  }

  end(): void {
    this.state.running = false;
    this.state.current = [];
    this.state.finishedAt = new Date().toISOString();
    this.flush();
  }

  // Write at most about twice a second so a fast scan does not hammer the disk.
  private save(): void {
    if (Date.now() - this.lastWrite > 500) return this.flush();
    this.timer ??= setTimeout(() => this.flush(), 500);
  }

  private flush(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.lastWrite = Date.now();
    try { writeFileSync(FILE(), JSON.stringify(this.state)); } catch { /* progress is nice to have, never stop the scan for it */ }
  }
}
