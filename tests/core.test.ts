import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildLinkedInSearchUrl,
  fetchLinkedInJobDetails,
  parseLinkedInSearchHtml,
} from '../src/connectors/linkedin.js';
import { parseCustomHtml, parseRssOrAtom } from '../src/connectors/customUrl.js';
import { detectWorkMode, extractContactEmail, stripHtml } from '../src/core/text.js';
import { buildDedupeKey, matchesTerm, scoreJob } from '../src/core/scorer.js';
import { createDefaultState } from '../src/core/defaults.js';
import { JsonStore, jobsToCsv } from '../src/core/store.js';
import { createServer } from '../src/server.js';

describe('text & email helpers', () => {
  it('extracts recruiter email and ignores noreply/noise domains', () => {
    const text = 'Ignore noreply@empresa.com e logo@2x.png. Envie seu CV para vagas.tech@clinica-exemplo.com.br!';
    expect(extractContactEmail(text)).toBe('vagas.tech@clinica-exemplo.com.br');
  });

  it('detects work mode in Portuguese and English', () => {
    expect(detectWorkMode('Curitiba, PR (Híbrido)')).toBe('hybrid');
    expect(detectWorkMode('Brasil (Remoto)')).toBe('remote');
    expect(detectWorkMode('Curitiba, PR (Presencial)')).toBe('onsite');
    expect(detectWorkMode('São Paulo, SP', 'Dev Full Stack', 'Atuação 100% remota')).toBe('remote');
  });

  it('strips HTML cleanly preserving line breaks and unescaping Greenhouse-style encoded HTML', () => {
    const clean = stripHtml('<style>.x{}</style><h1>Vaga</h1><p>Node.js &amp; TypeScript</p><script>alert(1)</script>');
    expect(clean).toBe('Vaga\nNode.js & TypeScript');

    const encoded =
      '&lt;p&gt;&lt;strong&gt;GET TO KNOW US&lt;/strong&gt;&lt;/p&gt;' +
      '&lt;p&gt;Remote &amp;mdash; Brazil.&amp;nbsp;&lt;/p&gt;' +
      '&lt;ul&gt;&lt;li&gt;Node.js&lt;/li&gt;&lt;li&gt;React&lt;/li&gt;&lt;/ul&gt;';
    expect(stripHtml(encoded)).toBe('GET TO KNOW US\nRemote — Brazil.\n• Node.js\n• React');
  });
});

describe('scorer & keyword matching', () => {
  it('matches accented, symbol and common synonym terms accurately without email false positives', () => {
    expect(matchesTerm('desenvolvedor c# e .net senior', 'C#')).toBe(true);
    expect(matchesTerm('desenvolvedor c# e .net senior', '.NET')).toBe(true);
    expect(matchesTerm('envie seu cv para rh@empresa.net agora', '.NET')).toBe(false);
    expect(matchesTerm('vaga de estagio em ti', 'Estágio')).toBe(true);
    expect(matchesTerm('typescript e node.js', 'Java')).toBe(false);
    expect(matchesTerm('pessoa desenvolvedora fullstack jr com nodejs', 'Full Stack')).toBe(true);
    expect(matchesTerm('pessoa desenvolvedora fullstack jr com nodejs', 'Node.js')).toBe(true);
    expect(matchesTerm('pessoa desenvolvedora fullstack jr com nodejs', 'Junior')).toBe(true);
  });

  it('scores matching jobs high, filters title exclusions, and penalizes foreign-only jobs for Brazil', () => {
    const config = createDefaultState().search;
    config.keywords = ['Node.js', 'TypeScript', 'React'];
    config.excludeKeywords = ['Estágio', 'C#', 'Java'];
    config.location = 'Curitiba, PR';

    const good = scoreJob(
      {
        title: 'Desenvolvedor Full Stack Node.js / TypeScript',
        company: 'Acme',
        location: 'Curitiba, PR (Híbrido)',
        url: 'https://example.com/1',
        description: 'Experiência com React e PostgreSQL.',
      },
      config
    );
    expect(good.accepted).toBe(true);
    expect(good.score).toBeGreaterThanOrEqual(70);
    expect(good.matchedKeywords).toEqual(['Node.js', 'TypeScript', 'React']);

    const excluded = scoreJob(
      {
        title: 'Desenvolvedor C# e Node.js',
        company: 'Acme',
        location: 'Remoto',
        url: 'https://example.com/2',
      },
      config
    );
    expect(excluded.accepted).toBe(false);
    expect(excluded.excludedMatches).toContain('C#');

    // Description-only mention of excluded stack penalizes score instead of silently dropping
    const descOnlyMention = scoreJob(
      {
        title: 'Desenvolvedor Node.js e TypeScript',
        company: 'Acme',
        location: 'Curitiba, PR (Remoto)',
        url: 'https://example.com/3',
        description: 'React no frontend; diferencial já ter integrado com legado Java.',
      },
      config
    );
    expect(descOnlyMention.accepted).toBe(true);
    expect(descOnlyMention.score).toBeLessThan(good.score);

    // Foreign-only location penalized vs Brazilian match
    const brConfig = { ...config, location: 'Brasil' };
    const brJob = scoreJob(
      {
        title: 'Senior Full Stack Engineer (Node.js / TypeScript)',
        company: 'Acme BR',
        location: 'São Paulo, Brasil',
        url: 'https://example.com/4',
      },
      brConfig
    );
    const usJob = scoreJob(
      {
        title: 'Senior Full Stack Engineer (Node.js / TypeScript)',
        company: 'Acme US',
        location: 'New York, United States',
        url: 'https://example.com/5',
      },
      brConfig
    );
    expect(brJob.score).toBeGreaterThan(usJob.score + 20);
  });

  it('deduplicates LinkedIn URLs by job ID regardless of subdomain or slug', () => {
    const a = buildDedupeKey('https://br.linkedin.com/jobs/view/dev-node-4498602763?trk=abc', 'Acme', 'Dev Node');
    const b = buildDedupeKey('https://www.linkedin.com/jobs/view/4498602763/', 'Acme', 'Dev Node');
    expect(a).toBe('linkedin:4498602763');
    expect(a).toBe(b);
  });
});

