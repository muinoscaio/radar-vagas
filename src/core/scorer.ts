import crypto from 'node:crypto';
import type { RawJob, SearchConfig, WorkMode } from './types.js';
import { detectWorkMode, normalizeText } from './text.js';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TERM_SYNONYMS: Record<string, string[]> = {
  'full stack': ['fullstack', 'full-stack'],
  fullstack: ['full stack', 'full-stack'],
  'full-stack': ['full stack', 'fullstack'],
  'front end': ['frontend', 'front-end'],
  frontend: ['front end', 'front-end'],
  'front-end': ['front end', 'frontend'],
  'back end': ['backend', 'back-end'],
  backend: ['back end', 'back-end'],
  'back-end': ['back end', 'backend'],
  'node.js': ['nodejs', 'node'],
  nodejs: ['node.js', 'node'],
  'react.js': ['reactjs', 'react'],
  reactjs: ['react.js', 'react'],
  react: ['react.js', 'reactjs'],
  'next.js': ['nextjs'],
  nextjs: ['next.js'],
  'vue.js': ['vuejs'],
  vuejs: ['vue.js'],
  junior: ['jr', 'jr.'],
  jr: ['junior'],
  pleno: ['mid-level', 'mid level'],
  senior: ['sr', 'sr.'],
  'c#': ['csharp'],
  csharp: ['c#'],
  '.net': ['dotnet'],
  dotnet: ['.net'],
};

function matchesExactTerm(haystackNormalized: string, term: string): boolean {
  if (!term) return false;
  // Require a non-alphanumeric boundary before terms starting with a word char or dot (prevents ".net" matching "rh@empresa.net")
  const needsLeadingBoundary = /^[a-z0-9.]/.test(term);
  const endsWord = /[a-z0-9]$/.test(term);
  const pattern = `${needsLeadingBoundary ? '(?:^|[^a-z0-9])' : ''}${escapeRegex(term)}${
    endsWord ? '(?:$|[^a-z0-9])' : ''
  }`;
  return new RegExp(pattern, 'i').test(haystackNormalized);
}

export function matchesTerm(haystackNormalized: string, rawTerm: string): boolean {
  const term = normalizeText(rawTerm);
  if (!term) return false;
  if (matchesExactTerm(haystackNormalized, term)) return true;
  const aliases = TERM_SYNONYMS[term];
  if (!aliases) return false;
  return aliases.some((alias) => matchesExactTerm(haystackNormalized, alias));
}

export interface ScoreResult {
  score: number;
  matchedKeywords: string[];
  excludedMatches: string[];
  workMode: WorkMode;
  accepted: boolean;
}

