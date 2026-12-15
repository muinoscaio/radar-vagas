import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { JobItem, JobStatus, SearchConfig, SourceConfig, SourceType, UserProfile, WorkMode } from './core/types.js';
import { JsonStore, jobsToCsv } from './core/store.js';
import { buildDedupeKey, makeJobId, scoreJob } from './core/scorer.js';
import { detectWorkMode, extractContactEmail, httpFetch, sanitizeHttpUrl, stripHtml } from './core/text.js';
import { runCrawl } from './connectors/index.js';
import { buildLinkedInSearchUrl, fetchLinkedInJobDetails } from './connectors/linkedin.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const VALID_STATUSES = new Set<JobStatus>(['new', 'saved', 'applied', 'interview', 'rejected', 'ignored']);
const VALID_WORK_MODES = new Set<WorkMode>(['remote', 'hybrid', 'onsite', 'unknown']);
const VALID_SOURCE_TYPES = new Set<SourceType>([
  'linkedin',
  'greenhouse',
  'lever',
  'ashby',
  'remotive',
  'jobicy',
  'himalayas',
  'remoteok',
  'arbeitnow',
  'custom-url',
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function loadDotEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1_000_000) throw new Error('Payload muito grande.');
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
}

function serveStatic(reqPath: string, res: http.ServerResponse): void {
  const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relPath);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(resolved).pipe(res);
}

function parseStringList(input: unknown): string[] {
  if (Array.isArray(input)) {
    return [...new Set(input.map((v) => String(v).trim()).filter(Boolean))];
  }
  if (typeof input === 'string') {
    return [
      ...new Set(
        input
          .split(/[,;\n]+/)
          .map((v) => v.trim())
          .filter(Boolean)
      ),
    ];
  }
  return [];
}

function buildStatePayload(store: JsonStore) {
  const state = store.load();
  return {
    ...state,
    helpers: {
      linkedInSearchUrl: buildLinkedInSearchUrl(state.search),
      linkedInEasyApplyUrl: buildLinkedInSearchUrl(state.search, { easyApplyOnly: true }),
    },
  };
}

function isAllowedLocalOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

