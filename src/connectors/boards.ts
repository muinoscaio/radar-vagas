import type { RawJob, SearchConfig, SourceConfig } from '../core/types.js';
import {
  detectWorkMode,
  extractContactEmail,
  httpFetch,
  sanitizeHttpUrl,
  stripHtml,
} from '../core/text.js';

export async function fetchRemotiveSource(
  source: SourceConfig,
  config: SearchConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const base = sanitizeHttpUrl(source.target) || 'https://remotive.com/api/remote-jobs';
  const u = new URL(base);
  const firstKw = config.keywords[0]?.trim();
  if (firstKw && !u.searchParams.has('search')) {
    u.searchParams.set('search', firstKw);
  }
  if (!u.searchParams.has('limit')) {
    u.searchParams.set('limit', '60');
  }

  const res = await httpFetch(u.toString(), { accept: 'application/json' });
  if (!res.ok) throw new Error(`Remotive retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.jobs) ? data.jobs : [];

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.title || '').trim();
    const url = sanitizeHttpUrl(String(item.url || ''));
    if (!title || !url) continue;

    const description = stripHtml(String(item.description || '')).slice(0, 6000);
    const location = String(item.candidate_required_location || 'Remote').trim();
    const tags = Array.isArray(item.tags) ? item.tags.map(String).slice(0, 5) : [];

    jobs.push({
      title,
      company: String(item.company_name || 'Empresa Remotive').trim(),
      location,
      workMode: 'remote',
      url,
      applyUrl: url,
      contactEmail: extractContactEmail(description),
      salary: String(item.salary || '').trim(),
      publishedAt: String(item.publication_date || ''),
      description,
      tags: ['Remotive', ...tags],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: 'https://remotive.com/remote-jobs' };
}

export async function fetchJobicySource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const url = sanitizeHttpUrl(source.target) || 'https://jobicy.com/api/v2/remote-jobs?count=50';
  const res = await httpFetch(url, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Jobicy retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.jobs) ? data.jobs : [];

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.jobTitle || '').trim();
    const jobUrl = sanitizeHttpUrl(String(item.url || ''));
    if (!title || !jobUrl) continue;

    const description = stripHtml(String(item.jobDescription || item.jobExcerpt || '')).slice(0, 6000);
    const salaryMin = item.annualSalaryMin ? String(item.annualSalaryMin) : '';
    const salaryMax = item.annualSalaryMax ? String(item.annualSalaryMax) : '';
    const currency = item.salaryCurrency ? String(item.salaryCurrency) : '';
    const salary = salaryMin && salaryMax ? `${currency} ${salaryMin}–${salaryMax}/ano`.trim() : '';

    jobs.push({
      title,
      company: String(item.companyName || 'Empresa Jobicy').trim(),
      location: String(item.jobGeo || 'Remote').trim(),
      workMode: 'remote',
      url: jobUrl,
      applyUrl: jobUrl,
      contactEmail: extractContactEmail(description),
      salary,
      publishedAt: String(item.pubDate || ''),
      description,
      tags: ['Jobicy', ...(Array.isArray(item.jobIndustry) ? item.jobIndustry.map(String).slice(0, 2) : [])],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: 'https://jobicy.com/' };
}

export async function fetchHimalayasSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const url = sanitizeHttpUrl(source.target) || 'https://himalayas.app/jobs/api?limit=50';
  const res = await httpFetch(url, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Himalayas retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.jobs) ? data.jobs : [];

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.title || '').trim();
    const jobUrl = sanitizeHttpUrl(String(item.applicationLink || item.guid || ''));
    if (!title || !jobUrl) continue;

    const description = stripHtml(String(item.description || item.excerpt || '')).slice(0, 6000);
    const locs = Array.isArray(item.locationRestrictions) ? item.locationRestrictions.map(String) : [];
    const location = locs.length > 0 ? locs.join(', ') : 'Worldwide (Remote)';
    const cats = Array.isArray(item.categories) ? item.categories.map(String).slice(0, 4) : [];
    const pubDate =
      typeof item.pubDate === 'number' ? new Date(item.pubDate * 1000).toISOString() : String(item.pubDate || '');

    jobs.push({
      title,
      company: String(item.companyName || 'Empresa Himalayas').trim(),
      location,
      workMode: 'remote',
      url: jobUrl,
      applyUrl: jobUrl,
      contactEmail: extractContactEmail(description),
      publishedAt: pubDate,
      description,
      tags: ['Himalayas', ...cats],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: 'https://himalayas.app/jobs' };
}

export async function fetchRemoteOkSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const url = sanitizeHttpUrl(source.target) || 'https://remoteok.com/api';
  const res = await httpFetch(url, { accept: 'application/json' });
  if (!res.ok) throw new Error(`RemoteOK retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as Array<Record<string, unknown>>;
  const list = Array.isArray(data) ? data.filter((x) => typeof x.position === 'string') : [];

  const jobs: RawJob[] = [];
  for (const item of list.slice(0, 80)) {
    const title = String(item.position || '').trim();
    const jobUrl = sanitizeHttpUrl(String(item.url || ''));
    const applyUrl = sanitizeHttpUrl(String(item.apply_url || '')) || jobUrl;
    if (!title || !jobUrl) continue;

    const description = stripHtml(String(item.description || '')).slice(0, 6000);
    const tags = Array.isArray(item.tags) ? item.tags.map(String).slice(0, 5) : [];
    const minSal = Number(item.salary_min || 0);
    const maxSal = Number(item.salary_max || 0);
    const salary = minSal && maxSal ? `USD ${minSal.toLocaleString('en-US')}–${maxSal.toLocaleString('en-US')}/ano` : '';

    jobs.push({
      title,
      company: String(item.company || 'Empresa RemoteOK').trim(),
      location: String(item.location || 'Remote').trim(),
      workMode: 'remote',
      url: jobUrl,
      applyUrl,
      contactEmail: extractContactEmail(description),
      salary,
      publishedAt: String(item.date || ''),
      description,
      tags: ['RemoteOK', ...tags],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: 'https://remoteok.com/' };
}

export async function fetchArbeitnowSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const url = sanitizeHttpUrl(source.target) || 'https://www.arbeitnow.com/api/job-board-api';
  const res = await httpFetch(url, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Arbeitnow retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { data?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.data) ? data.data : [];

  const jobs: RawJob[] = [];
  for (const item of list.slice(0, 80)) {
    const title = String(item.title || '').trim();
    const jobUrl = sanitizeHttpUrl(String(item.url || ''));
    if (!title || !jobUrl) continue;

    const description = stripHtml(String(item.description || '')).slice(0, 6000);
    const location = String(item.location || '').trim();
    const isRemote = Boolean(item.remote);
    const tags = Array.isArray(item.tags) ? item.tags.map(String).slice(0, 5) : [];
    const createdAt =
      typeof item.created_at === 'number' ? new Date(item.created_at * 1000).toISOString() : '';

    jobs.push({
      title,
      company: String(item.company_name || 'Empresa Arbeitnow').trim(),
      location: isRemote ? `${location} (Remote)`.trim() : location,
      workMode: isRemote ? 'remote' : detectWorkMode(location, title, description),
      url: jobUrl,
      applyUrl: jobUrl,
      contactEmail: extractContactEmail(description),
      publishedAt: createdAt,
      description,
      tags: ['Arbeitnow', ...tags],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: 'https://www.arbeitnow.com/' };
}
