import type { WorkMode } from './types.js';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  times: '×',
  plusmn: '±',
  rarr: '→',
  larr: '←',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  iacute: 'í',
  icirc: 'î',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  otilde: 'õ',
  ouml: 'ö',
  uacute: 'ú',
  uuml: 'ü',
  ccedil: 'ç',
  ntilde: 'ñ',
  Aacute: 'Á',
  Agrave: 'À',
  Acirc: 'Â',
  Atilde: 'Ã',
  Eacute: 'É',
  Ecirc: 'Ê',
  Iacute: 'Í',
  Oacute: 'Ó',
  Ocirc: 'Ô',
  Otilde: 'Õ',
  Uacute: 'Ú',
  Ccedil: 'Ç',
  Ntilde: 'Ñ',
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

export function looksLikeHtml(text: string): boolean {
  if (!text) return false;
  return (
    /<\/?(?:p|div|br|hr|strong|b|em|i|u|ul|ol|li|span|h[1-6]|a|section|article|table|tr|td)\b[^>]*>/i.test(text) ||
    /&(?:amp;)?(?:#0*60|#x0*3c|lt);\/?(?:p|div|br|strong|em|ul|ol|li|span|h[1-6]|a)\b/i.test(text) ||
    /&(?:amp;)?(?:nbsp|rsquo|lsquo|ldquo|rdquo);/i.test(text)
  );
}

export function stripHtml(html: string): string {
  if (!html) return '';

  // Some ATS APIs (e.g. Greenhouse) return HTML-escaped markup (&lt;p&gt;...&amp;nbsp;&lt;/p&gt;)
  let working = html;
  for (let pass = 0; pass < 2; pass += 1) {
    if (!/&(?:amp;)?(?:#0*60|#x0*3c|lt);\/?[a-z]/i.test(working)) break;
    working = decodeHtmlEntities(working);
  }

  const withoutBlocks = working
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|ul|ol)>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/<\/?[a-z][^>]*$/i, '');

  // Decode up to 2 passes to handle double-encoded entities like &amp;nbsp; or &amp;rsquo;
  const decoded = decodeHtmlEntities(decodeHtmlEntities(withoutBlocks))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0\u200b-\u200d\ufeff]+/g, ' ');

  const lines: string[] = [];
  let prev = '';
  for (const rawLine of decoded.split('\n')) {
    const line = rawLine.trim();
    if (!line || line === '•') continue;
    if (line === prev) continue;
    lines.push(line);
    prev = line;
  }
  return lines.join('\n').trim();
}

export function normalizeText(text: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeHttpUrl(raw: string, baseUrl?: string): string {
  if (!raw) return '';
  try {
    const resolved = baseUrl ? new URL(raw.trim(), baseUrl) : new URL(raw.trim());
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'sentry.io',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'linkedin.com',
  'github.com',
]);

export function extractContactEmail(text: string): string {
  if (!text) return '';
  const mailtoMatch = text.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  const candidates: string[] = [];
  if (mailtoMatch?.[1]) candidates.push(mailtoMatch[1]);

  const plainMatches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
  candidates.push(...plainMatches);

  for (const raw of candidates) {
    const email = raw.trim().toLowerCase().replace(/[.,;:)>\]]+$/, '');
    const [local, domain] = email.split('@');
    if (!local || !domain) continue;
    if (IGNORED_EMAIL_DOMAINS.has(domain)) continue;
    if (/^(no-?reply|donotreply|privacy|dpo|abuse|postmaster|security|webmaster|support)$/i.test(local)) {
      continue;
    }
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(domain)) continue;
    return email;
  }
  return '';
}

export function detectWorkMode(location: string, title = '', description = ''): WorkMode {
  const head = normalizeText(`${location} ${title}`);
  const full = normalizeText(`${location} ${title} ${description.slice(0, 1200)}`);

  if (/\b(hibrid[oa]?|hybrid)\b/.test(head)) return 'hybrid';
  if (/\b(remot[oa]?|remote|home office|trabalho remoto|100% remoto|anywhere|worldwide|teletrabalho)\b/.test(head)) {
    return 'remote';
  }
  if (/\b(presencial|on-?site|onsite|in-?office|in-?person)\b/.test(head)) return 'onsite';

  if (/\b(hibrid[oa]?|hybrid)\b/.test(full)) return 'hybrid';
  if (/\b(100% remot[oa]|trabalho remot[oa]|atuacao remot[oa]|fully remote|remote-first|home office|remote work)\b/.test(full)) {
    return 'remote';
  }
  if (/\b(100% presencial|atuacao presencial|trabalho presencial|on-?site)\b/.test(full)) {
    return 'onsite';
  }
  return 'unknown';
}

export async function httpFetch(
  url: string,
  options: { timeoutMs?: number; accept?: string } = {}
): Promise<{ ok: boolean; status: number; text: string; finalUrl: string; retryAfterMs?: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);

  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept:
          options.accept ??
          'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Upgrade-Insecure-Requests': '1',
      },
    });
    const text = await res.text();
    const rawRetry = res.headers.get('retry-after');
    const retrySec = rawRetry && /^\d+$/.test(rawRetry.trim()) ? Number.parseInt(rawRetry.trim(), 10) : 0;
    const retryAfterMs = retrySec > 0 ? retrySec * 1000 : undefined;
    return { ok: res.ok, status: res.status, text, finalUrl: res.url || url, retryAfterMs };
  } finally {
    clearTimeout(timeout);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
