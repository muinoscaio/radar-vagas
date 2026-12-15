import type { RawJob, SearchConfig, SourceConfig, WorkMode } from '../core/types.js';
import {
  decodeHtmlEntities,
  detectWorkMode,
  extractContactEmail,
  httpFetch,
  sanitizeHttpUrl,
  sleep,
  stripHtml,
} from '../core/text.js';

function mapWorkModesToLinkedInParam(modes: WorkMode[]): string {
  const map: Record<WorkMode, string> = {
    onsite: '1',
    remote: '2',
    hybrid: '3',
    unknown: '',
  };
  const codes = [...new Set(modes.map((m) => map[m]).filter(Boolean))];
  // If all 3 modes are selected, omit f_WT so LinkedIn returns everything cleanly
  if (codes.length === 0 || codes.length === 3) return '';
  return codes.join(',');
}

export function normalizeLinkedInLocation(rawLocation: string): string {
  const trimmed = rawLocation.trim();
  if (!trimmed) return '';
  // LinkedIn public search misroutes bare "Brasil" to US results; "Brazil" returns Brazilian jobs reliably
  if (/^brasil$/i.test(trimmed)) return 'Brazil';
  return trimmed;
}

function formatLinkedInKeyword(term: string): string {
  const cleaned = term.replace(/"/g, '').trim();
  if (!cleaned) return '';
  return /\s/.test(cleaned) ? `"${cleaned}"` : cleaned;
}

export function buildLinkedInQuery(config: SearchConfig, targetOverride?: string): string {
  const custom = (targetOverride || '').trim();
  if (custom && custom !== 'public-search') return custom;

  const kws = config.keywords.map(formatLinkedInKeyword).filter(Boolean);
  if (kws.length === 0) return '"Desenvolvedor Full Stack"';
  if (kws.length === 1) return kws[0];
  return kws.slice(0, 5).join(' OR ');
}

export function buildLinkedInSearchUrl(
  config: SearchConfig,
  options: { targetOverride?: string; easyApplyOnly?: boolean } = {}
): string {
  const params = new URLSearchParams();
  params.set('keywords', buildLinkedInQuery(config, options.targetOverride));
  const location = normalizeLinkedInLocation(config.location);
  if (location) {
    params.set('location', location);
  }
  const fWt = mapWorkModesToLinkedInParam(config.workModes);
  if (fWt) params.set('f_WT', fWt);
  if (config.linkedinTimeRange) params.set('f_TPR', config.linkedinTimeRange);
  if (options.easyApplyOnly) params.set('f_AL', 'true');
  return `https://www.linkedin.com/jobs/search?${params.toString()}`;
}

export function parseLinkedInSearchHtml(html: string, fallbackWorkMode: WorkMode = 'unknown'): RawJob[] {
  const jobs: RawJob[] = [];
  const seenIds = new Set<string>();

  // Split by job card list items or base-card containers
  const cardChunks = html.split(/<div[^>]+class="[^"]*base-card[^"]*job-search-card[^"]*"[^>]*>/i).slice(1);

  for (const chunk of cardChunks) {
    const slice = chunk.slice(0, 4500);
    const linkMatch = slice.match(/<a[^>]+class="[^"]*base-card__full-link[^"]*"[^>]+href="([^"]+)"/i)
      ?? slice.match(/href="(https?:\/\/[a-z.]*linkedin\.com\/jobs\/view\/[^"]+)"/i);

    const titleMatch = slice.match(/<h3[^>]+class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const companyMatch = slice.match(/<h4[^>]+class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
    const locMatch = slice.match(/<span[^>]+class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const timeMatch = slice.match(/<time[^>]+datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/i);

    if (!linkMatch?.[1] || !titleMatch?.[1]) continue;

    const rawHref = decodeHtmlEntities(linkMatch[1]);
    const idMatch = rawHref.match(/(\d{7,})/);
    const canonicalUrl = idMatch?.[1]
      ? `https://www.linkedin.com/jobs/view/${idMatch[1]}/`
      : sanitizeHttpUrl(rawHref.split('?')[0]);

    if (!canonicalUrl) continue;
    const dedupeId = idMatch?.[1] || canonicalUrl;
    if (seenIds.has(dedupeId)) continue;
    seenIds.add(dedupeId);

    const title = stripHtml(titleMatch[1]).replace(/\s+/g, ' ').trim();
    const company = companyMatch?.[1] ? stripHtml(companyMatch[1]).replace(/\s+/g, ' ').trim() : 'Empresa no LinkedIn';
    const location = locMatch?.[1] ? stripHtml(locMatch[1]).replace(/\s+/g, ' ').trim() : '';
    const publishedAt = timeMatch?.[1] ? timeMatch[1].trim() : '';

    if (!title || title.includes('***')) continue;

    const detected = detectWorkMode(location, title, '');
    const workMode = detected !== 'unknown' ? detected : fallbackWorkMode;

    jobs.push({
      title,
      company,
      location,
      workMode,
      url: canonicalUrl,
      applyUrl: canonicalUrl,
      publishedAt,
      description: '',
      tags: ['LinkedIn'],
      detailsLoaded: false,
    });
  }

  return jobs;
}

export async function fetchLinkedInSource(
  source: SourceConfig,
  config: SearchConfig
): Promise<{ jobs: RawJob[]; searchUrl: string }> {
  const primaryUrl = buildLinkedInSearchUrl(config, { targetOverride: source.target });
  const fallbackQuery = (config.keywords[0] || 'Desenvolvedor').trim();
  const fallbackUrl = buildLinkedInSearchUrl(config, { targetOverride: fallbackQuery });
  const fallbackMode: WorkMode = config.workModes.length === 1 ? config.workModes[0] : 'unknown';

  const attempts = [primaryUrl, primaryUrl, fallbackUrl];
  let lastStatus = 0;

  for (let i = 0; i < attempts.length; i += 1) {
    const url = attempts[i];
    const res = await httpFetch(url, { timeoutMs: 16000 });
    lastStatus = res.status;
    if (res.ok && res.text.length > 1000) {
      const jobs = parseLinkedInSearchHtml(res.text, fallbackMode);
      if (jobs.length > 0 || i === attempts.length - 1) {
        return { jobs, searchUrl: url };
      }
    }
    if (res.status === 429 && i < attempts.length - 1) {
      await sleep(1400 + i * 1200);
      continue;
    }
    if (!res.ok) break;
  }

  throw new Error(
    lastStatus === 429
      ? 'LinkedIn limitou temporariamente as requisições (HTTP 429). Aguarde alguns instantes ou abra a busca direta no navegador.'
      : `LinkedIn retornou HTTP ${lastStatus || 'erro de rede'}.`
  );
}

export function parseLinkedInJobDetailsHtml(html: string): {
  description: string;
  contactEmail: string;
  applyUrl?: string;
  workMode?: WorkMode;
} {
  let description = '';
  let applyUrl = '';

  // 1. Try JSON-LD JobPosting embedded in public LinkedIn job page
  const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item?.['@type'] === 'JobPosting' && typeof item.description === 'string') {
          description = stripHtml(item.description);
        }
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }

  // 2. Fallback to LinkedIn public markup div (used by both jobs/view and jobs-guest/jobs/api/jobPosting)
  if (!description) {
    const descMatch = html.match(
      /<div[^>]+class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i
    );
    if (descMatch?.[1]) {
      description = stripHtml(descMatch[1]);
    }
  }

  // 3. Look for public external apply URL (if present in code block)
  const applyCodeMatch = html.match(/id="applyUrl"[^>]*><!--\s*"([^"]+)"\s*-->/i);
  if (applyCodeMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(decodeHtmlEntities(applyCodeMatch[1]));
      const urlParam = new URL(decoded).searchParams.get('url');
      applyUrl = sanitizeHttpUrl(urlParam || decoded);
    } catch {
      applyUrl = sanitizeHttpUrl(decodeHtmlEntities(applyCodeMatch[1]));
    }
  }

  const contactEmail = extractContactEmail(description || html);
  const workMode = detectWorkMode('', '', description);

  return {
    description: description.slice(0, 8000),
    contactEmail,
    applyUrl: applyUrl || undefined,
    workMode: workMode !== 'unknown' ? workMode : undefined,
  };
}

