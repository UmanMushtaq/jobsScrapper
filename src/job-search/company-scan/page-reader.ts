// Reads the job list of one company, trying the cheapest way first:
//   1. Plain web requests. Look on the career page for a hiring system we know, then for
//      structured job data, then for links that look like developer jobs.
//   2. Playwright, but only if that found nothing and the page needs JavaScript to show jobs.
//   3. Guess the hiring-system name from the company name. This can hit a different company
//      with a similar name, so those results are marked with a warning.
import { readFileSync } from 'node:fs';
import { acquirePlaywrightLock } from '../sources/playwright-queue';
import { AtsBoard, RawJob, decodeEntities, detectBoards, fetchBoard, httpGet, toText } from './ats';

export interface CompanyInput { company: string; careerUrl: string; tier: number }
export interface CompanyReadResult {
  company: string;
  tier: number;
  careerUrl: string;
  via: 'ats' | 'page' | 'browser' | 'guessed' | 'none';
  boards: string[];
  jobs: RawJob[];
  note: string;
}

const DEV_TITLE = /(developer|engineer|entwickler|full.?stack|back.?end|software)/i;
const CAREER_PATHS = ['/careers', '/jobs', '/karriere', '/en/careers', '/career', '/en/jobs', '/de/karriere'];
const MAX_JOB_PAGES = 12;

function jsonLdJobs(pageUrl: string, html: string): RawJob[] {
  const out: RawJob[] = [];
  for (const m of html.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const stack: unknown[] = [data];
    while (stack.length) {
      const x = stack.pop();
      if (Array.isArray(x)) stack.push(...x);
      else if (x && typeof x === 'object') {
        const o = x as Record<string, any>;
        if (o['@type'] === 'JobPosting') {
          const loc = o.jobLocation?.address ?? o.jobLocation?.[0]?.address ?? {};
          out.push({
            title: String(o.title ?? ''),
            url: String(o.url ?? pageUrl),
            location: [loc.addressLocality, loc.addressCountry].filter((v) => typeof v === 'string').join(', '),
            description: toText(String(o.description ?? '')),
            postedAt: o.datePosted ? new Date(o.datePosted).toISOString() : null,
          });
        }
        stack.push(...Object.values(o));
      }
    }
  }
  return out;
}

function devLinks(pageUrl: string, html: string): { title: string; url: string }[] {
  const links: { title: string; url: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href="([^"#]+)"[^>]*>([\s\S]{0,600}?)<\/a>/gi)) {
    const title = toText(m[2]);
    if (!DEV_TITLE.test(title) || title.length > 140) continue;
    let url: string;
    try { url = new URL(decodeEntities(m[1]), pageUrl).toString(); } catch { continue; }
    if (/linkedin\.com|indeed\.com|glassdoor\./i.test(url)) continue; // only follow the company's own pages
    if (!links.some((l) => l.url === url)) links.push({ title, url });
  }
  return links;
}

async function jobsFromPages(pageUrl: string, html: string, render?: (u: string) => Promise<string | null>): Promise<RawJob[]> {
  const ld = jsonLdJobs(pageUrl, html);
  if (ld.length) return ld;
  const jobs: RawJob[] = [];
  for (const link of devLinks(pageUrl, html).slice(0, MAX_JOB_PAGES)) {
    let body = (await httpGet(link.url, 10000))?.body ?? null;
    if ((!body || toText(body).length < 600) && render) body = (await render(link.url)) ?? body;
    if (!body) continue;
    const fromLd = jsonLdJobs(link.url, body);
    jobs.push(...(fromLd.length ? fromLd : [{ title: link.title, url: link.url, location: '', description: toText(body).slice(0, 15000), postedAt: null }]));
  }
  return jobs;
}

async function tryBoards(boards: AtsBoard[]): Promise<{ jobs: RawJob[]; used: string[] }> {
  const jobs: RawJob[] = [];
  const used: string[] = [];
  for (const b of boards.slice(0, 3)) {
    const j = await fetchBoard(b);
    if (j) { jobs.push(...j); used.push(`${b.kind}:${b.slug}`); }
  }
  return { jobs, used };
}