export function createServer(store = new JsonStore()): http.Server {
  let crawlInFlight = false;

  return http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    try {
      if (
        pathname.startsWith('/api/') &&
        method !== 'GET' &&
        method !== 'HEAD' &&
        !isAllowedLocalOrigin(req.headers.origin)
      ) {
        sendJson(res, 403, { error: 'Origem externa bloqueada por segurança (apenas acesso local).' });
        return;
      }
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/state' && method === 'GET') {
        sendJson(res, 200, buildStatePayload(store));
        return;
      }

      if (pathname === '/api/search' && method === 'PUT') {
        const body = await readJsonBody(req);
        const state = store.load();
        const workModesRaw = Array.isArray(body.workModes)
          ? body.workModes.map(String).filter((m): m is WorkMode => VALID_WORK_MODES.has(m as WorkMode))
          : state.search.workModes;

        const timeRangeRaw = String(body.linkedinTimeRange ?? state.search.linkedinTimeRange);
        const linkedinTimeRange: SearchConfig['linkedinTimeRange'] =
          timeRangeRaw === 'r86400' || timeRangeRaw === 'r604800' || timeRangeRaw === 'r2592000'
            ? timeRangeRaw
            : '';

        const minScoreNum = Number(body.minScore);
        state.search = {
          keywords: body.keywords !== undefined ? parseStringList(body.keywords) : state.search.keywords,
          excludeKeywords:
            body.excludeKeywords !== undefined
              ? parseStringList(body.excludeKeywords)
              : state.search.excludeKeywords,
          location: body.location !== undefined ? String(body.location).trim() : state.search.location,
          workModes: workModesRaw.length > 0 ? workModesRaw : ['remote', 'hybrid', 'onsite'],
          linkedinTimeRange,
          minScore: Number.isFinite(minScoreNum) ? Math.max(0, Math.min(100, Math.round(minScoreNum))) : state.search.minScore,
        };

        // Re-score existing jobs so the score badges reflect the new keywords immediately
        state.jobs = state.jobs.map((job) => {
          const scored = scoreJob(job, state.search);
          return {
            ...job,
            score: scored.score > 0 ? scored.score : job.sourceType === 'linkedin' && !job.detailsLoaded ? 45 : 0,
            matchedKeywords: scored.matchedKeywords,
            excludedMatches: scored.excludedMatches,
          };
        });

        store.save(state);
        sendJson(res, 200, buildStatePayload(store));
        return;
      }

      if (pathname === '/api/profile' && method === 'PUT') {
        const body = await readJsonBody(req);
        const state = store.load();
        const next: UserProfile = {
          name: String(body.name ?? state.profile.name).trim(),
          role: String(body.role ?? state.profile.role).trim(),
          email: String(body.email ?? state.profile.email).trim(),
          phone: String(body.phone ?? state.profile.phone ?? '').trim(),
          portfolioUrl: String(body.portfolioUrl ?? state.profile.portfolioUrl).trim(),
          linkedinUrl: String(body.linkedinUrl ?? state.profile.linkedinUrl).trim(),
          pitchTemplate: String(body.pitchTemplate ?? state.profile.pitchTemplate),
        };
        state.profile = next;
        store.save(state);
        sendJson(res, 200, buildStatePayload(store));
        return;
      }

      if (pathname === '/api/sources' && method === 'POST') {
        const body = await readJsonBody(req);
        const type = String(body.type || '').trim() as SourceType;
        const label = String(body.label || '').trim();
        const target = String(body.target || '').trim();
        const note = String(body.note || '').trim();

        if (!VALID_SOURCE_TYPES.has(type)) {
          sendJson(res, 400, { error: 'Tipo de fonte inválido.' });
          return;
        }
        if (!label || !target) {
          sendJson(res, 400, { error: 'Informe um nome e o alvo (URL, slug da empresa ou busca).' });
          return;
        }
        if (type === 'custom-url' && !sanitizeHttpUrl(target)) {
          sendJson(res, 400, { error: 'URL inválida. Comece com https:// ou http://.' });
          return;
        }

        const state = store.load();
        const created: SourceConfig = {
          id: `${type}-${crypto.randomBytes(4).toString('hex')}`,
          type,
          label,
          enabled: body.enabled !== false,
          target,
          note: note || undefined,
        };
        state.sources.push(created);
        store.save(state);
        sendJson(res, 201, { source: created, state: buildStatePayload(store) });
        return;
      }

      const sourceMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
      if (sourceMatch) {
        const id = decodeURIComponent(sourceMatch[1]);
        const state = store.load();
        const idx = state.sources.findIndex((s) => s.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Fonte não encontrada.' });
          return;
        }

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const cur = state.sources[idx];
          state.sources[idx] = {
            ...cur,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : cur.enabled,
            label: typeof body.label === 'string' && body.label.trim() ? body.label.trim() : cur.label,
            target: typeof body.target === 'string' && body.target.trim() ? body.target.trim() : cur.target,
            note: typeof body.note === 'string' ? body.note.trim() : cur.note,
          };
          store.save(state);
          sendJson(res, 200, buildStatePayload(store));
          return;
        }

        if (method === 'DELETE') {
          state.sources.splice(idx, 1);
          store.save(state);
          sendJson(res, 200, buildStatePayload(store));
          return;
        }
      }

      if (pathname === '/api/crawl' && method === 'POST') {
        if (crawlInFlight) {
          sendJson(res, 409, { error: 'Já existe uma busca em andamento. Aguarde concluir.' });
          return;
        }
        crawlInFlight = true;
        try {
          const snapshot = store.load();
          const { jobs: crawledJobs, report } = await runCrawl(snapshot);

          // Reload fresh state so concurrent status/note/manual-job edits made during the crawl are preserved
          const latest = store.load();
          const latestByDedupe = new Map<string, JobItem>();
          for (const existing of latest.jobs) {
            latestByDedupe.set(existing.dedupeKey, existing);
          }

          const mergedByDedupe = new Map<string, JobItem>();
          for (const crawled of crawledJobs) {
            const live = latestByDedupe.get(crawled.dedupeKey);
            if (live) {
              mergedByDedupe.set(crawled.dedupeKey, {
                ...crawled,
                status: live.status,
                notes: live.notes,
                contactEmail: live.contactEmail || crawled.contactEmail,
                applyUrl: live.applyUrl || crawled.applyUrl,
                appliedAt: live.appliedAt || crawled.appliedAt,
                description: live.description || crawled.description,
                detailsLoaded: live.detailsLoaded || crawled.detailsLoaded,
                updatedAt: live.updatedAt > crawled.updatedAt ? live.updatedAt : crawled.updatedAt,
              });
            } else {
              mergedByDedupe.set(crawled.dedupeKey, crawled);
            }
          }
          for (const existing of latest.jobs) {
            if (!mergedByDedupe.has(existing.dedupeKey)) {
              mergedByDedupe.set(existing.dedupeKey, existing);
            }
          }

          latest.jobs = [...mergedByDedupe.values()].sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            return b.foundAt.localeCompare(a.foundAt);
          });
          latest.lastRun = report;
          store.save(latest);
          sendJson(res, 200, { report, state: buildStatePayload(store) });
        } finally {
          crawlInFlight = false;
        }
        return;
      }

      if (pathname === '/api/jobs' && method === 'POST') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const company = String(body.company || '').trim();
        const url = sanitizeHttpUrl(String(body.url || ''));
        if (!title || !url) {
          sendJson(res, 400, { error: 'Informe pelo menos o título da vaga e um link válido (http/https).' });
          return;
        }

        const state = store.load();
        const now = new Date().toISOString();
        const location = String(body.location || '').trim();
        const description = String(body.description || '').trim();
        const rawMode = String(body.workMode || 'unknown') as WorkMode;
        const workMode = VALID_WORK_MODES.has(rawMode) && rawMode !== 'unknown'
          ? rawMode
          : detectWorkMode(location, title, description);
        const contactEmail = String(body.contactEmail || '').trim() || extractContactEmail(description);
        const dedupeKey = buildDedupeKey(url, company || 'Manual', title);
        const scored = scoreJob({ title, company: company || 'Manual', location, workMode, url, description }, state.search);

        const newJob: JobItem = {
          id: makeJobId(dedupeKey),
          dedupeKey,
          title,
          company: company || 'Vaga manual',
          location,
          workMode,
          sourceId: 'manual',
          sourceType: 'custom-url',
          sourceLabel: 'Adicionada manualmente',
          url,
          applyUrl: sanitizeHttpUrl(String(body.applyUrl || '')) || url,
          contactEmail,
          salary: String(body.salary || '').trim(),
          publishedAt: now.slice(0, 10),
          description,
          tags: ['Manual'],
          matchedKeywords: scored.matchedKeywords,
          excludedMatches: [],
          score: scored.score || 70,
          status: VALID_STATUSES.has(body.status as JobStatus) ? (body.status as JobStatus) : 'saved',
          notes: String(body.notes || '').trim(),
          appliedAt: body.status === 'applied' ? now : '',
          foundAt: now,
          updatedAt: now,
          detailsLoaded: description.length > 0,
        };

        const idx = state.jobs.findIndex((j) => j.dedupeKey === dedupeKey);
        if (idx >= 0) state.jobs[idx] = { ...state.jobs[idx], ...newJob };
        else state.jobs.unshift(newJob);

        store.save(state);
        sendJson(res, 201, { job: newJob, state: buildStatePayload(store) });
        return;
      }

      if (pathname === '/api/jobs/clear-new' && method === 'POST') {
        const state = store.load();
        state.jobs = state.jobs.filter((j) => j.status !== 'new' && j.status !== 'ignored');
        store.save(state);
        sendJson(res, 200, buildStatePayload(store));
        return;
      }

      const detailsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/details$/);
      if (detailsMatch && method === 'POST') {
        const id = decodeURIComponent(detailsMatch[1]);
        const state = store.load();
        const idx = state.jobs.findIndex((j) => j.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Vaga não encontrada.' });
          return;
        }
        const job = state.jobs[idx];

        let details: { description: string; contactEmail: string; applyUrl?: string; workMode?: WorkMode };
        if (job.sourceType === 'linkedin' || job.url.includes('linkedin.com')) {
          details = await fetchLinkedInJobDetails(job.url);
        } else {
          const fetched = await httpFetch(job.url, { timeoutMs: 15000 });
          if (!fetched.ok) throw new Error(`HTTP ${fetched.status} ao carregar página.`);
          const text = stripHtml(fetched.text).slice(0, 7000);
          details = {
            description: text,
            contactEmail: extractContactEmail(text || fetched.text),
            workMode: detectWorkMode(job.location, job.title, text),
          };
        }

        // Reload fresh state after network I/O so concurrent edits (status/notes) are not overwritten
        const freshState = store.load();
        const freshIdx = freshState.jobs.findIndex((j) => j.id === id);
        if (freshIdx === -1) {
          sendJson(res, 404, { error: 'Vaga não encontrada.' });
          return;
        }
        const liveJob = freshState.jobs[freshIdx];
        const mergedDesc = details.description || liveJob.description;
        const resolvedWorkMode = detectWorkMode(liveJob.location, liveJob.title, mergedDesc);
        const scored = scoreJob(
          { ...liveJob, description: mergedDesc, workMode: resolvedWorkMode !== 'unknown' ? resolvedWorkMode : liveJob.workMode },
          freshState.search
        );
        freshState.jobs[freshIdx] = {
          ...liveJob,
          description: mergedDesc,
          contactEmail: liveJob.contactEmail || details.contactEmail || '',
          applyUrl: details.applyUrl || liveJob.applyUrl,
          workMode: resolvedWorkMode !== 'unknown' ? resolvedWorkMode : liveJob.workMode,
          matchedKeywords: scored.matchedKeywords.length > 0 ? scored.matchedKeywords : liveJob.matchedKeywords,
          score: scored.score > 0 ? scored.score : liveJob.score,
          detailsLoaded: true,
          updatedAt: new Date().toISOString(),
        };
        store.save(freshState);
        sendJson(res, 200, { job: freshState.jobs[freshIdx], state: buildStatePayload(store) });
        return;
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (jobMatch) {
        const id = decodeURIComponent(jobMatch[1]);
        const state = store.load();
        const idx = state.jobs.findIndex((j) => j.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: 'Vaga não encontrada.' });
          return;
        }

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const cur = state.jobs[idx];
          const nextStatus =
            typeof body.status === 'string' && VALID_STATUSES.has(body.status as JobStatus)
              ? (body.status as JobStatus)
              : cur.status;
          const now = new Date().toISOString();

          state.jobs[idx] = {
            ...cur,
            status: nextStatus,
            notes: typeof body.notes === 'string' ? body.notes : cur.notes,
            contactEmail: typeof body.contactEmail === 'string' ? body.contactEmail.trim() : cur.contactEmail,
            applyUrl:
              typeof body.applyUrl === 'string' && body.applyUrl.trim()
                ? sanitizeHttpUrl(body.applyUrl) || cur.applyUrl
                : cur.applyUrl,
            appliedAt:
              nextStatus === 'applied' && !cur.appliedAt
                ? now
                : nextStatus !== 'applied' && body.clearAppliedAt
                  ? ''
                  : cur.appliedAt,
            updatedAt: now,
          };
          store.save(state);
          sendJson(res, 200, { job: state.jobs[idx], state: buildStatePayload(store) });
          return;
        }

        if (method === 'DELETE') {
          state.jobs.splice(idx, 1);
          store.save(state);
          sendJson(res, 200, buildStatePayload(store));
          return;
        }
      }

      if (pathname === '/api/export.csv' && method === 'GET') {
        const state = store.load();
        const csv = jobsToCsv(state.jobs);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="radar-vagas-${new Date().toISOString().slice(0, 10)}.csv"`,
        });
        res.end(csv);
        return;
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        serveStatic(pathname, res);
        return;
      }

      sendJson(res, 404, { error: 'Rota não encontrada.' });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Erro interno.' });
    }
  });
}

// Start server only when executed directly (so tests can import createServer cleanly)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  loadDotEnv();
  const port = Number(process.env.PORT || 3333);
  const host = process.env.HOST || '127.0.0.1';
  const store = new JsonStore(process.env.DATA_FILE || undefined);
  const server = createServer(store);
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  Erro: a porta ${port} já está em uso.\n  Tente rodar em outra porta: PORT=${port + 1} npm start\n`);
      process.exit(1);
    }
    throw err;
  });
  server.listen(port, host, () => {
    console.log(`\n  Radar de Vagas rodando em http://${host}:${port}\n  Dados salvos localmente em ./data/state.json (ignorado pelo Git)\n`);
  });
}
