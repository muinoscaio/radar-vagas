export type WorkMode = 'remote' | 'hybrid' | 'onsite' | 'unknown';

export type JobStatus =
  | 'new'
  | 'saved'
  | 'applied'
  | 'interview'
  | 'rejected'
  | 'ignored';

export type SourceType =
  | 'linkedin'
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'remotive'
  | 'jobicy'
  | 'himalayas'
  | 'remoteok'
  | 'arbeitnow'
  | 'custom-url';

export interface SourceConfig {
  id: string;
  type: SourceType;
  label: string;
  enabled: boolean;
  /**
   * - linkedin: query extra opcional (deixe vazio para usar suas palavras-chave)
   * - greenhouse / lever / ashby: slug da empresa (ex.: "ebanx", "gympass", "savvy")
   * - remotive / jobicy / himalayas / remoteok / arbeitnow: URL pública da API
   * - custom-url: URL de página de carreiras, vaga ou feed RSS/Atom
   */
  target: string;
  note?: string;
}

export interface SearchConfig {
  keywords: string[];
  excludeKeywords: string[];
  location: string;
  workModes: WorkMode[];
  linkedinTimeRange: '' | 'r86400' | 'r604800' | 'r2592000';
  minScore: number;
}

export interface UserProfile {
  name: string;
  role: string;
  email: string;
  phone: string;
  portfolioUrl: string;
  linkedinUrl: string;
  pitchTemplate: string;
}

export interface RawJob {
  title: string;
  company: string;
  location: string;
  workMode?: WorkMode;
  url: string;
  applyUrl?: string;
  contactEmail?: string;
  salary?: string;
  publishedAt?: string;
  description?: string;
  tags?: string[];
  detailsLoaded?: boolean;
}

export interface JobItem {
  id: string;
  dedupeKey: string;
  title: string;
  company: string;
  location: string;
  workMode: WorkMode;
  sourceId: string;
  sourceType: SourceType;
  sourceLabel: string;
  url: string;
  applyUrl: string;
  contactEmail: string;
  salary: string;
  publishedAt: string;
  description: string;
  tags: string[];
  matchedKeywords: string[];
  excludedMatches: string[];
  score: number;
  status: JobStatus;
  notes: string;
  appliedAt: string;
  foundAt: string;
  updatedAt: string;
  detailsLoaded: boolean;
}

export interface CrawlSourceReport {
  sourceId: string;
  sourceLabel: string;
  sourceType: SourceType;
  ok: boolean;
  found: number;
  kept: number;
  durationMs: number;
  error?: string;
  searchUrl?: string;
}

export interface CrawlRunReport {
  ranAt: string;
  totalFound: number;
  totalKept: number;
  newAdded: number;
  updated: number;
  sources: CrawlSourceReport[];
}

export interface AppState {
  version: number;
  search: SearchConfig;
  profile: UserProfile;
  sources: SourceConfig[];
  jobs: JobItem[];
  lastRun: CrawlRunReport | null;
}