describe('LinkedIn public HTML connector', () => {
  it('builds public search URL with OR keywords, Brazil normalization, work mode and time filter', () => {
    const config = createDefaultState().search;
    config.keywords = ['Node.js', 'Full Stack', 'Desenvolvedor I'];
    config.location = 'Brasil';
    config.workModes = ['remote', 'hybrid'];
    config.linkedinTimeRange = 'r604800';

    const url = new URL(buildLinkedInSearchUrl(config, { easyApplyOnly: true }));
    expect(url.searchParams.get('keywords')).toBe('Node.js OR "Full Stack" OR "Desenvolvedor I"');
    expect(url.searchParams.get('location')).toBe('Brazil');
    expect(url.searchParams.get('f_WT')).toBe('2,3');
    expect(url.searchParams.get('f_TPR')).toBe('r604800');
    expect(url.searchParams.get('f_AL')).toBe('true');
  });

  it('parses LinkedIn public job cards cleanly', () => {
    const sampleHtml = `
      <ul>
        <li>
          <div class="base-card relative w-full job-search-card">
            <a class="base-card__full-link" href="https://br.linkedin.com/jobs/view/dev-full-stack-at-acme-4499112233?position=1">
              <span>Dev Full Stack</span>
            </a>
            <h3 class="base-search-card__title">Desenvolvedor Full Stack (Node.js)</h3>
            <h4 class="base-search-card__subtitle"><a>Acme Tech</a></h4>
            <span class="job-search-card__location">Curitiba, PR (Presencial)</span>
            <time datetime="2026-12-10">há 3 dias</time>
          </div>
        </li>
      </ul>
    `;
    const parsed = parseLinkedInSearchHtml(sampleHtml);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe('Desenvolvedor Full Stack (Node.js)');
    expect(parsed[0].company).toBe('Acme Tech');
    expect(parsed[0].workMode).toBe('onsite');
    expect(parsed[0].url).toBe('https://www.linkedin.com/jobs/view/4499112233/');
  });

  it('retries LinkedIn job details automatically on HTTP 429 and falls back to guest endpoint', async () => {
    const calledUrls: string[] = [];
    const sampleHtml = `
      <div class="show-more-less-html__markup">
        <p>Buscamos dev Node.js e TypeScript (100% remoto). Contato: rh@empresa-teste.dev</p>
      </div>
    `;
    const details = await fetchLinkedInJobDetails('https://www.linkedin.com/jobs/view/4499112233/', {
      baseDelayMs: 0,
      wait: async () => {},
      fetcher: async (url) => {
        calledUrls.push(url);
        if (calledUrls.length === 1) {
          return { ok: false, status: 429, text: '', finalUrl: url };
        }
        return { ok: true, status: 200, text: sampleHtml.repeat(3), finalUrl: url };
      },
    });
    expect(calledUrls).toEqual([
      'https://www.linkedin.com/jobs/view/4499112233/',
      'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4499112233',
    ]);
    expect(details.description).toContain('Node.js e TypeScript');
    expect(details.contactEmail).toBe('rh@empresa-teste.dev');
    expect(details.workMode).toBe('remote');
  });
});