function slugGuesses(name: string): string[] {
  const base = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/\b(gmbh|ag|se|inc|group|technologies)\b/g, '').trim();
  return [...new Set([base.replace(/[^a-z0-9]/g, ''), base.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')])].filter((s) => s.length >= 3);
}

// How full the server's memory is, 0 to 1. Containers (Render) have a limit that the normal
// os.freemem() does not know about, so we read it from the container itself. Returns 0 when
// we cannot tell, for example on a laptop.
export function memoryUsedShare(): number {
  const read = (f: string): number => { try { return Number(readFileSync(f, 'utf8').trim()); } catch { return NaN; } };
  const limit = read('/sys/fs/cgroup/memory.max');
  const used = read('/sys/fs/cgroup/memory.current');
  if (Number.isFinite(limit) && Number.isFinite(used) && limit > 0) return used / limit;
  const limitV1 = read('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const usedV1 = read('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  return Number.isFinite(limitV1) && Number.isFinite(usedV1) && limitV1 > 0 && limitV1 < 1e13 ? usedV1 / limitV1 : 0;
}

// Playwright. One browser is shared by all companies, it starts only when first needed,
// and pages are opened one at a time to keep memory low. If the server is already using
// most of its memory we skip the browser for that page instead of risking a restart.
type PwBrowser = { newContext: (o?: object) => Promise<any>; close: () => Promise<void> };
let browser: PwBrowser | null = null;
export async function closeBrowser(): Promise<void> {
  if (browser) { await browser.close().catch(() => undefined); browser = null; }
}

async function renderPage(url: string): Promise<{ html: string; requests: string[] } | null> {
  return acquirePlaywrightLock(async () => {
    if (memoryUsedShare() > 0.65) return null;
    try {
      if (!browser) {
        const { chromium } = await import('playwright');
        browser = (await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', '--no-zygote', '--disable-extensions'] })) as unknown as PwBrowser;
      }
      const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (compatible; personal-job-board-reader)' });
      const page = await ctx.newPage();
      const requests: string[] = [];
      page.on('request', (r: { url: () => string }) => requests.push(r.url()));
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);
        // A cookie banner can cover the job list. If there is a "necessary only" button, press it.
        await page.getByRole('button', { name: /only necessary|nur notwendige|reject|ablehnen/i }).first().click({ timeout: 1500 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        return { html: await page.content(), requests };
      } finally {
        await ctx.close();
      }
    } catch {
      return null;
    }
  });
}

export async function readCompany(c: CompanyInput, opts: { browser: boolean }): Promise<CompanyReadResult> {
  const base: CompanyReadResult = { company: c.company, tier: c.tier, careerUrl: c.careerUrl, via: 'none', boards: [], jobs: [], note: '' };
  if (!/^https?:\/\//.test(c.careerUrl)) return { ...base, note: 'no career link in the sheet' };
  const root = new URL(c.careerUrl).origin;
  const host = new URL(c.careerUrl).hostname.replace(/^www\./, '');
  const pageUrls = [c.careerUrl, ...CAREER_PATHS.map((p) => root + p), `https://jobs.${host}`, `https://careers.${host}`];

  // 1. light HTTPS
  let firstHtml: { url: string; body: string } | null = null;
  const seenFinal = new Set<string>();
  for (const u of pageUrls) {
    const page = await httpGet(u, 9000);
    if (!page || seenFinal.has(page.url)) continue;
    seenFinal.add(page.url);
    firstHtml ??= page;
    const { jobs, used } = await tryBoards(detectBoards(`${page.url} ${page.body}`));
    if (used.length) return { ...base, via: 'ats', boards: used, jobs };
    const fromPages = await jobsFromPages(page.url, page.body);
    if (fromPages.length) return { ...base, via: 'page', jobs: fromPages };
  }

  // 2. Playwright, for pages that only show jobs after JavaScript runs
  if (opts.browser) {
    const rendered = await renderPage(c.careerUrl);
    if (rendered) {
      const { jobs, used } = await tryBoards(detectBoards(`${rendered.requests.join(' ')} ${rendered.html}`));
      if (used.length) return { ...base, via: 'browser', boards: used, jobs, note: 'job list needed a browser' };
      const fromPages = await jobsFromPages(c.careerUrl, rendered.html, async (u) => (await renderPage(u))?.html ?? null);
      if (fromPages.length) return { ...base, via: 'browser', jobs: fromPages, note: 'job list needed a browser' };
    }
  }

  // 3. guessed board (can belong to a different company with a similar name, so it is flagged)
  for (const slug of slugGuesses(c.company)) {
    for (const kind of ['ashby', 'personio', 'greenhouse', 'lever', 'recruitee', 'workable', 'join'] as const) {
      const jobs = await fetchBoard({ kind, slug });
      if (jobs?.length) return { ...base, via: 'guessed', boards: [`${kind}:${slug}`], jobs, note: 'board found by name, check it is the right company' };
    }
  }
  return { ...base, note: firstHtml ? 'page loaded, no developer jobs found' : 'page did not load' };
}