export function scoreJob(job: RawJob, config: SearchConfig): ScoreResult {
  const titleNorm = normalizeText(job.title);
  const locationNorm = normalizeText(job.location);
  const tagsNorm = normalizeText((job.tags ?? []).join(' '));
  const descNorm = normalizeText(job.description ?? '');
  const combinedNorm = `${titleNorm} ${tagsNorm} ${locationNorm} ${descNorm}`;

  const workMode = job.workMode && job.workMode !== 'unknown'
    ? job.workMode
    : detectWorkMode(job.location, job.title, job.description ?? '');

  const keywords = config.keywords.map((k) => k.trim()).filter(Boolean);
  const excludeKeywords = config.excludeKeywords.map((k) => k.trim()).filter(Boolean);

  const headerNorm = `${titleNorm} ${tagsNorm}`;
  const excludedMatches = excludeKeywords.filter((term) => matchesTerm(headerNorm, term));
  if (excludedMatches.length > 0) {
    return { score: 0, matchedKeywords: [], excludedMatches, workMode, accepted: false };
  }
  const descExcludedHits = excludeKeywords.filter((term) => matchesTerm(descNorm, term));

  // Work mode filter: if user selected specific modes, reject explicitly conflicting known modes
  if (config.workModes.length > 0 && workMode !== 'unknown' && !config.workModes.includes(workMode)) {
    return { score: 0, matchedKeywords: [], excludedMatches: [], workMode, accepted: false };
  }

  const matchedKeywords: string[] = [];
  let points = 0;

  if (keywords.length === 0) {
    points = 60;
  } else {
    let titleHits = 0;
    let bodyHits = 0;

    for (const kw of keywords) {
      if (matchesTerm(titleNorm, kw) || matchesTerm(tagsNorm, kw)) {
        matchedKeywords.push(kw);
        titleHits += 1;
      } else if (matchesTerm(descNorm, kw)) {
        matchedKeywords.push(kw);
        bodyHits += 1;
      }
    }

    const totalHits = titleHits + bodyHits;
    if (totalHits === 0) {
      return { score: 0, matchedKeywords: [], excludedMatches: [], workMode, accepted: false };
    }

    // Saturating relevance curve so matching 2-3 core skills from a list of 6 still scores high
    const denominator = Math.min(keywords.length, 4);
    const weightedHits = titleHits * 1.35 + bodyHits * 0.9;
    points = Math.min(82, Math.round((weightedHits / denominator) * 72) + 12);
  }

  // Penalize description-only exclude hits gently instead of hard-dropping good jobs
  if (descExcludedHits.length > 0) {
    points -= Math.min(25, descExcludedHits.length * 15);
  }

  // Location affinity bonus & foreign-restricted penalty
  const targetLocation = normalizeText(config.location);
  if (targetLocation) {
    const locTokens = targetLocation
      .split(/[,;/|-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    const expandedLocTokens = [...new Set(locTokens.flatMap((t) => (t === 'brasil' ? ['brasil', 'brazil'] : [t])))];
    const locSample = `${locationNorm} ${descNorm.slice(0, 600)}`;
    const locationHit = expandedLocTokens.some((tok) => matchesTerm(locSample, tok));
    const isLatamOrGlobal = /\b(brasil|brazil|latam|latin america|america latina|worldwide|global|anywhere)\b/.test(
      locSample
    );
    const targetsBrazil = expandedLocTokens.some((t) =>
      /^(brasil|brazil|curitiba|sao paulo|rio de janeiro|belo horizonte|porto alegre|florianopolis|parana|minas gerais|bahia|ceara|pernambuco|goias|distrito federal|brasilia)$/.test(
        t
      )
    );
    const locHitInLocation = expandedLocTokens.some((tok) => matchesTerm(locationNorm, tok));
    const locIsBrazilOrGlobal = /\b(brasil|brazil|latam|latin america|america latina|worldwide|global|anywhere)\b/.test(
      locationNorm
    );
    const looksForeignOnly =
      targetsBrazil &&
      !locHitInLocation &&
      !locIsBrazilOrGlobal &&
      /\b(united states|usa|us|u\.s\.|estados unidos|canada|germany|alemanha|india|united kingdom|uk|france|spain|netherlands|poland|australia|emea|europe|new york|california|san francisco|texas|nashville|london|berlin)\b/.test(
        locationNorm
      );

    if (looksForeignOnly) {
      points -= 25;
    } else if (locationHit) {
      points += 10;
    } else if (workMode === 'remote' && isLatamOrGlobal) {
      points += 8;
    }
  }

  if (config.workModes.includes(workMode)) {
    points += 8;
  }

  const score = Math.max(0, Math.min(100, points));
  const accepted = score >= (config.minScore ?? 15);
  return { score, matchedKeywords, excludedMatches, workMode, accepted };
}

export function normalizeUrlForDedupe(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    // LinkedIn job URLs have unique numeric IDs in /jobs/view/...-1234567890
    if (u.hostname.includes('linkedin.com')) {
      const idMatch = u.pathname.match(/(\d{7,})/);
      if (idMatch?.[1]) return `linkedin:${idMatch[1]}`;
    }
    const cleanPath = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.toLowerCase()}${cleanPath}`;
  } catch {
    return normalizeText(rawUrl);
  }
}

export function buildDedupeKey(url: string, company: string, title: string): string {
  const normUrl = normalizeUrlForDedupe(url);
  if (normUrl.startsWith('linkedin:')) return normUrl;
  const sig = `${normalizeText(company)}|${normalizeText(title)}`;
  if (sig.length > 4) {
    return `${normUrl.split('/')[0] || 'web'}::${sig}`;
  }
  return normUrl;
}

export function makeJobId(dedupeKey: string): string {
  return crypto.createHash('sha1').update(dedupeKey).digest('hex').slice(0, 12);
}
