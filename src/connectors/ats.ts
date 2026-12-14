import type { RawJob, SourceConfig } from '../core/types.js';
import {
  detectWorkMode,
  extractContactEmail,
  httpFetch,
  sanitizeHttpUrl,
  stripHtml,
} from '../core/text.js';

function cleanSlug(raw: string): string {
  const trimmed = raw.trim();
  // Allow user to paste either a slug ("ebanx") or a full board URL ("https://boards.greenhouse.io/ebanx")
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length > 0) return parts[0].replace(/[^a-zA-Z0-9._-]/g, '');
    }
  } catch {
    // fallback to slug cleanup
  }
  return trimmed.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9._-]/g, '');
}

export async function fetchGreenhouseSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const slug = cleanSlug(source.target);
  if (!slug) throw new Error('Informe o slug da empresa no Greenhouse (ex.: ebanx).');

  const searchUrl = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
  const res = await httpFetch(searchUrl, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Greenhouse (${slug}) retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.jobs) ? data.jobs : [];
  const companyName = source.label.replace(/^Greenhouse\s*[·:-]\s*/i, '').trim() || slug;

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.title || '').trim();
    const url = sanitizeHttpUrl(String(item.absolute_url || ''));
    if (!title || !url) continue;

    const locObj = item.location as { name?: string } | undefined;
    const location = String(locObj?.name || '').trim();
    const description = stripHtml(String(item.content || '')).slice(0, 6000);
    const departments = Array.isArray(item.departments)
      ? (item.departments as Array<{ name?: string }>).map((d) => String(d.name || '')).filter(Boolean)
      : [];

    jobs.push({
      title,
      company: companyName,
      location,
      workMode: detectWorkMode(location, title, description),
      url,
      applyUrl: url,
      contactEmail: extractContactEmail(description),
      publishedAt: String(item.updated_at || item.first_published || ''),
      description,
      tags: ['Greenhouse', ...departments.slice(0, 2)],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: `https://job-boards.greenhouse.io/${slug}` };
}

export async function fetchLeverSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const slug = cleanSlug(source.target);
  if (!slug) throw new Error('Informe o slug da empresa no Lever (ex.: jobgether).');

  const searchUrl = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
  const res = await httpFetch(searchUrl, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Lever (${slug}) retornou HTTP ${res.status}.`);

  const list = JSON.parse(res.text) as Array<Record<string, unknown>>;
  if (!Array.isArray(list)) return { jobs: [], searchUrl };
  const companyName = source.label.replace(/^Lever\s*[·:-]\s*/i, '').trim() || slug;

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.text || '').trim();
    const url = sanitizeHttpUrl(String(item.hostedUrl || ''));
    const applyUrl = sanitizeHttpUrl(String(item.applyUrl || '')) || url;
    if (!title || !url) continue;

    const cats = (item.categories || {}) as Record<string, unknown>;
    const location = String(cats.location || cats.allLocations || '').trim();
    const workplaceType = String(item.workplaceType || '');
    const description = stripHtml(
      String(item.descriptionPlain || item.description || '') +
        '\n' +
        String(item.additionalPlain || item.additional || '')
    ).slice(0, 6000);

    const createdAt = typeof item.createdAt === 'number' ? new Date(item.createdAt).toISOString() : '';
    const team = String(cats.team || cats.department || '').trim();

    jobs.push({
      title,
      company: companyName,
      location: workplaceType ? `${location} (${workplaceType})`.trim() : location,
      workMode: detectWorkMode(`${location} ${workplaceType}`, title, description),
      url,
      applyUrl,
      contactEmail: extractContactEmail(description),
      publishedAt: createdAt,
      description,
      tags: ['Lever', ...(team ? [team] : [])],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: `https://jobs.lever.co/${slug}` };
}

export async function fetchAshbySource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const slug = cleanSlug(source.target);
  if (!slug) throw new Error('Informe o slug da empresa no Ashby (ex.: savvy).');

  const searchUrl = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
  const res = await httpFetch(searchUrl, { accept: 'application/json' });
  if (!res.ok) throw new Error(`Ashby (${slug}) retornou HTTP ${res.status}.`);

  const data = JSON.parse(res.text) as { jobs?: Array<Record<string, unknown>> };
  const list = Array.isArray(data.jobs) ? data.jobs : [];
  const companyName = source.label.replace(/^Ashby\s*[·:-]\s*/i, '').trim() || slug;

  const jobs: RawJob[] = [];
  for (const item of list) {
    const title = String(item.title || '').trim();
    const url = sanitizeHttpUrl(String(item.jobUrl || ''));
    const applyUrl = sanitizeHttpUrl(String(item.applyUrl || '')) || url;
    if (!title || !url) continue;

    const location = String(item.location || '').trim();
    const isRemote = Boolean(item.isRemote);
    const workplaceType = String(item.workplaceType || (isRemote ? 'Remote' : ''));
    const description = stripHtml(String(item.descriptionPlain || item.descriptionHtml || '')).slice(0, 6000);
    const dept = String(item.department || item.team || '').trim();

    jobs.push({
      title,
      company: companyName,
      location: location || (isRemote ? 'Remote' : ''),
      workMode: isRemote ? 'remote' : detectWorkMode(`${location} ${workplaceType}`, title, description),
      url,
      applyUrl,
      contactEmail: extractContactEmail(description),
      publishedAt: String(item.publishedAt || ''),
      description,
      tags: ['Ashby', ...(dept ? [dept] : [])],
      detailsLoaded: true,
    });
  }

  return { jobs, searchUrl: `https://jobs.ashbyhq.com/${slug}` };
}
