import axios from 'axios';
import * as cheerio from 'cheerio';
import { JobPosting, SearchSettings } from '../types';
import { JobSource } from './registry';
import { getNextKey, buildScraperUrl } from '../../common/utils/scraper-api.util';
import { RawJob, mapRawJob, sleep } from './shared-scraper';
import { CORE_KEYWORDS_MINIMAL } from '../keywords';

const SOURCE = 'jobs.lu';
const BASE_URL = 'https://www.jobs.lu';
// ScraperAPI-credit source — capped at 3 highest-yield queries to limit credit burn
// (July 13 2026 keyword consolidation).
// The Luxembourg board is small, so a broad search is fine: it only returns a handful of jobs.
const SEARCH_QUERIES = [...CORE_KEYWORDS_MINIMAL, 'developer', 'software engineer', 'backend'];

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,fr;q=0.7',
};

export class JobsLuSource implements JobSource {
  name = SOURCE;
  priority = 4;

  async fetch(_queries: string[], settings: SearchSettings): Promise<JobPosting[]> {
    const jobs = new Map<string, JobPosting>();
    const cutoff = Date.now() - Math.min(settings.maxAgeHours, 72) * 60 * 60 * 1000;

    for (const query of SEARCH_QUERIES) {
      try {
        const fetched = await fetchPage(query, cutoff);
        for (const job of fetched) jobs.set(job.canonicalUrl, job);
        await sleep(2000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('ECONNREFUSED') && !msg.includes('ETIMEDOUT')) {
          console.error(`[jobs-lu] error for "${query}": ${msg}`);
        }
      }
    }

    if (jobs.size === 0) console.log(`[jobs-lu] 0 jobs — may be blocked`);
    else console.log(`[jobs-lu] ${jobs.size} unique jobs fetched`);
    return Array.from(jobs.values());
  }
}

// jobs.lu moved to en.jobs.lu and no longer has JSON-LD on its list page, so we read the
// list straight from the HTML (one <article> per job). The search box field is "Keywords".
const UA = HEADERS['User-Agent'];

// The list shows either "1 Day Ago" or a short date like "15 Dec". Gives back an ISO date or undefined.
function dateFromLabel(label: string): string | undefined {
  const t = label.trim().toLowerCase();
  const day = 86_400_000;
  if (t.includes('today') || t.includes('hour')) return new Date().toISOString();
  const rel = t.match(/(\d+)\s*(day|week|month)/);
  if (rel) return new Date(Date.now() - Number(rel[1]) * (rel[2] === 'day' ? 1 : rel[2] === 'week' ? 7 : 30) * day).toISOString();
  const abs = t.match(/(\d{1,2})\s+([a-z]{3})/);
  if (!abs) return undefined;
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(abs[2]);
  if (month < 0) return undefined;
  const now = new Date();
  let when = Date.UTC(now.getUTCFullYear(), month, Number(abs[1]));
  if (when > Date.now() + day) when = Date.UTC(now.getUTCFullYear() - 1, month, Number(abs[1])); // "28 Dec" seen in January
  return new Date(when).toISOString();
}

async function fetchPage(query: string, cutoff: number): Promise<JobPosting[]> {
  const targetUrl = `https://en.jobs.lu/Jobs.aspx?hd_searchbutton=true&Keywords=${encodeURIComponent(query)}`;
  const apiKey = await getNextKey();
  const url = apiKey ? buildScraperUrl(targetUrl, apiKey) : targetUrl;

  let res;
  try {
    res = await axios.get<string>(url, { headers: { ...HEADERS, 'User-Agent': UA }, timeout: 60_000, responseType: 'text', validateStatus: (s) => s < 500 });
  } catch { return []; }

  if (res.status === 403 || res.status === 429) {
    console.log(`[jobs-lu] blocked ${res.status} for "${query}"`);
    return [];
  }

  const $ = cheerio.load(res.data);
  const rawJobs: RawJob[] = [];
  const articles = $('article.job-list-item').toArray().slice(0, 25);
  for (const el of articles) {
    const a = $(el).find('a.job-title').first();
    const href = a.attr('href');
    if (!href) continue;
    const posted = dateFromLabel($(el).find('.date').first().text());
    // The list has no description, so read the job page. Needed to tell a Node.js developer
    // from, say, a bank clerk who just matched the word "developer".
    let description = '';
    try {
      const page = await axios.get<string>(href, { headers: HEADERS, timeout: 30_000, responseType: 'text', validateStatus: (s) => s < 500 });
      description = cheerio.load(page.data)('body').text().replace(/\s+/g, ' ').slice(0, 6000);
      await sleep(500);
    } catch { /* keep going with the title only */ }
    rawJobs.push({
      title: a.text().trim(),
      url: href,
      company: $(el).find('a.recruiter-name').first().text().trim() || 'Unknown',
      location: $(el).find('.location').first().text().trim().replace(/,?\s*Luxembourg$/i, ''),
      description,
      datePosted: posted,
    } as RawJob);
  }

  return rawJobs
    .filter((j) => { const d = j.datePosted ?? j.publishedAt; return !d || new Date(d).getTime() >= cutoff; })
    .map((j) => mapRawJob(j, SOURCE, 4, 'LU', 'Luxembourg', BASE_URL))
    .filter((j): j is JobPosting => j !== null);
}
