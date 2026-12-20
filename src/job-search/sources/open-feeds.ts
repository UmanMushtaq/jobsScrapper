// Three job boards that publish their jobs openly, with no login and no browser needed:
//   - Working Nomads  (remote jobs from many countries)
//   - Workable        (the job search that covers every company using Workable)
//   - Landing.jobs    (European tech jobs)
// They are small readers on purpose. Each one asks the board for its jobs, keeps the ones that
// look like Node.js / TypeScript / full-stack work, and hands them to the normal pipeline,
// which then applies the same filters as every other source.
import { JobPosting, SearchSettings } from '../types';
import { JobSource } from './registry';
import { RawJob, mapRawJob, sleep } from './shared-scraper';
import { inferCountryCode } from './country-codes';
import { CORE_KEYWORDS_MINIMAL } from '../keywords';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// Quick check on the title and text so we do not push thousands of unrelated jobs downstream.
const LOOKS_RELEVANT = /\b(node(\.?js)?|nest(\.?js)?|typescript|full[\s-]?stack|back[\s-]?end|javascript)\b/i;

const stripHtml = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function getJson<T>(url: string, label: string): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      console.log(`[${label}] ${res.status} for ${url.slice(0, 80)}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (e) {
    console.log(`[${label}] request failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

// Turns a loosely filled RawJob into a normal JobPosting, with the right place and work mode.
function toPosting(raw: RawJob, source: string, locationText: string, remote: boolean | null): JobPosting | null {
  const job = mapRawJob(raw, source, 4, '', '', 'https://example.invalid');
  if (!job) return null;
  const label = locationText || (remote ? 'Remote' : '');
  return {
    ...job,
    locationLabel: label,
    countryCode: inferCountryCode(label) || null,
    city: locationText ? locationText.split(',')[0].trim() : null,
    workMode: remote === true ? 'remote' : job.workMode,
  };
}

const withinHours = (iso: string | undefined, hours: number): boolean => !iso || new Date(iso).getTime() >= Date.now() - hours * 3_600_000;

// ── Working Nomads ──────────────────────────────────────────────────────────────────────
interface NomadsJob { url: string; title: string; description?: string; company_name?: string; location?: string; pub_date?: string; tags?: string }

export class WorkingNomadsSource implements JobSource {
  name = 'workingnomads.com';
  priority = 4;

  async fetch(_queries: string[], settings: SearchSettings): Promise<JobPosting[]> {
    const data = await getJson<NomadsJob[]>('https://www.workingnomads.com/api/exposed_jobs/', 'workingnomads');
    if (!Array.isArray(data)) return [];
    const hours = Math.min(settings.maxAgeHours, 72);
    const out: JobPosting[] = [];
    for (const j of data) {
      // Title or tags must fit, or the text must name Node/Nest outright. Plain "typescript" in a
      // long description is not enough, it showed up in unrelated jobs.
      const fits = LOOKS_RELEVANT.test(`${j.title} ${j.tags ?? ''}`) || /\b(node\.?js|nest\.?js)\b/i.test(stripHtml(j.description ?? ''));
      if (!fits || !withinHours(j.pub_date, hours)) continue;
      const p = toPosting({ title: j.title, url: j.url, company: j.company_name ?? 'Unknown', description: stripHtml(j.description ?? ''), datePosted: j.pub_date } as RawJob, this.name, j.location ?? 'Remote', true);
      if (p) out.push(p);
    }
    console.log(`[workingnomads] ${out.length} relevant of ${data.length}`);
    return out;
  }
}

// ── Workable (search across every company that uses Workable) ───────────────────────────────
interface WorkableJob {
  title: string; url: string; description?: string; created?: string; workplace?: string;
  company?: { title?: string; name?: string };
  location?: { city?: string; countryName?: string };
}
interface WorkableResponse { jobs?: WorkableJob[]; nextPageToken?: string }

export class WorkableSearchSource implements JobSource {
  name = 'workable.com';
  priority = 4;

  async fetch(_queries: string[], settings: SearchSettings): Promise<JobPosting[]> {
    const hours = Math.min(settings.maxAgeHours, 72);
    const found = new Map<string, JobPosting>();
    for (const query of CORE_KEYWORDS_MINIMAL) {
      let token = '';
      for (let page = 0; page < 5; page++) { // Workable allows 20 per page; 5 pages a query keeps the run short
        const url = `https://jobs.workable.com/api/v1/jobs?query=${encodeURIComponent(query)}&limit=20${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
        const data = await getJson<WorkableResponse>(url, 'workable');
        if (!data?.jobs?.length) break;
        for (const j of data.jobs) {
          if (!withinHours(j.created, hours)) continue;
          const place = [j.location?.city, j.location?.countryName].filter(Boolean).join(', ');
          const p = toPosting({ title: j.title, url: j.url, company: j.company?.title ?? j.company?.name ?? 'Unknown', description: stripHtml(j.description ?? ''), datePosted: j.created } as RawJob, this.name, place, j.workplace === 'remote' ? true : null);
          if (p) found.set(p.canonicalUrl, p);
        }
        token = data.nextPageToken ?? '';
        if (!token) break;
        await sleep(500);
      }
    }
    console.log(`[workable] ${found.size} relevant jobs`);
    return Array.from(found.values());
  }
}

// ── Landing.jobs ──────────────────────────────────────────────────────────────────────────
interface LandingJob {
  title: string; url: string; role_description?: string; main_requirements?: string; published_at?: string;
  remote?: boolean; locations?: Array<{ city?: string; country_code?: string; country?: string }>;
}

export class LandingJobsSource implements JobSource {
  name = 'landing.jobs';
  priority = 4;

  async fetch(_queries: string[], settings: SearchSettings): Promise<JobPosting[]> {
    const hours = Math.min(settings.maxAgeHours, 72);
    const out: JobPosting[] = [];
    let total = 0;
    for (let offset = 0; offset < 150; offset += 50) {
      const data = await getJson<LandingJob[]>(`https://landing.jobs/api/v1/jobs?limit=50&offset=${offset}`, 'landing.jobs');
      if (!Array.isArray(data) || data.length === 0) break;
      total += data.length;
      for (const j of data) {
        const description = stripHtml(`${j.role_description ?? ''} ${j.main_requirements ?? ''}`);
        if (!LOOKS_RELEVANT.test(`${j.title} ${description}`) || !withinHours(j.published_at, hours)) continue;
        const place = (j.locations ?? []).map((l) => [l.city, l.country ?? l.country_code].filter(Boolean).join(', ')).filter(Boolean).join(' / ');
        const p = toPosting({ title: j.title, url: j.url, company: 'Landing.jobs', description, datePosted: j.published_at } as RawJob, this.name, place, j.remote ?? null);
        if (p) out.push(p);
      }
      await sleep(500);
    }
    console.log(`[landing.jobs] ${out.length} relevant of ${total}`);
    return out;
  }
}
