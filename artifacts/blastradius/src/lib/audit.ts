import type { Audit, RunStep } from '@workspace/api-client-react';

export type Lane = 'Page' | 'Server' | 'Database' | 'Outside Service';
export const LANES: Lane[] = ['Page', 'Server', 'Database', 'Outside Service'];

export const STEP_DEFS: { n: number; name: string; from: Lane; to: Lane }[] = [
  { n: 1, name: 'Validate Input', from: 'Page', to: 'Server' },
  { n: 2, name: 'Create Audit Run', from: 'Server', to: 'Database' },
  { n: 3, name: 'Fetch Manifest & Diff', from: 'Server', to: 'Outside Service' },
  { n: 4, name: 'Scan Vulnerabilities', from: 'Server', to: 'Outside Service' },
  { n: 5, name: 'Score Blast Radius', from: 'Server', to: 'Server' },
  { n: 6, name: 'Save Report & Steps', from: 'Server', to: 'Database' },
  { n: 7, name: 'Render & Enable Replay', from: 'Server', to: 'Page' },
];

export const TERMINAL = ['succeeded', 'recovered', 'failed'];
export const isTerminal = (a?: Audit | null) => !!a && TERMINAL.includes(a.status);

export function stepFor(audit: Audit | undefined | null, n: number): RunStep | undefined {
  return audit?.steps?.find((s) => s.step_number === n);
}

export function fmtMs(ms?: number | null) {
  if (ms == null || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
}

export const STATUS_VAR: Record<string, string> = {
  pending: '--muted-foreground',
  running: '--run',
  succeeded: '--ok',
  recovered: '--warn',
  failed: '--fail',
};

const SEV_ORDER = ['critical', 'high', 'moderate', 'medium', 'low', 'info'];
export const sevRank = (s: string) => {
  const i = SEV_ORDER.indexOf(s.toLowerCase());
  return i === -1 ? 99 : i;
};
export function sevVar(s: string) {
  const r = sevRank(s);
  if (r <= 0) return '--fail';
  if (r === 1) return '--primary';
  if (r <= 3) return '--warn';
  if (r === 4) return '--run';
  return '--muted-foreground';
}

const SENSITIVE = /token|authorization|secret|password|cookie|api[_-]?key/i;
export function redact(v: unknown, key = ''): unknown {
  if (SENSITIVE.test(key)) return '[redacted]';
  if (Array.isArray(v)) return v.map((x) => redact(x));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redact(x, k)]));
  }
  return v;
}

/* Browser-owned history: only audit ids live here. Never tokens. */
const HIST_KEY = 'blastradius.history.v1';
const SAMPLE_KEY = 'blastradius.sampleRuns.v1';
function read<T>(k: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export const getHistoryIds = () => read<string[]>(HIST_KEY, []);
export function rememberAudit(id: string) {
  const ids = [id, ...getHistoryIds().filter((x) => x !== id)].slice(0, 100);
  localStorage.setItem(HIST_KEY, JSON.stringify(ids));
  return ids;
}
export function forgetAudit(id: string) {
  const ids = getHistoryIds().filter((x) => x !== id);
  localStorage.setItem(HIST_KEY, JSON.stringify(ids));
  return ids;
}
export const getSampleRuns = () => read<Record<string, string>>(SAMPLE_KEY, {});
export function rememberSampleRun(sampleId: string, auditId: string) {
  const m = { ...getSampleRuns(), [sampleId]: auditId };
  localStorage.setItem(SAMPLE_KEY, JSON.stringify(m));
  return m;
}

export function errMessage(e: unknown): string {
  if (!e) return 'Unknown error';
  const anyE = e as { data?: { error?: string; message?: string }; message?: string; status?: number };
  return anyE.data?.error || anyE.data?.message || anyE.message || String(e);
}
