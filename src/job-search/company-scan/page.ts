// The page at /company-jobs. It shows the results of the last scan as a table. While a scan
// is running it also shows a live panel: how far along it is, which companies are being read
// right now, and each company as it finishes. The panel asks /company-jobs/progress every
// two seconds, and the page reloads by itself when the scan ends.
import { existsSync, readFileSync } from 'node:fs';
import { ScannedJob } from './classify';
import { dataFile } from './paths';
import { readUrlSet, normalizeUrl } from '../storage';
import { readProgress } from './progress';

// Roles older than this are not worth showing. Undated roles are kept, since many
// career pages never show a date.
const MAX_AGE_DAYS = Number(process.env.COMPANY_SCAN_MAX_AGE_DAYS ?? 30);

// URLs you already marked as applied or dismissed in the main app, so they do not come back here.
async function decidedUrls(): Promise<Set<string>> {
  const norm = (u: string): string => { try { return normalizeUrl(u); } catch { return u; } };
  try {
    const [applied, dismissed] = await Promise.all([
      readUrlSet(process.env.JOB_SEARCH_APPLIED_FILE ?? 'job_search_applied.json', 'applied_urls', { ttlMs: 180 * 24 * 3600_000 }),
      readUrlSet(process.env.JOB_SEARCH_DISMISSED_FILE ?? 'job_search_dismissed.json', 'dismissed_urls', { ttlMs: 60 * 24 * 3600_000 }),
    ]);
    return new Set([...applied, ...dismissed].map(norm));
  } catch {
    return new Set();
  }
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ageDays = (iso: string | null): number | null => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null);

interface Saved { ranAt: string; jobs: ScannedJob[]; newUrls: string[]; unread: { company: string; note: string }[] }

export function readLatestScan(): Saved | null {
  const file = dataFile('company_jobs_latest.json');
  try { return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Saved) : null; } catch { return null; }
}

const STYLE = `<style>body{font:14px system-ui;margin:24px;color:#1a1a1a}table{border-collapse:collapse;width:100%;margin:8px 0 28px}th,td{border-bottom:1px solid #e5e5e5;padding:6px 8px;text-align:left;vertical-align:top}th{background:#fafafa}a{color:#0b5fff}.new{background:#e8f5e9;border-radius:4px;padding:0 5px;font-size:12px}.muted{color:#777}button{padding:6px 12px}
#live{border:1px solid #d6e4ff;background:#f5f9ff;border-radius:8px;padding:14px 16px;margin:12px 0 24px}
.bar{height:10px;background:#e3e8ef;border-radius:6px;overflow:hidden;margin:8px 0}.bar i{display:block;height:100%;background:#0b5fff;transition:width .4s}
.chip{display:inline-block;background:#fff;border:1px solid #c9d8f5;border-radius:12px;padding:2px 10px;margin:2px 4px 2px 0;font-size:12px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#0b5fff;margin-right:6px;animation:p 1s infinite}@keyframes p{50%{opacity:.25}}
#log div{padding:2px 0;border-bottom:1px solid #eef1f6}.act{white-space:nowrap}.b-apply{background:#e8f5e9;border:1px solid #9bd3a8}.b-dismiss{background:#fff;border:1px solid #ccc}tr.gone{opacity:.35}
.ok{color:#1b7f3b}.dim{color:#888}.warn{color:#b26a00}</style>`;

// Runs in the browser. Draws the live panel from /company-jobs/progress.
// Buttons in the tables. They post to the same routes the main dashboard uses, so Applied and
// Dismissed here are remembered everywhere and the role will not come back.
const ACTION_SCRIPT = `
<script>
document.addEventListener('click', function (ev) {
  var b = ev.target.closest && ev.target.closest('button[data-do]');
  if (!b) return;
  var row = b.closest('tr');
  var body = new URLSearchParams({ url: b.dataset.url, title: b.dataset.title, company: b.dataset.company, score: '0', source: 'company-scan' });
  b.disabled = true;
  fetch(b.dataset.do === 'applied' ? '/jobs/applied' : '/jobs/dismissed', { method: 'POST', body: body, redirect: 'manual' })
    .then(function () {
      // Same role can be in two tables on this page, so grey out every row with this link.
      document.querySelectorAll('button[data-url]').forEach(function (x) { if (x.dataset.url === b.dataset.url) { x.closest('tr').classList.add('gone'); x.closest('td').innerHTML = b.dataset.do === 'applied' ? 'Applied ✓' : 'Dismissed'; } });
    })
    .catch(function () { b.disabled = false; alert('Could not save, try again.'); });
});
</script>`;

