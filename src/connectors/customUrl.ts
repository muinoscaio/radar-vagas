import type { RawJob, SourceConfig } from '../core/types.js';
import {
  decodeHtmlEntities,
  detectWorkMode,
  extractContactEmail,
  httpFetch,
  sanitizeHttpUrl,
  stripHtml,
} from '../core/text.js';

function collectJobPostingsFromJsonLd(node: unknown, out: Array<Record<string, unknown>>): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) collectJobPostingsFromJsonLd(item, out);
    return;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    const rawType = obj['@type'];
    const types = Array.isArray(rawType) ? rawType : [rawType];
    if (types.some((t) => String(t).toLowerCase() === 'jobposting')) {
      out.push(obj);
    }
    if (obj['@graph']) collectJobPostingsFromJsonLd(obj['@graph'], out);
    if (obj.itemListElement) collectJobPostingsFromJsonLd(obj.itemListElement, out);
    if (obj.item) collectJobPostingsFromJsonLd(obj.item, out);
  }
}

export function parseRssOrAtom(xml: string, baseUrl: string, fallbackCompany: string): RawJob[] {
  const jobs: RawJob[] = [];
  const itemMatches = xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi);

  for (const m of itemMatches) {
    const block = m[2];
    const titleRaw = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const linkRaw =
      block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] ??
      block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] ??
      '';
    const descRaw =
      block.match(/<(?:content:encoded|content|description|summary)[^>]*>([\s\S]*?)<\/(?:content:encoded|content|description|summary)>/i)?.[1] ??
      '';
    const pubRaw =
      block.match(/<(?:pubDate|published|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i)?.[1] ?? '';

    const cleanCdata = (s: string) => s.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1').trim();
    const title = stripHtml(cleanCdata(titleRaw));
    const url = sanitizeHttpUrl(decodeHtmlEntities(cleanCdata(linkRaw)), baseUrl);
    const description = stripHtml(cleanCdata(descRaw)).slice(0, 6000);

    if (!title || !url) continue;

    jobs.push({
      title,
      company: fallbackCompany,
      location: '',
      workMode: detectWorkMode('', title, description),
      url,
      applyUrl: url,
      contactEmail: extractContactEmail(description),
      publishedAt: cleanCdata(pubRaw),
      description,
      tags: ['RSS'],
      detailsLoaded: description.length > 80,
    });
  }
  return jobs;
}

export function parseCustomHtml(html: string, pageUrl: string, fallbackLabel: string): RawJob[] {
  const hostname = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./, '');
    } catch {
      return fallbackLabel;
    }
  })();

  // 1. RSS / Atom check
  if (/<(rss|feed)\b/i.test(html.slice(0, 600))) {
    const rssJobs = parseRssOrAtom(html, pageUrl, fallbackLabel || hostname);
    if (rssJobs.length > 0) return rssJobs;
  }

  // 2. JSON-LD schema.org/JobPosting extraction
  const postings: Array<Record<string, unknown>> = [];
  const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      collectJobPostingsFromJsonLd(parsed, postings);
    } catch {
      // skip malformed JSON-LD
    }
  }

  if (postings.length > 0) {
    const jobs: RawJob[] = [];
    for (const p of postings) {
      const title = stripHtml(String(p.title || p.name || ''));
      const rawUrl = String(p.url || pageUrl);
      const url = sanitizeHttpUrl(rawUrl, pageUrl) || pageUrl;
      if (!title) continue;

      const org = p.hiringOrganization as Record<string, unknown> | undefined;
      const company = String(org?.name || fallbackLabel || hostname).trim();

      const jobLoc = p.jobLocation as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
      const locItem = Array.isArray(jobLoc) ? jobLoc[0] : jobLoc;
      const addr = locItem?.address as Record<string, unknown> | undefined;
      const locParts = [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
        .filter(Boolean)
        .map(String);
      const isTelecommute = String(p.jobLocationType || '').toUpperCase() === 'TELECOMMUTE';
      const location = locParts.join(', ') || (isTelecommute ? 'Remoto' : '');
      const description = stripHtml(String(p.description || '')).slice(0, 6000);

      jobs.push({
        title,
        company,
        location,
        workMode: isTelecommute ? 'remote' : detectWorkMode(location, title, description),
        url,
        applyUrl: url,
        contactEmail: extractContactEmail(description),
        publishedAt: String(p.datePosted || ''),
        description,
        tags: ['JSON-LD'],
        detailsLoaded: description.length > 80,
      });
    }
    if (jobs.length > 0) return jobs;
  }

  // 3. Career page job links discovery
  const anchorMatches = html.matchAll(/<a\b[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi);
  const discovered: RawJob[] = [];
  const seen = new Set<string>();
  for (const m of anchorMatches) {
    const href = sanitizeHttpUrl(decodeHtmlEntities(m[1]), pageUrl);
    if (!href || seen.has(href)) continue;
    if (!/\/(vaga|vagas|job|jobs|vacancy|oportunidade|oportunidades|careers\/|career\/|position|opening|apply)\b/i.test(href)) {
      continue;
    }
    const text = stripHtml(m[2]).replace(/\s+/g, ' ').trim();
    if (text.length < 8 || text.length > 140) continue;
    if (/^(ver mais|saiba mais|todas as vagas|vagas|jobs|careers|apply|candidatar)/i.test(text)) continue;

    seen.add(href);
    discovered.push({
      title: text,
      company: fallbackLabel || hostname,
      location: '',
      workMode: detectWorkMode('', text, ''),
      url: href,
      applyUrl: href,
      contactEmail: '',
      description: '',
      tags: ['Crawler'],
      detailsLoaded: false,
    });
    if (discovered.length >= 40) break;
  }
  if (discovered.length > 0) return discovered;

  // 4. Fallback: treat the URL itself as a single job page
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const h1Tag = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '';
  const title = stripHtml(h1Tag || titleTag).slice(0, 140);
  const description = stripHtml(html).slice(0, 6000);
  if (title && description.length > 120) {
    return [
      {
        title,
        company: fallbackLabel || hostname,
        location: '',
        workMode: detectWorkMode('', title, description),
        url: pageUrl,
        applyUrl: pageUrl,
        contactEmail: extractContactEmail(description),
        description,
        tags: ['URL'],
        detailsLoaded: true,
      },
    ];
  }

  return [];
}

export async function fetchCustomUrlSource(
  source: SourceConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const url = sanitizeHttpUrl(source.target);
  if (!url) throw new Error('URL inválida. Informe um endereço começando com http:// ou https://.');

  const res = await httpFetch(url, { timeoutMs: 16000 });
  if (!res.ok) throw new Error(`A URL retornou HTTP ${res.status}.`);

  const jobs = parseCustomHtml(res.text, res.finalUrl || url, source.label);
  return { jobs, searchUrl: url };
}
