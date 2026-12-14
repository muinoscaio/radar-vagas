import type {
  AppState,
  CrawlRunReport,
  CrawlSourceReport,
  JobItem,
  RawJob,
  SearchConfig,
  SourceConfig,
} from '../core/types.js';
import { buildDedupeKey, makeJobId, scoreJob } from '../core/scorer.js';
import { extractContactEmail, sanitizeHttpUrl } from '../core/text.js';
import { fetchAshbySource, fetchGreenhouseSource, fetchLeverSource } from './ats.js';
import {
  fetchArbeitnowSource,
  fetchHimalayasSource,
  fetchJobicySource,
  fetchRemoteOkSource,
  fetchRemotiveSource,
} from './boards.js';
import { fetchCustomUrlSource } from './customUrl.js';
import { fetchLinkedInSource } from './linkedin.js';

async function runSingleSource(
  source: SourceConfig,
  config: SearchConfig
): Promise<{ jobs: RawJob[]; searchUrl?: string }> {
  switch (source.type) {
    case 'linkedin':
      return fetchLinkedInSource(source, config);
    case 'greenhouse':
      return fetchGreenhouseSource(source);
    case 'lever':
      return fetchLeverSource(source);
    case 'ashby':
      return fetchAshbySource(source);
    case 'remotive':
      return fetchRemotiveSource(source, config);
    case 'jobicy':
      return fetchJobicySource(source);
    case 'himalayas':
      return fetchHimalayasSource(source);
    case 'remoteok':
      return fetchRemoteOkSource(source);
    case 'arbeitnow':
      return fetchArbeitnowSource(source);
    case 'custom-url':
      return fetchCustomUrlSource(source);
    default:
      return { jobs: [] };
  }
}

export async function runCrawl(state: AppState): Promise<{
  jobs: JobItem[];
  report: CrawlRunReport;
}> {
  const enabledSources = state.sources.filter((s) => s.enabled);
  const existingByDedupe = new Map<string, JobItem>();
  for (const job of state.jobs) {
    existingByDedupe.set(job.dedupeKey, job);
  }

  const now = new Date().toISOString();
  const sourceReports: CrawlSourceReport[] = [];
  let totalFound = 0;
  let totalKept = 0;
  let newAdded = 0;
  let updated = 0;

  // Run sources in small batches (max 3 concurrent) to be polite with external servers
  const batchSize = 3;
  for (let i = 0; i < enabledSources.length; i += batchSize) {
    const batch = enabledSources.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map(async (source) => {
        const started = Date.now();
        try {
          const { jobs: rawJobs, searchUrl } = await runSingleSource(source, state.search);
          let keptCount = 0;

          for (const raw of rawJobs) {
            const url = sanitizeHttpUrl(raw.url);
            if (!url || !raw.title.trim()) continue;

            const scored = scoreJob(raw, state.search);
            // LinkedIn cards often don't include full description yet; keep if title didn't hit exclude
            // and either score passed OR LinkedIn already matched the search query with 0 exclusions
            const isLinkedInCard = source.type === 'linkedin' && !raw.detailsLoaded;
            const keep =
              scored.excludedMatches.length === 0 &&
              (scored.accepted ||
                (isLinkedInCard &&
                  (state.search.workModes.length === 0 ||
                    scored.workMode === 'unknown' ||
                    state.search.workModes.includes(scored.workMode))));

            if (!keep) continue;
            keptCount += 1;

            const finalScore =
              scored.score > 0 ? scored.score : isLinkedInCard ? 45 : scored.score;
            const dedupeKey = buildDedupeKey(url, raw.company, raw.title);
            const prev = existingByDedupe.get(dedupeKey);
            const applyUrl = sanitizeHttpUrl(raw.applyUrl || '') || url;
            const contactEmail =
              raw.contactEmail || extractContactEmail(raw.description || '') || prev?.contactEmail || '';

            if (prev) {
              existingByDedupe.set(dedupeKey, {
                ...prev,
                title: raw.title || prev.title,
                company: raw.company || prev.company,
                location: raw.location || prev.location,
                workMode: scored.workMode !== 'unknown' ? scored.workMode : prev.workMode,
                applyUrl: prev.applyUrl || applyUrl,
                contactEmail,
                salary: raw.salary || prev.salary,
                publishedAt: raw.publishedAt || prev.publishedAt,
                description: prev.description || raw.description || '',
                tags: [...new Set([...(prev.tags || []), ...(raw.tags || [])])].slice(0, 8),
                matchedKeywords:
                  scored.matchedKeywords.length > 0 ? scored.matchedKeywords : prev.matchedKeywords,
                score: Math.max(finalScore, prev.score),
                detailsLoaded: prev.detailsLoaded || Boolean(raw.detailsLoaded),
                updatedAt: now,
              });
              updated += 1;
            } else {
              existingByDedupe.set(dedupeKey, {
                id: makeJobId(dedupeKey),
                dedupeKey,
                title: raw.title.trim(),
                company: (raw.company || source.label).trim(),
                location: (raw.location || '').trim(),
                workMode: scored.workMode,
                sourceId: source.id,
                sourceType: source.type,
                sourceLabel: source.label,
                url,
                applyUrl,
                contactEmail,
                salary: (raw.salary || '').trim(),
                publishedAt: (raw.publishedAt || '').trim(),
                description: (raw.description || '').trim(),
                tags: (raw.tags || []).slice(0, 8),
                matchedKeywords: scored.matchedKeywords,
                excludedMatches: [],
                score: finalScore,
                status: 'new',
                notes: '',
                appliedAt: '',
                foundAt: now,
                updatedAt: now,
                detailsLoaded: Boolean(raw.detailsLoaded),
              });
              newAdded += 1;
            }
          }

          totalFound += rawJobs.length;
          totalKept += keptCount;

          return {
            sourceId: source.id,
            sourceLabel: source.label,
            sourceType: source.type,
            ok: true,
            found: rawJobs.length,
            kept: keptCount,
            durationMs: Date.now() - started,
            searchUrl,
          } satisfies CrawlSourceReport;
        } catch (err) {
          return {
            sourceId: source.id,
            sourceLabel: source.label,
            sourceType: source.type,
            ok: false,
            found: 0,
            kept: 0,
            durationMs: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
          } satisfies CrawlSourceReport;
        }
      })
    );

    sourceReports.push(...results);
  }

  const jobs = [...existingByDedupe.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.foundAt.localeCompare(a.foundAt);
  });

  const report: CrawlRunReport = {
    ranAt: now,
    totalFound,
    totalKept,
    newAdded,
    updated,
    sources: sourceReports,
  };

  return { jobs, report };
}
