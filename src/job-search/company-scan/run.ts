// Company scan. It reads every company in company_list.json (the list from the Google Sheet)
// and picks out the Node.js, NestJS and full-stack roles, with the years of experience each
// one asks for.
//
// No AI is used, so it costs no tokens. It only makes web requests, and starts Playwright
// for pages that need JavaScript to show their jobs.
//
//   npm run jobs:companies                      every company
//   npm run jobs:companies -- --tier=1          one tier only
//   npm run jobs:companies -- --company=sumup   one company (name contains this)
//   npm run jobs:companies -- --no-browser      web requests only, no Playwright
//   npm run jobs:companies -- --max-years=5     hide roles that ask for more than 5 years
//   npm run jobs:companies -- --days=14         what counts as "recently posted"
//   npm run jobs:companies -- --scheduled       only run if a scan is due (used by the timer)
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { ScannedJob, classifyJob } from './classify';
import { acquireCompanyScanLock, releaseCompanyScanLock } from './lock';
import { COMPANY_LIST_FILE, dataFile } from './paths';
import { CompanyInput, closeBrowser, readCompany } from './page-reader';
import { ScanProgress } from './progress';
import { isScanDue, markScanFinished } from './schedule';

const SEEN_FILE = (): string => dataFile('company_jobs_seen.json');
const REPORT_MD = (): string => dataFile('company_jobs_latest.md');
const REPORT_JSON = (): string => dataFile('company_jobs_latest.json');
const CONCURRENCY = Number(process.env.COMPANY_SCAN_CONCURRENCY ?? 3);

const arg = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function readJson<T>(file: string, fallback: T): T {
  try { return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback; } catch { return fallback; }
}

async function pool<T, R>(items: T[], size: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

const ageDays = (iso: string | null): number | null => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null);
const years = (j: ScannedJob): string => (j.yearsMin == null ? '–' : `${j.yearsMin}+`);
const esc = (s: string): string => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

function row(j: ScannedJob, isNew: Set<string>): string {
  const age = ageDays(j.postedAt);
  const posted = j.postedAt ? `${j.postedAt.slice(0, 10)} (${age}d)` : 'date not shown';
  const lang = j.german === 'required' ? 'German needed' : j.german === 'plus' ? 'German a plus' : '';
  return `| ${isNew.has(j.url) ? '🆕 ' : ''}${esc(j.company)}${j.boardGuessed ? ' ⚠' : ''} | [${esc(j.title)}](${j.url}) | ${esc(j.location) || '–'} | ${j.tags.join(', ')} | ${years(j)} ${j.seniority ? `· ${j.seniority}` : ''} | ${posted} | ${lang} |`;
}
const HEAD = '| Company | Role | Location | Stack | Experience | Posted | Language |\n|---|---|---|---|---|---|---|';