const LIVE_PANEL = `
<div id="live" style="display:none"></div>
<script>
(function () {
  var live = document.getElementById('live'), wasRunning = false;
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function draw(p) {
    if (!p) { live.style.display = 'none'; return; }
    live.style.display = 'block';
    var pct = p.total ? Math.round(p.done * 100 / p.total) : 0;
    var title = p.running ? '<span class="dot"></span><b>Scanning now</b>' : '<b>Last scan finished</b> <span class="dim">' + esc((p.finishedAt || '').slice(0, 16).replace('T', ' ')) + ' UTC</span>';
    var withRoles = p.log.filter(function (e) { return e.status === 'roles'; }).length;
    var html = title + ' <span class="dim">' + p.done + ' of ' + p.total + ' companies, ' + p.found.length + ' matching roles at ' + withRoles + ' of them</span>';
    html += '<div class="bar"><i style="width:' + pct + '%"></i></div>';
    if (p.running && p.current.length) html += '<div>Reading now: ' + p.current.map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') + '</div>';
    html += '<details ' + (p.running ? 'open' : '') + ' style="margin-top:8px"><summary>Company by company</summary><div id="log" style="max-height:260px;overflow:auto;margin-top:6px">';
    p.log.slice(0, 120).forEach(function (e) {
      var mark = e.status === 'roles' ? '<span class="ok">✓ ' + e.roles + ' role' + (e.roles > 1 ? 's' : '') + '</span>' : e.status === 'none' ? '<span class="dim">– read, no Node/full-stack role open</span>' : '<span class="warn">! page did not load</span>';
      html += '<div>' + esc(e.company) + ' &nbsp; ' + mark + ' <span class="dim">' + esc(e.status === 'unreadable' ? e.note : e.via === 'none' ? '' : 'via ' + e.via) + ', ' + e.seconds + 's</span></div>';
    });
    live.innerHTML = html + '</div></details>';
    if (wasRunning && !p.running) setTimeout(function () { location.reload(); }, 1200);
    wasRunning = p.running;
  }
  function poll() {
    fetch('/company-jobs/progress').then(function (r) { return r.json(); }).then(function (p) { draw(p); setTimeout(poll, p && p.running ? 2000 : 20000); }).catch(function () { setTimeout(poll, 5000); });
  }
  poll();
})();
</script>`;

function renderTable(jobs: ScannedJob[], isNew: Set<string>): string {
  if (jobs.length === 0) return '<p class="muted">None.</p>';
  const rows = jobs.map((j) => {
    const posted = j.postedAt ? `${j.postedAt.slice(0, 10)} (${ageDays(j.postedAt)}d)` : 'not shown';
    const years = j.yearsMin == null ? '–' : `${j.yearsMin}+ years`;
    return `<tr><td>${esc(j.company)}${j.boardGuessed ? ' ⚠' : ''}</td><td>${isNew.has(j.url) ? '<span class="new">new</span> ' : ''}<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></td><td>${esc(j.location || '–')}</td><td>${j.tags.join(', ')}</td><td>${years}${j.seniority ? ` · ${j.seniority}` : ''}</td><td>${posted}</td><td>${j.german === 'plus' ? 'German a plus' : ''}</td><td class="act"><button class="b-apply" data-do="applied" data-url="${esc(j.url)}" data-title="${esc(j.title)}" data-company="${esc(j.company)}">Applied</button> <button class="b-dismiss" data-do="dismissed" data-url="${esc(j.url)}" data-title="${esc(j.title)}" data-company="${esc(j.company)}">Dismiss</button></td></tr>`;
  }).join('');
  return `<table><tr><th>Company</th><th>Role</th><th>Location</th><th>Stack</th><th>Experience</th><th>Posted</th><th>Language</th><th></th></tr>${rows}</table>`;
}

