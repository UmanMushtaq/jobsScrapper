// Decides if a job is a Node.js, NestJS or full-stack role, and finds how many years of
// experience it asks for. It only looks for words in the text, no AI is involved.
import { extractRequiredMinimumYears } from '../experience-parser';
import { RawJob } from './ats';

export type StackTag = 'NestJS' | 'Node.js' | 'TypeScript' | 'Full-stack';
export type GermanNeed = 'required' | 'plus' | '';

export interface ScannedJob {
  company: string;
  tier: number;
  title: string;
  url: string;
  location: string;
  postedAt: string | null;
  tags: StackTag[];
  yearsMin: number | null; // the minimum years the posting asks for, null if it says nothing
  seniority: string; // taken from the title: Junior, Mid, Senior, Lead or Staff+
  german: GermanNeed;
  postingInGerman: boolean;
  boardGuessed: boolean;
}

const ROLE_TITLE = /(engineer|developer|entwickler|programmer|architect|full.?stack|back.?end)/i;
const NOT_THESE_TITLES = /(intern\b|internship|werkstudent|working student|praktik|sales|solutions? engineer|support engineer|devops|sre\b|site reliability|data engineer|data scientist|machine learning|\bml\b|\bios\b|android|\bqa\b|test engineer|security|hardware|embedded|firmware|manager|recruit|\.net|c\+\+|\bphp\b|\bruby\b|golang|\bgo\b|\brust\b|\bkotlin\b)/i;
const FRONTEND_ONLY_TITLE = /(front.?end|react native|mobile)/i;

export function classifyJob(raw: RawJob, c: { company: string; tier: number; boardGuessed: boolean }): ScannedJob | null {
  const title = raw.title.trim();
  if (!ROLE_TITLE.test(title) || NOT_THESE_TITLES.test(title) || !raw.url) return null;
  if (FRONTEND_ONLY_TITLE.test(title) && !/full.?stack/i.test(title)) return null;
  const text = `${title} ${raw.description}`;

  const nest = /nest\.?js/i.test(text);
  const node = /node\.?js|nodejs/i.test(text) || /\bNode\b/.test(text);
  const ts = /typescript/i.test(text);
  const js = /javascript/i.test(text);
  const fullStack = /full.?stack/i.test(title);
  const backendTitle = /(back.?end|software|product) (engineer|developer)|backend/i.test(title);

  // Keep the job if it mentions Node or NestJS, or it is a full-stack role on TypeScript or
  // JavaScript, or a backend role on TypeScript.
  const accepted = nest || node || (fullStack && (ts || js)) || (backendTitle && ts);
  if (!accepted) return null;

  const tags: StackTag[] = [];
  if (nest) tags.push('NestJS');
  if (node) tags.push('Node.js');
  if (ts && !nest && !node) tags.push('TypeScript');
  if (fullStack) tags.push('Full-stack');

  const seniority = /\b(principal|staff)\b/i.test(title) ? 'Staff+' : /\b(lead|head)\b/i.test(title) ? 'Lead' : /\b(senior|sr\.?|sénior)\b/i.test(title) ? 'Senior' : /\b(junior|jr\.?|graduate)\b/i.test(title) ? 'Junior' : /\bmid\b/i.test(title) ? 'Mid' : '';

  const lower = raw.description.toLowerCase();
  const germanMentions = [...raw.description.matchAll(/[^.!?\n]{0,100}\b(german|deutsch\w*)\b[^.!?\n]{0,100}/gi)].map((m) => m[0]);
  let german: GermanNeed = '';
  for (const s of germanMentions) {
    if (/(required|fluent|native|c1|c2|b2|verhandlungssicher|fließend|sehr gute|gute deutschkenntnisse|must)/i.test(s) && !/(plus|nice|bonus|advantage|vorteil|wünschenswert|desirable|not required|no german)/i.test(s)) { german = 'required'; break; }
    if (/(plus|nice|bonus|advantage|vorteil|wünschenswert|desirable)/i.test(s)) german = 'plus';
  }
  const stopwords = (lower.match(/\b(und|oder|wir|du|mit|für|von|der|die|das)\b/g) ?? []).length;
  const postingInGerman = stopwords > 25;

  return {
    company: c.company,
    tier: c.tier,
    title,
    url: raw.url,
    location: raw.location,
    postedAt: raw.postedAt,
    tags,
    yearsMin: extractRequiredMinimumYears(raw.description),
    seniority,
    german: postingInGerman && german === '' ? 'required' : german,
    postingInGerman,
    boardGuessed: c.boardGuessed,
  };
}
