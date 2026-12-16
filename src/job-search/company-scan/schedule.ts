// Decides when a company scan is due. The scan itself (--scheduled) and the app's timer both
// ask this same question, so a scan never runs twice for the same day, and it catches up
// if the server was down on a scan day.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dataFile } from './paths';

const TZ = process.env.COMPANY_SCAN_TZ ?? 'Europe/Paris';
// 0 is Sunday, 6 is Saturday. Default is Monday, Wednesday and Friday.
export const SCAN_DAYS = (process.env.COMPANY_SCAN_DAYS ?? '1,3,5').split(',').map((d) => Number(d.trim())).filter((d) => d >= 0 && d <= 6);
export const SCAN_HOUR = Number(process.env.COMPANY_SCAN_HOUR ?? 8);
// If the last finished scan is older than this, run one even on a non-scan day.
const CATCH_UP_AFTER_MS = Number(process.env.COMPANY_SCAN_CATCH_UP_HOURS ?? 96) * 3_600_000;

interface ScanState { lastFinishedAt: string | null }

export function readScanState(): ScanState {
  try {
    const file = dataFile('company_scan_state.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ScanState) : { lastFinishedAt: null };
  } catch {
    return { lastFinishedAt: null };
  }
}

export function markScanFinished(): void {
  writeFileSync(dataFile('company_scan_state.json'), JSON.stringify({ lastFinishedAt: new Date().toISOString() } satisfies ScanState));
}

function localParts(d: Date): { day: number; hour: number; date: string } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', hour: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
  return { day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')), hour: Number(get('hour')), date: `${get('year')}-${get('month')}-${get('day')}` };
}

export function isScanDue(now = new Date()): boolean {
  const last = readScanState().lastFinishedAt;
  if (!last) return true; // never scanned before
  const lastDate = new Date(last);
  if (now.getTime() - lastDate.getTime() > CATCH_UP_AFTER_MS) return true;
  const today = localParts(now);
  const isScanDay = SCAN_DAYS.includes(today.day) && today.hour >= SCAN_HOUR;
  return isScanDay && localParts(lastDate).date !== today.date; // only once per day
}