const RUN_BUTTON = '<form method="post" action="/run/companies"><button>Run scan now</button></form>';
const byYears = (a: ScannedJob, b: ScannedJob): number => (a.yearsMin ?? 99) - (b.yearsMin ?? 99) || a.company.localeCompare(b.company);

export async function renderCompanyJobsPage(): Promise<string> {
  const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Company jobs</title>${STYLE}<nav style="margin:0 0 14px;display:flex;gap:16px;flex-wrap:wrap"><a href="/">Dashboard</a><a href="/company-jobs"><b>Company Jobs</b></a><a href="/analytics">Sources &amp; Applications</a><a href="/system">System</a><a href="/history">Application History</a><a href="/jobs/answer-questions">Answer Questions</a><a href="/admin">Admin</a></nav><h1>Company jobs</h1>${LIVE_PANEL}`;
  const progress = readProgress();
  const scan = readLatestScan();
  const decided = await decidedUrls();
  const norm = (u: string): string => { try { return normalizeUrl(u); } catch { return u; } };
  const notDecided = (j: ScannedJob): boolean => !decided.has(norm(j.url));
  const notTooOld = (j: ScannedJob): boolean => { const a = ageDays(j.postedAt); return a == null || a <= MAX_AGE_DAYS; };

  if (!scan) {
    if (!progress?.running) return `${head}<p>No scan has finished yet. It runs on its own on Monday, Wednesday and Friday, or you can start one now.</p>${RUN_BUTTON}`;
    // The very first scan is still going: show what it has found so far.
    const sofar = progress.found.filter((j) => j.german !== 'required' && notDecided(j) && notTooOld(j)).sort(byYears);
    return `${head}<h2>Found so far (${sofar.length})</h2>${renderTable(sofar, new Set())}${ACTION_SCRIPT}`;
  }

  const isNew = new Set(scan.newUrls);
  const shown = scan.jobs.filter((j) => notDecided(j) && notTooOld(j));
  const hiddenOld = scan.jobs.filter((j) => notDecided(j) && !notTooOld(j)).length;
  const usable = shown.filter((j) => j.german !== 'required').sort(byYears);
  const german = shown.filter((j) => j.german === 'required');
  const recent = usable.filter((j) => (ageDays(j.postedAt) ?? 9999) <= 14).sort((a, b) => ((a.postedAt ?? '') < (b.postedAt ?? '') ? 1 : -1));
  const recentUrls = new Set(recent.map((r) => r.url));
  const rest = usable.filter((j) => !recentUrls.has(j.url));
  const failed = scan.unread.filter((u) => /did not load|timed out|no career link/.test(u.note));
  const empty = scan.unread.filter((u) => !failed.includes(u));
  const germanList = german.length ? `<ul>${german.map((j) => `<li>${esc(j.company)}: <a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a></li>`).join('')}</ul>` : '<p class="muted">None.</p>';
  return `${head}<p class="muted">Last full scan: ${esc(scan.ranAt.slice(0, 16).replace('T', ' '))} UTC. Experience is the minimum years the posting states ("–" means none stated). ⚠ means the job board was found by company name, so check it is the right company.</p>
${RUN_BUTTON}
<h2>Posted in the last 14 days (${recent.length})</h2>${renderTable(recent, isNew)}
<h2>Older or undated, up to ${MAX_AGE_DAYS} days, lowest experience first (${rest.length})</h2><p class="muted">${hiddenOld} older roles are hidden.</p>${renderTable(rest, isNew)}
<h2>Needs German (${german.length})</h2>${germanList}
<h2>Page did not load (${failed.length})</h2><p class="muted">These could not be opened at all, so their jobs are unknown. Worth checking by hand or fixing the link in the sheet.</p>
<ul>${failed.map((u) => `<li>${esc(u.company)}: ${esc(u.note)}</li>`).join('')}</ul>
<h2>Page loaded, no Node.js / full-stack job found (${empty.length})</h2><p class="muted">Their job page was read fine. No matching role is open right now.</p>
<p class="muted">${empty.map((u) => esc(u.company)).join(' · ')}</p>${ACTION_SCRIPT}`;
}