async function main(): Promise<void> {
  if (flag('scheduled') && !isScanDue()) {
    console.log('[company-scan] not due yet, nothing to do.');
    return;
  }
  if (!acquireCompanyScanLock()) {
    console.error('A company scan is already running. Nothing started.');
    process.exitCode = 1;
    return;
  }
  const startedAt = Date.now();
  try {
    let companies = readJson<CompanyInput[]>(COMPANY_LIST_FILE, []);
    const tier = arg('tier'); if (tier) companies = companies.filter((c) => c.tier === Number(tier));
    const only = arg('company')?.toLowerCase(); if (only) companies = companies.filter((c) => c.company.toLowerCase().includes(only));
    const limit = arg('limit'); if (limit) companies = companies.slice(0, Number(limit));
    const maxYears = arg('max-years') ? Number(arg('max-years')) : null;
    const freshDays = Number(arg('days') ?? 14);
    const useBrowser = !flag('no-browser');
    console.log(`[company-scan] ${companies.length} companies, browser ${useBrowser ? 'on (only where needed)' : 'off'}. The other sources are paused while this runs.`);

    // Companies are checked a few at a time. As each one finishes we sort its jobs right away
    // and report it, so the page can show the scan moving along.
    const progress = new ScanProgress(companies.length);
    const found: ScannedJob[] = [];
    const seenUrl = new Set<string>();
    let done = 0;
    // Only a short summary is kept per company. The job texts are thrown away as soon as they
    // are sorted, otherwise 449 companies of job descriptions would sit in memory all scan long.
    const results: { company: string; tier: number; jobCount: number; note: string }[] = await pool(companies, CONCURRENCY, async (c) => {
      progress.begin(c.company);
      const began = Date.now();
      const r = await withTimeout(readCompany(c, { browser: useBrowser }), 120_000, { company: c.company, tier: c.tier, careerUrl: c.careerUrl, via: 'none', boards: [], jobs: [], note: 'timed out' } as Awaited<ReturnType<typeof readCompany>>);
      const mine: ScannedJob[] = [];
      for (const raw of r.jobs) {
        const j = classifyJob(raw, { company: r.company, tier: r.tier, boardGuessed: r.via === 'guessed' });
        if (!j || seenUrl.has(j.url)) continue;
        seenUrl.add(j.url);
        if (maxYears != null && j.yearsMin != null && j.yearsMin > maxYears) continue;
        mine.push(j);
      }
      found.push(...mine);
      progress.finish({ company: r.company, tier: r.tier, status: mine.length ? 'roles' : /did not load|timed out|no career link/.test(r.note) ? 'unreadable' : 'none', roles: mine.length, via: r.via, note: r.note, seconds: Math.round((Date.now() - began) / 1000) }, mine);
      if (++done % 25 === 0) console.log(`[company-scan] ${done}/${companies.length}`);
      return { company: r.company, tier: r.tier, jobCount: r.jobs.length, note: r.note };
    });
    progress.end();
    await closeBrowser();

    const seenBefore = readJson<Record<string, string>>(SEEN_FILE(), {});
    const firstRun = Object.keys(seenBefore).length === 0;
    const isNew = new Set(found.filter((j) => !seenBefore[j.url]).map((j) => j.url));
    const seenNow = { ...seenBefore };
    for (const j of found) seenNow[j.url] ??= new Date().toISOString();

    const byYears = (a: ScannedJob, b: ScannedJob): number => (a.yearsMin ?? 99) - (b.yearsMin ?? 99) || a.tier - b.tier || a.company.localeCompare(b.company);
    const recent = found.filter((j) => (ageDays(j.postedAt) ?? 9999) <= freshDays).sort((a, b) => (a.postedAt! < b.postedAt! ? 1 : -1));
    const fresh = found.filter((j) => isNew.has(j.url)).sort(byYears);
    const usable = found.filter((j) => j.german !== 'required').sort(byYears);
    const read = results.filter((r) => r.jobCount > 0).length;
    const unread = results.filter((r) => r.jobCount === 0);

    const md = [
      `# Company job scan, ${new Date().toISOString().slice(0, 10)}`,
      '',
      `${companies.length} companies tried, job lists read at ${read}. ${found.length} Node.js / NestJS / full-stack roles found. Scan time ${Math.round((Date.now() - startedAt) / 60000)} min. No AI used.`,
      `Experience column = minimum years the posting states ("–" means it states none). ⚠ = job board was found by company name, check it is the right company.`,
      '',
      `## Posted in the last ${freshDays} days (${recent.length})`, '', recent.length ? `${HEAD}\n${recent.map((j) => row(j, isNew)).join('\n')}` : '_None._', '',
      `## New since the last scan (${fresh.length})`, '',
      firstRun ? '_First scan, so everything is new. Next scan will show only jobs that appeared since this one._' : fresh.length ? `${HEAD}\n${fresh.map((j) => row(j, isNew)).join('\n')}` : '_None._', '',
      `## All matching roles without a German requirement (${usable.length}), lowest experience first`, '', usable.length ? `${HEAD}\n${usable.map((j) => row(j, isNew)).join('\n')}` : '_None._', '',
      `## Needs German (${found.length - usable.length})`, '', found.filter((j) => j.german === 'required').map((j) => `- ${esc(j.company)}: [${esc(j.title)}](${j.url})`).join('\n') || '_None._', '',
      `## Companies where no job list could be read (${unread.length})`, '',
      'Either they have no developer openings or the page could not be read. Open these by hand if they matter.', '',
      unread.map((r) => `- ${esc(r.company)} (Tier ${r.tier}): ${r.note}`).join('\n'),
      '',
    ].join('\n');

    await Promise.all([
      writeFile(REPORT_MD(), md),
      writeFile(REPORT_JSON(), JSON.stringify({ ranAt: new Date().toISOString(), jobs: found, newUrls: [...isNew], unread: unread.map((r) => ({ company: r.company, note: r.note })) }, null, 1)),
      writeFile(SEEN_FILE(), JSON.stringify(seenNow)),
    ]);
    if (!tier && !only && !limit) markScanFinished(); // a test run on a few companies should not count as a real scan
    console.log(`[company-scan] done. ${found.length} roles (${isNew.size} new), job lists read at ${read}/${companies.length}.`);
    console.log(`[company-scan] report: ${REPORT_MD()}`);
  } finally {
    await closeBrowser();
    releaseCompanyScanLock();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); releaseCompanyScanLock(); process.exitCode = 1; });
