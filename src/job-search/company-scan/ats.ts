// Readers for the hiring systems most companies use (Ashby, Personio, Greenhouse and so on).
// Each of them has a public job list, so we just ask for it directly. No browser needed.

export interface RawJob {
  title: string;
  url: string;
  location: string;
  description: string; // plain text
  postedAt: string | null; // ISO date when the board states one
}

export type AtsKind = 'ashby' | 'personio' | 'greenhouse' | 'lever' | 'recruitee' | 'workable' | 'breezy' | 'smartrecruiters' | 'join';
export interface AtsBoard { kind: AtsKind; slug: string }

const UA = 'Mozilla/5.0 (compatible; personal-job-board-reader)';

export async function httpGet(url: string, timeoutMs = 15000): Promise<{ url: string; body: string } | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return { url: res.url, body: (await res.text()).slice(0, 4_000_000) };
  } catch {
    return null;
  }
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

export function toText(html: string | undefined | null): string {
  if (!html) return '';
  const once = decodeEntities(html);
  // Greenhouse and Lever send the HTML escaped, so decode it twice before removing the tags.
  return decodeEntities(once.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

const PATTERNS: [AtsKind, RegExp][] = [
  ['ashby', /jobs\.ashbyhq\.com\/([A-Za-z0-9._%-]+)/g],
  ['ashby', /api\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9._%-]+)/g],
  ['personio', /([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/g],
  ['greenhouse', /greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=|v1\/boards\/)?([A-Za-z0-9_-]+)/g],
  ['lever', /jobs\.(?:eu\.)?lever\.co\/([A-Za-z0-9._-]+)/g],
  ['recruitee', /([a-z0-9-]+)\.recruitee\.com/g],
  ['workable', /apply\.workable\.com\/([A-Za-z0-9-]+)/g],
  ['breezy', /([a-z0-9-]+)\.breezy\.hr/g],
  ['smartrecruiters', /(?:careers|jobs)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/g],
  ['join', /join\.com\/companies\/([a-z0-9-]+)/g],
];
const IGNORED_SLUGS = new Set(['embed', 'api', 'www', 'js', 'assets', 'cdn', 'app', 'j', 'static', 'boards', 'job-boards', 'favicon.ico', 'careers-analytics']);

export function detectBoards(text: string): AtsBoard[] {
  const found: AtsBoard[] = [];
  for (const [kind, re] of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const slug = m[1];
      if (IGNORED_SLUGS.has(slug.toLowerCase())) continue;
      if (!found.some((b) => b.kind === kind && b.slug === slug)) found.push({ kind, slug });
    }
  }
  return found;
}

async function getJson<T>(url: string): Promise<T | null> {
  const r = await httpGet(url);
  if (!r) return null;
  try { return JSON.parse(r.body) as T; } catch { return null; }
}

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = new Date(typeof v === 'number' ? v : String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export async function fetchBoard(board: AtsBoard): Promise<RawJob[] | null> {
  const { kind, slug: s } = board;
  switch (kind) {
    case 'ashby': {
      const d = await getJson<{ jobs: any[] }>(`https://api.ashbyhq.com/posting-api/job-board/${s}`);
      return d?.jobs?.map((j) => ({ title: j.title, url: j.jobUrl, location: `${j.location ?? ''} ${j.workplaceType ?? ''}`.trim(), description: j.descriptionPlain ?? toText(j.descriptionHtml), postedAt: iso(j.publishedAt) })) ?? null;
    }
    case 'greenhouse': {
      const d = await getJson<{ jobs: any[] }>(`https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`);
      return d?.jobs?.map((j) => ({ title: j.title, url: j.absolute_url, location: j.location?.name ?? '', description: toText(j.content), postedAt: iso(j.first_published ?? j.updated_at) })) ?? null;
    }
    case 'lever': {
      const d = (await getJson<any[]>(`https://api.lever.co/v0/postings/${s}?mode=json`)) ?? (await getJson<any[]>(`https://api.eu.lever.co/v0/postings/${s}?mode=json`));
      return Array.isArray(d) ? d.map((j) => ({ title: j.text, url: j.hostedUrl, location: `${j.categories?.location ?? ''} ${j.workplaceType ?? ''}`.trim(), description: [j.descriptionPlain, ...(j.lists ?? []).map((l: any) => toText(l.content)), j.additionalPlain].filter(Boolean).join(' '), postedAt: iso(j.createdAt) })) : null;
    }
    case 'recruitee': {
      const d = await getJson<{ offers: any[] }>(`https://${s}.recruitee.com/api/offers/`);
      return d?.offers?.map((j) => ({ title: j.title, url: j.careers_url, location: j.location ?? '', description: toText(`${j.description ?? ''} ${j.requirements ?? ''}`), postedAt: iso(j.published_at) })) ?? null;
    }
    case 'workable': {
      const d = await getJson<{ jobs: any[] }>(`https://apply.workable.com/api/v1/widget/accounts/${s}?details=true`);
      return d?.jobs?.map((j) => ({ title: j.title, url: j.url, location: [j.city, j.country].filter(Boolean).join(', '), description: toText(j.description), postedAt: iso(j.published_on) })) ?? null;
    }
    case 'breezy': {
      const d = await getJson<any[]>(`https://${s}.breezy.hr/json?verbose=true`);
      return Array.isArray(d) ? d.map((j) => ({ title: j.name, url: j.url, location: j.location?.name ?? '', description: toText(j.description), postedAt: iso(j.published_date) })) : null;
    }
    case 'smartrecruiters': {
      const d = await getJson<{ content: any[] }>(`https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=100`);
      if (!d?.content) return null;
      const dev = d.content.filter((j) => /engineer|developer|entwickler|software/i.test(j.name));
      const out: RawJob[] = [];
      for (const j of dev) {
        const det = await getJson<any>(j.ref);
        out.push({ title: j.name, url: det?.postingUrl ?? `https://jobs.smartrecruiters.com/${s}/${j.id}`, location: j.location?.city ?? '', description: toText(Object.values<any>(det?.jobAd?.sections ?? {}).map((x) => x.text).join(' ')), postedAt: iso(j.releasedDate) });
      }
      return out;
    }
    case 'personio': {
      for (const tld of ['de', 'com']) {
        const r = await httpGet(`https://${s}.jobs.personio.${tld}/xml?language=en`);
        if (!r || !r.body.includes('<workzag-jobs')) continue;
        const jobs: RawJob[] = [];
        for (const m of r.body.matchAll(/<position>([\s\S]*?)<\/position>/g)) {
          const x = m[1];
          const tag = (t: string) => decodeEntities((x.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) ?? [])[1] ?? '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
          const values = [...x.matchAll(/<value>([\s\S]*?)<\/value>/g)].map((v) => v[1].replace(/<!\[CDATA\[|\]\]>/g, '')).join(' ');
          jobs.push({ title: tag('name'), url: `https://${s}.jobs.personio.${tld}/job/${tag('id')}?language=en`, location: tag('office'), description: toText(values), postedAt: iso(tag('createdAt')) });
        }
        return jobs;
      }
      return null;
    }
    case 'join': {
      const r = await httpGet(`https://join.com/companies/${s}`);
      const m = r?.body.match(/id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) return null;
      try {
        const items = JSON.parse(m[1])?.props?.pageProps?.initialState?.jobs?.items ?? [];
        return items.map((j: any) => ({ title: j.title, url: `https://join.com/companies/${s}/${j.idParam}`, location: j.city?.cityName ?? '', description: '', postedAt: iso(j.createdAt) }));
      } catch { return null; }
    }
  }
}