let lastLinkedInDetailFetchAt = 0;

export async function fetchLinkedInJobDetails(
  jobUrl: string,
  options: {
    fetcher?: typeof httpFetch;
    wait?: (ms: number) => Promise<void>;
    baseDelayMs?: number;
  } = {}
): Promise<{
  description: string;
  contactEmail: string;
  applyUrl?: string;
  workMode?: WorkMode;
}> {
  const cleanUrl = sanitizeHttpUrl(jobUrl);
  if (!cleanUrl) throw new Error('URL inválida.');

  const fetcher = options.fetcher ?? httpFetch;
  const wait = options.wait ?? sleep;
  const baseDelayMs = options.baseDelayMs ?? 1200;

  // Pace consecutive detail requests slightly to avoid triggering LinkedIn burst 429s
  const now = Date.now();
  const minGap = options.fetcher ? 0 : 650;
  if (minGap > 0 && now - lastLinkedInDetailFetchAt < minGap) {
    await wait(minGap - (now - lastLinkedInDetailFetchAt));
  }
  lastLinkedInDetailFetchAt = Date.now();

  const idMatch = cleanUrl.match(/(\d{7,})/);
  const jobId = idMatch?.[1] || '';
  const guestUrl = jobId ? `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}` : '';

  // Alternate public job view and guest jobPosting endpoint across polite retries
  const attempts = guestUrl ? [cleanUrl, guestUrl, cleanUrl, guestUrl] : [cleanUrl, cleanUrl, cleanUrl];

  let lastStatus = 0;
  let fallbackParsed: ReturnType<typeof parseLinkedInJobDetailsHtml> | null = null;

  for (let i = 0; i < attempts.length; i += 1) {
    const res = await fetcher(attempts[i], { timeoutMs: 15000 });
    lastStatus = res.status;

    if (res.ok && res.text.length > 200) {
      const parsed = parseLinkedInJobDetailsHtml(res.text);
      if (parsed.description) {
        return parsed;
      }
      fallbackParsed = parsed;
      if (i < attempts.length - 1) {
        await wait(Math.min(baseDelayMs, 1500));
        continue;
      }
      return parsed;
    }

    const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
    if (retryable && i < attempts.length - 1) {
      const backoff = Math.min(Math.max(res.retryAfterMs ?? 0, baseDelayMs + i * 1100), 4500);
      await wait(backoff);
      continue;
    }

    // On 404/410 from the main view URL, still try the guest endpoint once before concluding it's closed
    if ((res.status === 404 || res.status === 410) && i === 0 && guestUrl) {
      continue;
    }

    if (!retryable) break;
  }

  if (fallbackParsed) return fallbackParsed;

  if (lastStatus === 404 || lastStatus === 410) {
    throw new Error('Esta vaga foi encerrada ou removida no LinkedIn (HTTP 404).');
  }
  if (lastStatus === 429) {
    throw new Error(
      'LinkedIn limitou temporariamente as requisições (HTTP 429). Aguarde alguns segundos e clique em "↻ Ler página" ou abra o link da vaga.'
    );
  }
  throw new Error(`Não foi possível carregar detalhes (HTTP ${lastStatus || 'erro de rede'}).`);
}