describe('Custom URL & RSS crawler', () => {
  it('extracts JobPosting from JSON-LD @graph', () => {
    const html = `
      <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [{
          "@type": "JobPosting",
          "title": "Engenheiro Full Stack TypeScript",
          "description": "<p>Stack: Node.js, React. Contato: recrutamento@acme.dev</p>",
          "hiringOrganization": { "name": "Acme Labs" },
          "jobLocationType": "TELECOMMUTE",
          "url": "https://acme.dev/jobs/123"
        }]
      }
      </script>
      </head><body></body></html>
    `;
    const jobs = parseCustomHtml(html, 'https://acme.dev/careers', 'Acme');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].company).toBe('Acme Labs');
    expect(jobs[0].workMode).toBe('remote');
    expect(jobs[0].contactEmail).toBe('recrutamento@acme.dev');
  });

  it('extracts items from RSS feeds', () => {
    const rss = `
      <rss version="2.0"><channel>
        <item>
          <title><![CDATA[Backend Node.js Remote]]></title>
          <link>https://jobs.acme.dev/node-1</link>
          <description>Envie CV para rh@acme.dev</description>
          <pubDate>Sun, 13 Dec 2026 12:00:00 GMT</pubDate>
        </item>
      </channel></rss>
    `;
    const jobs = parseRssOrAtom(rss, 'https://jobs.acme.dev/rss', 'Acme Feed');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe('Backend Node.js Remote');
    expect(jobs[0].contactEmail).toBe('rh@acme.dev');
  });
});

describe('Local HTTP API & persistence', () => {
  it('persists manual jobs, status updates, and exports CSV cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-vagas-test-'));
    const store = new JsonStore(path.join(tmpDir, 'state.json'));
    const server = createServer(store);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const stRes = await fetch(`${base}/api/state`);
      expect(stRes.status).toBe(200);
      const stData = (await stRes.json()) as { sources: unknown[] };
      expect(stData.sources.length).toBeGreaterThan(5);

      const addRes = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Full Stack Node.js',
          company: 'Startup Curitiba',
          location: 'Curitiba, PR (Híbrido)',
          url: 'https://startup.example.org/vagas/1',
          contactEmail: 'talentos@startup-curitiba.dev',
        }),
      });
      expect(addRes.status).toBe(201);
      const added = (await addRes.json()) as { job: { id: string; workMode: string } };
      expect(added.job.workMode).toBe('hybrid');

      const patchRes = await fetch(`${base}/api/jobs/${added.job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'applied', notes: 'CV enviado' }),
      });
      expect(patchRes.status).toBe(200);

      const profRes = await fetch(`${base}/api/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ana Dev',
          role: 'Full Stack Engineer',
          email: 'ana@exemplo.dev',
          phone: '+55 11 99999-0000',
          portfolioUrl: 'https://ana.dev',
          linkedinUrl: 'https://linkedin.com/in/anadev',
        }),
      });
      expect(profRes.status).toBe(200);
      const profData = (await profRes.json()) as { profile: { phone: string; portfolioUrl: string; linkedinUrl: string } };
      expect(profData.profile.phone).toBe('+55 11 99999-0000');
      expect(profData.profile.portfolioUrl).toBe('https://ana.dev');
      expect(profData.profile.linkedinUrl).toBe('https://linkedin.com/in/anadev');

      const csvRes = await fetch(`${base}/api/export.csv`);
      expect(csvRes.status).toBe(200);
      const csvText = await csvRes.text();
      expect(csvText).toContain('Startup Curitiba');
      expect(csvText).toContain('talentos@startup-curitiba.dev');
      expect(jobsToCsv(store.load().jobs)).toContain('CV enviado');

      // External Origin must be blocked on mutating API routes (local CSRF guard)
      const csrfRes = await fetch(`${base}/api/jobs/clear-new`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example.com' },
      });
      expect(csrfRes.status).toBe(403);
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('backs up corrupted state.json instead of silently wiping it', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-vagas-corrupt-'));
    const stateFile = path.join(tmpDir, 'state.json');
    try {
      fs.writeFileSync(stateFile, '{ broken json', 'utf-8');
      const store = new JsonStore(stateFile);
      const loaded = store.load();
      expect(loaded.sources.length).toBeGreaterThan(5);
      const files = fs.readdirSync(tmpDir);
      expect(files.some((f) => f.startsWith('state.json.corrupt-'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
