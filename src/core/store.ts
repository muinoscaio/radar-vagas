import fs from 'node:fs';
import path from 'node:path';
import type { AppState, JobItem } from './types.js';
import { createDefaultState } from './defaults.js';
import { looksLikeHtml, stripHtml } from './text.js';

export class JsonStore {
  private readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath || path.resolve(process.cwd(), 'data', 'state.json');
  }

  load(): AppState {
    if (!fs.existsSync(this.filePath)) {
      const initial = createDefaultState();
      this.save(initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<AppState>;
      const fallback = createDefaultState();
      return {
        version: parsed.version ?? fallback.version,
        search: { ...fallback.search, ...(parsed.search || {}) },
        profile: { ...fallback.profile, ...(parsed.profile || {}) },
        sources: Array.isArray(parsed.sources) && parsed.sources.length > 0 ? parsed.sources : fallback.sources,
        jobs: Array.isArray(parsed.jobs)
          ? parsed.jobs.map((j) =>
              j && typeof j.description === 'string' && looksLikeHtml(j.description)
                ? { ...j, description: stripHtml(j.description) }
                : j
            )
          : [],
        lastRun: parsed.lastRun ?? null,
      };
    } catch {
      if (fs.existsSync(this.filePath)) {
        const backupPath = `${this.filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        try {
          fs.renameSync(this.filePath, backupPath);
          console.warn(`state.json corrompido preservado em ${backupPath}`);
        } catch {
          // ignore backup rename errors
        }
      }
      const initial = createDefaultState();
      this.save(initial);
      return initial;
    }
  }

  save(state: AppState): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }
}

function csvCell(value: string | number | undefined): string {
  const s = String(value ?? '').replace(/\r?\n/g, ' ');
  return `"${s.replace(/"/g, '""')}"`;
}

export function jobsToCsv(jobs: JobItem[]): string {
  const headers = [
    'Status',
    'Score',
    'Vaga',
    'Empresa',
    'Local',
    'Modalidade',
    'Fonte',
    'Email Contato',
    'Salário',
    'Link',
    'Candidatar-se',
    'Palavras encontradas',
    'Anotações',
    'Enviada em',
    'Encontrada em',
  ];

  const rows = jobs.map((j) =>
    [
      j.status,
      j.score,
      j.title,
      j.company,
      j.location,
      j.workMode,
      j.sourceLabel,
      j.contactEmail,
      j.salary,
      j.url,
      j.applyUrl,
      j.matchedKeywords.join('; '),
      j.notes,
      j.appliedAt,
      j.foundAt,
    ]
      .map(csvCell)
      .join(',')
  );

  // UTF-8 BOM so Excel opens PT-BR characters properly
  return '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\n');
}
