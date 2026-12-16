// The page at /company-jobs. It just reads the JSON file the last scan wrote and shows it
// as a table, so there is nothing to compute when you open it.
import { existsSync, readFileSync } from 'node:fs';
import { ScannedJob } from './classify';
import { dataFile } from './paths';
import { readScanState } from './schedule';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ageDays = (iso: string | null): number | null => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null);

interface Saved { ranAt: string; jobs: ScannedJob[]; newUrls: string[]; unread: { company: string; note: string }[] }

export function readLatestScan(): Saved | null {
  const file = dataFile('company_jobs_latest.json');
  try { return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Saved) : null; } catch { return null; }
}

export function renderCompanyJobsPage(): string {
  const scan = readLatestScan();
  const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Company jobs</title>
<style>body{font:14px system-ui;margin:24px;color:#1a1a1a}table{border-collapse:collapse;width:100%;margin:8px 0 28px}th,td{border-bottom:1px solid #e5e5e5;padding:6px 8px;text-align:left;vertical-align:top}th{background:#fafafa}a{color:#0b5fff}.new{background:#e8f5e9;border-radius:4px;padding:0 5px;font-size:12px}.muted{color:#777}button{padding:6px 12px}</style>
<h1>Company jobs</h1>`;
  if (!scan) {
    return `${head}<p>No scan has finished yet. It runs on its own on Monday, Wednesday and Friday, or you can start one now.</p>
<form method="post" action="/run/companies"><button>Run scan now</button></form>`;
  }
  const isNew = new Set(scan.newUrls);
  const byYears = (a: ScannedJob, b: ScannedJob): number => (a.yearsMin ?? 99) - (b.yearsMin ?? 99) || a.company.localeCompare(b.company);
  const usable = scan.jobs.filter((j) => j.german !== 'required').sort(byYears);
  const german = scan.jobs.filter((j) => j.german === 'required');
  const recent = usable.filter((j) => (ageDays(j.postedAt) ?? 9999) <= 14).sort((a, b) => ((a.postedAt ?? '') < (b.postedAt ?? '') ? 1 : -1));
  const table = (jobs: ScannedJob[]): string => jobs.length === 0 ? '<p class="muted">None.</p>' :
    `<table><tr><th>Company</th><th>Role</th><th>Location</th><th>Stack</th><th>Experience</th><th>Posted</th><th>Language</th></tr>${jobs.map((j) => {
      const lang = j.german === 'plus' ? 'German a plus' : '';
      const posted = j.postedAt ? `${j.postedAt.slice(0, 10)} (${ageDays(j.postedAt)}d)` : 'not shown';
      return `<tr><td>${esc(j.company)}${j.boardGuessed ? ' ⚠' : ''}</td><td>${isNew.has(j.url) ? '<span class="new">new</span> ' : ''}<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></td><td>${esc(j.location || '–')}</td><td>${j.tags.join(', ')}</td><td>${j.yearsMin == null ? '–' : `${j.yearsMin}+ years`}${j.seniority ? ` · ${j.seniority}` : ''}</td><td>${posted}</td><td>${lang}</td></tr>`;
    }).join('')}</table>`;
  const last = readScanState().lastFinishedAt;
  return `${head}<p class="muted">Last scan: ${esc(scan.ranAt.slice(0, 16).replace('T', ' '))} UTC${last ? '' : ''}. Experience is the minimum years the posting states ("–" means none stated). ⚠ means the job board was found by company name, so check it is the right company.</p>
<form method="post" action="/run/companies"><button>Run scan now</button></form>
<h2>Posted in the last 14 days (${recent.length})</h2>${table(recent)}
<h2>All matching roles, lowest experience first (${usable.length})</h2>${table(usable)}
<h2>Needs German (${german.length})</h2>${german.length ? `<ul>${german.map((j) => `<li>${esc(j.company)}: <a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></li>`).join('')}</ul>` : '<p class="muted">None.</p>'}
<h2>Companies where no job list could be read (${scan.unread.length})</h2><p class="muted">They may have no developer openings, or the page could not be read.</p>
<ul>${scan.unread.map((u) => `<li>${esc(u.company)}: ${esc(u.note)}</li>`).join('')}</ul>`;
}
