import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
  createAudit,
  getAudit,
  getGetAuditQueryKey,
  getGetSamplesQueryKey,
  getGetSummaryQueryKey,
  getListAuditsQueryKey,
  useCreateAudit,
  useGetAudit,
  useGetSamples,
  useGetSummary,
  useHealthCheck,
  useListAudits,
  type Audit,
  type AuditInput,
  type AuditInputFailureMode,
  type AuditInputManifestType,
  type Sample,
} from '@workspace/api-client-react';
import { ArrowRight, FileCode2, GitPullRequest, KeyRound, Loader2, Lock, Plus, RotateCw, X, Zap } from 'lucide-react';
import { Swimlane } from '@/components/swimlane';
import { Report, StatusPill } from '@/components/report';
import { useAuditStream } from '@/hooks/use-audit-stream';
import { errMessage, fmtMs, forgetAudit, getHistoryIds, getSampleRuns, isTerminal, rememberAudit, rememberSampleRun } from '@/lib/audit';

const FAILURES: { v: AuditInputFailureMode; label: string; hint: string }[] = [
  { v: 'none', label: 'None', hint: 'Real run, no injected fault' },
  { v: 'github429', label: 'Simulate GitHub 429', hint: 'GitHub rate-limits the fetch' },
  { v: 'osvTimeout', label: 'Simulate OSV Timeout', hint: 'Vulnerability DB times out' },
  { v: 'private404', label: 'Simulate Private 404', hint: 'Repo looks private / missing' },
];

export default function Workbench() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const auditId = useMemo(() => new URLSearchParams(search).get('audit'), [search]);

  // Form state — survives every error. Token lives only in memory.
  const [mode, setMode] = useState<'github' | 'manifest'>('github');
  const [url, setUrl] = useState('');
  const [manifest, setManifest] = useState('');
  const [manifestType, setManifestType] = useState<AuditInputManifestType>('package.json');
  const [changed, setChanged] = useState('');
  const [token, setToken] = useState('');
  const [failure, setFailure] = useState<AuditInputFailureMode>('none');
  const [formError, setFormError] = useState<string | null>(null);
  const [runningSample, setRunningSample] = useState<string | null>(null);
  const [historyIds, setHistoryIds] = useState<string[]>(() => getHistoryIds());
  const [sampleRuns, setSampleRuns] = useState<Record<string, string>>(() => getSampleRuns());
  const tokenRef = useRef<HTMLInputElement>(null);

  const create = useCreateAudit();
  const health = useHealthCheck({ query: { queryKey: ['/api/healthz'], refetchInterval: 15000, retry: false } });
  const samples = useGetSamples({ query: { queryKey: getGetSamplesQueryKey() } });
  const summary = useGetSummary({ query: { queryKey: getGetSummaryQueryKey() } });
  const list = useListAudits({ query: { queryKey: getListAuditsQueryKey(), refetchInterval: 15000 } });

  const auditQ = useGetAudit(auditId ?? '', {
    query: {
      enabled: !!auditId,
      queryKey: getGetAuditQueryKey(auditId ?? ''),
      refetchInterval: (q) => (q.state.data && !isTerminal(q.state.data as Audit) ? 1500 : 5000),
    },
  });
  const audit = auditQ.data;
  const stream = useAuditStream(auditId, !!audit && !isTerminal(audit));

  useEffect(() => {
    if (audit?.id) setHistoryIds(rememberAudit(audit.id));
  }, [audit?.id]);

  const prevStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevStatus.current === 'running' && audit && isTerminal(audit)) {
      qc.invalidateQueries({ queryKey: getListAuditsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetSummaryQueryKey() });
    }
    prevStatus.current = audit?.status;
  }, [audit, qc]);

  // Shared reports are not part of browser-owned server history. Fetch remembered
  // capability IDs individually so an opened shared report survives reloads.
  const missingIds = historyIds.slice(0, 50).filter((id) => !list.data?.some((a) => a.id === id));
  const remembered = useQueries({ queries: missingIds.map((id) => ({
    queryKey: getGetAuditQueryKey(id), queryFn: () => getAudit(id),
    enabled: !!list.data, staleTime: 15000, retry: false,
  })) });
  const history = (() => {
    const all = list.data ?? [];
    const byId = new Map(all.map((a) => [a.id, a]));
    for (const query of remembered) if (query.data) byId.set(query.data.id, query.data);
    if (audit) byId.set(audit.id, audit);
    return historyIds.map((id) => byId.get(id)).filter(Boolean) as Audit[];
  })();

  const [submitting, setSubmitting] = useState(false);
  const start = async (input: AuditInput, sampleId?: string) => {
    setFormError(null);
    setSubmitting(true);
    if (sampleId) setRunningSample(sampleId);
    try {
      // A token must never sit in the React Query mutation cache: send it with a direct call.
      const created = input.token ? await createAudit(input) : await create.mutateAsync({ data: input });
      qc.setQueryData(getGetAuditQueryKey(created.id), created);
      setHistoryIds(rememberAudit(created.id));
      if (sampleId) setSampleRuns(rememberSampleRun(sampleId, created.id));
      qc.invalidateQueries({ queryKey: getListAuditsQueryKey() });
      qc.invalidateQueries({ queryKey: getGetSummaryQueryKey() });
      navigate(`/?audit=${created.id}`);
    } catch (e) {
      setFormError(errMessage(e));
    } finally {
      input.token = undefined;
      create.reset();
      setSubmitting(false);
      setRunningSample(null);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input: AuditInput = { source_type: mode, failure_mode: failure };
    if (mode === 'github') {
      if (!/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+/.test(url.trim())) {
        setFormError('Enter a GitHub repository or pull request URL, e.g. https://github.com/owner/repo/pull/42');
        return;
      }
      input.url = url.trim();
      if (token.trim()) input.token = token.trim();
    } else {
      if (!manifest.trim()) {
        setFormError(`Paste the contents of a ${manifestType} file.`);
        return;
      }
      input.manifest = manifest;
      input.manifest_type = manifestType;
    }
    if (changed.trim()) input.changed_files = changed;
    setToken(''); // cleared on every submission, success or failure
    void start(input);
  };

  const runSample = (sample: Sample) => {
    const input = { ...sample.input, failure_mode: failure };
    setMode(input.source_type);
    if (input.url) setUrl(input.url);
    if (input.manifest) setManifest(input.manifest);
    if (input.manifest_type) setManifestType(input.manifest_type);
    setChanged(input.changed_files ?? '');
    setToken('');
    void start(input, sample.id);
  };

  const needsAccess = !!audit && audit.status === 'failed' && (audit.failure_mode === 'private404' || /404|not found|private/i.test(audit.error ?? ''));

  const healthy = health.data?.status && !health.isError;

  return (
    <div className="min-h-[100dvh]">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex max-w-[1500px] items-center gap-3 px-4 py-2.5">
          <button type="button" data-testid="link-home" onClick={() => navigate('/')} className="flex items-center gap-2">
            <Logo />
            <span className="font-display text-lg font-extrabold tracking-tight">BlastRadius</span>
          </button>
          <span className="hidden font-mono text-[10px] uppercase tracking-widest text-muted-foreground sm:inline">pre-merge security workbench</span>
          <div className="ml-auto flex items-center gap-4">
            <dl className="hidden items-center gap-4 font-mono text-[11px] lg:flex" data-testid="panel-summary">
              {summary.isLoading ? <span className="h-3 w-56 animate-pulse rounded bg-muted" /> : summary.data ? (
                <>
                  <SummaryStat k="audits" v={summary.data.total_audits} />
                  <SummaryStat k="findings" v={summary.data.total_findings} />
                  <SummaryStat k="items done" v={summary.data.completed_items} />
                  <SummaryStat k="avg run" v={fmtMs(summary.data.average_duration_ms)} />
                </>
              ) : <span className="text-muted-foreground">summary unavailable</span>}
            </dl>
            <span data-testid="status-health" className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: `hsl(var(${health.isLoading ? '--muted-foreground' : healthy ? '--ok' : '--fail'}))` }} />
              {health.isLoading ? 'checking' : healthy ? 'api online' : 'api offline'}
            </span>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1500px] gap-4 px-4 py-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="space-y-4 lg:sticky lg:top-[60px] lg:max-h-[calc(100dvh-76px)] lg:overflow-y-auto lg:pb-4">
          <form onSubmit={submit} className="rounded-lg border bg-card p-3" data-testid="form-audit">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold">New audit</h2>
              {auditId && (
                <button type="button" data-testid="button-new-audit" onClick={() => navigate('/')} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                  <Plus className="h-3 w-3" /> clear view
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-2 rounded-md border p-0.5">
              {([['github', 'GitHub URL', GitPullRequest], ['manifest', 'Paste manifest', FileCode2]] as const).map(([v, label, Icon]) => (
                <button key={v} type="button" data-testid={`tab-mode-${v}`} onClick={() => setMode(v)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${mode === v ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>

            {mode === 'github' ? (
              <div className="mt-3 space-y-2.5">
                <Field label="Repository or PR URL">
                  <input data-testid="input-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repo/pull/42" className={inputCls} />
                </Field>
                <Field label="Access token (optional)" hint="Sent once with this request, then wiped from the field. Never stored, logged, or saved in the browser.">
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input ref={tokenRef} data-testid="input-token" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_… for private repos" className={`${inputCls} pl-7`} />
                  </div>
                </Field>
              </div>
            ) : (
              <div className="mt-3 space-y-2.5">
                <div className="flex gap-1">
                  {(['package.json', 'requirements.txt'] as const).map((t) => (
                    <button key={t} type="button" data-testid={`button-manifest-${t}`} onClick={() => setManifestType(t)}
                      className={`rounded border px-2 py-1 font-mono text-[11px] ${manifestType === t ? 'border-foreground bg-foreground/5' : 'text-muted-foreground'}`}>{t}</button>
                  ))}
                </div>
                <textarea data-testid="input-manifest" value={manifest} onChange={(e) => setManifest(e.target.value)} rows={8} spellCheck={false}
                  placeholder={manifestType === 'package.json' ? '{\n  "dependencies": {\n    "lodash": "4.17.15"\n  }\n}' : 'django==3.2.0\nrequests>=2.0'}
                  className={`${inputCls} font-mono text-[12px] leading-relaxed`} />
              </div>
            )}

            <div className="mt-2.5">
              <Field label="Changed paths (optional)" hint="One per line. Flags auth/, migrations/, .env and lockfiles.">
                <textarea data-testid="input-changed-files" value={changed} onChange={(e) => setChanged(e.target.value)} rows={2} spellCheck={false} placeholder="auth/session.ts" className={`${inputCls} font-mono text-[12px]`} />
              </Field>
            </div>

            <fieldset className="mt-3 rounded-md border border-dashed p-2">
              <legend className="px-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Failure lab</legend>
              <div className="grid grid-cols-2 gap-1">
                {FAILURES.map((f) => (
                  <button key={f.v} type="button" title={f.hint} data-testid={`button-failure-${f.v}`} onClick={() => setFailure(f.v)}
                    className={`rounded px-2 py-1 text-left font-mono text-[11px] transition ${failure === f.v ? (f.v === 'none' ? 'bg-accent text-accent-foreground' : 'bg-[hsl(var(--warn))] text-white') : 'hover:bg-muted'}`}>
                    {f.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 px-1 text-[11px] text-muted-foreground">{FAILURES.find((f) => f.v === failure)?.hint}</p>
            </fieldset>

            {formError && (
              <div className="mt-3 rounded-md border border-[hsl(var(--fail)/.35)] bg-[hsl(var(--fail)/.06)] p-2 text-xs text-[hsl(var(--fail))]" data-testid="text-form-error" role="alert">
                {formError}
                <span className="mt-0.5 block text-muted-foreground">Your input is kept. Re-enter the token if one is needed.</span>
              </div>
            )}

            <button type="submit" data-testid="button-run-audit" disabled={submitting || audit?.status === 'running'}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition active:scale-[.98] disabled:opacity-60">
              {submitting && !runningSample ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              Run audit
            </button>
          </form>

          <SamplesPanel samples={samples.data} loading={samples.isLoading} error={samples.isError} onRetry={() => samples.refetch()}
            running={runningSample} disabled={submitting || audit?.status === 'running'} sampleRuns={sampleRuns} audits={list.data ?? []}
            onRun={runSample} />

          <section className="rounded-lg border bg-card" data-testid="panel-history">
            <header className="flex items-center border-b px-3 py-2">
              <h2 className="font-display text-sm font-bold">This browser's audits</h2>
              <span className="ml-auto font-mono text-[10px] text-muted-foreground">{history.length}</span>
            </header>
            {list.isLoading ? (
              <div className="space-y-2 p-3">{[0, 1, 2].map((i) => <div key={i} className="h-9 animate-pulse rounded bg-muted" />)}</div>
            ) : list.isError ? (
              <div className="p-3 text-xs text-[hsl(var(--fail))]">History failed to load. <button type="button" data-testid="button-retry-history" className="underline" onClick={() => list.refetch()}>Retry</button></div>
            ) : history.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">Runs you start or open here are listed by id in this browser only.</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto p-1">
                {history.map((a) => (
                  <li key={a.id} className="group flex items-center">
                    <button type="button" data-testid={`button-history-${a.id}`} onClick={() => navigate(`/?audit=${a.id}`)}
                      className={`min-w-0 flex-1 rounded px-2 py-1.5 text-left transition hover:bg-muted ${a.id === auditId ? 'bg-muted' : ''}`}>
                      <div className="truncate text-[13px] font-medium">{a.target_name}</div>
                      <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
                        <StatusPill status={a.status} />
                        <span>{fmtMs(a.total_duration_ms)}</span>
                        <span>score {Math.round(a.blast_score)}</span>
                      </div>
                    </button>
                    <button type="button" aria-label="Forget in this browser" data-testid={`button-forget-${a.id}`} onClick={() => setHistoryIds(forgetAudit(a.id))}
                      className="p-1 text-muted-foreground opacity-0 transition group-hover:opacity-100 hover:text-foreground">
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>

        <main className="min-w-0 space-y-4">
          {needsAccess && (
            <section className="rounded-lg border-2 border-[hsl(var(--warn))] bg-[hsl(var(--warn)/.08)] p-4 br-rise" data-testid="panel-needs-access">
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 h-5 w-5 text-[hsl(var(--warn))]" />
                <div className="flex-1">
                  <h3 className="font-display text-base font-bold">GitHub returned 404 — private or missing repository</h3>
                  <p className="text-sm text-muted-foreground">Provide a read-only token for one retry, or paste the manifest instead. Your URL and changed paths stay as they are.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" data-testid="button-provide-token" onClick={() => { setMode('github'); setFailure('none'); setTimeout(() => tokenRef.current?.focus(), 30); }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs font-semibold text-background"><KeyRound className="h-3.5 w-3.5" /> Add token and retry</button>
                    <button type="button" data-testid="button-switch-paste" onClick={() => { setMode('manifest'); setFailure('none'); }}
                      className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold"><FileCode2 className="h-3.5 w-3.5" /> Paste manifest instead</button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {auditId && auditQ.isError && !audit ? (
            <section className="rounded-lg border bg-card p-6" data-testid="panel-audit-error">
              <h2 className="font-display text-xl font-bold">This audit could not be loaded</h2>
              <p className="mt-1 text-sm text-muted-foreground">{errMessage(auditQ.error)}. The link may be wrong or the server unreachable.</p>
              <div className="mt-3 flex gap-2">
                <button type="button" data-testid="button-retry-audit" onClick={() => auditQ.refetch()} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold"><RotateCw className="h-3.5 w-3.5" /> Retry</button>
                <button type="button" data-testid="button-back-workbench" onClick={() => navigate('/')} className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">Back to workbench</button>
              </div>
            </section>
          ) : (
            <Swimlane audit={audit} streamState={stream.state} loading={auditQ.isLoading} />
          )}

          {audit ? <Report audit={audit} /> : auditId && auditQ.isLoading ? (
            <div className="space-y-3">
              <div className="h-40 animate-pulse rounded-lg bg-muted" />
              <div className="h-64 animate-pulse rounded-lg bg-muted" />
            </div>
          ) : !auditId ? (
            <EmptyState samples={samples.data} running={runningSample} disabled={submitting}
              onRun={runSample} />
          ) : null}
        </main>
      </div>
    </div>
  );
}

const inputCls = 'w-full rounded-md border border-input bg-background/60 px-2.5 py-1.5 text-sm outline-none transition placeholder:text-muted-foreground/60 focus:border-primary focus:ring-2 focus:ring-primary/15';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

function SummaryStat({ k, v }: { k: string; v: string | number }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-[9px] uppercase tracking-widest text-muted-foreground">{k}</dt>
      <dd className="font-bold tabular-nums">{v}</dd>
    </div>
  );
}

function SamplesPanel({ samples, loading, error, onRetry, running, disabled, sampleRuns, audits, onRun }: {
  samples?: Sample[]; loading: boolean; error: boolean; onRetry: () => void; running: string | null; disabled: boolean;
  sampleRuns: Record<string, string>; audits: Audit[]; onRun: (s: Sample) => void;
}) {
  const byId = new Map(audits.map((a) => [a.id, a]));
  return (
    <section className="rounded-lg border bg-card" data-testid="panel-samples">
      <header className="border-b px-3 py-2">
        <h2 className="font-display text-sm font-bold">One-click samples</h2>
        <p className="text-[11px] text-muted-foreground">Real runs against live services. Last measured time shown side by side.</p>
      </header>
      {loading ? (
        <div className="space-y-2 p-3">{[0, 1].map((i) => <div key={i} className="h-14 animate-pulse rounded bg-muted" />)}</div>
      ) : error ? (
        <div className="p-3 text-xs text-[hsl(var(--fail))]">Samples failed to load. <button type="button" data-testid="button-retry-samples" className="underline" onClick={onRetry}>Retry</button></div>
      ) : (
        <ul className="divide-y">
          {(samples ?? []).map((s) => {
            const last = sampleRuns[s.id] ? byId.get(sampleRuns[s.id]) : undefined;
            return (
              <li key={s.id} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{s.name}</div>
                  <div className="font-mono text-[10px] text-muted-foreground" data-testid={`text-sample-timing-${s.id}`}>
                    {last ? `last run ${fmtMs(last.total_duration_ms)} · ${last.status}` : 'not run in this browser yet'}
                  </div>
                </div>
                <button type="button" data-testid={`button-sample-${s.id}`} disabled={disabled} onClick={() => onRun(s)}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition hover:border-primary hover:text-primary disabled:opacity-50">
                  {running === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowRight className="h-3 w-3" />} Run
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function EmptyState({ samples, running, disabled, onRun }: { samples?: Sample[]; running: string | null; disabled: boolean; onRun: (s: Sample) => void }) {
  return (
    <section className="relative overflow-hidden rounded-lg border bg-card p-6 md:p-8" data-testid="panel-empty">
      <svg aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-[420px] w-[420px] opacity-[.5]" viewBox="0 0 200 200">
        {[90, 70, 50, 30].map((r, i) => <circle key={r} cx="100" cy="100" r={r} fill="none" stroke="hsl(var(--primary))" strokeOpacity={0.1 + i * 0.07} strokeDasharray={i % 2 ? '3 5' : undefined} />)}
        <circle cx="100" cy="100" r="6" fill="hsl(var(--primary))" />
      </svg>
      <div className="relative max-w-xl">
        <p className="font-mono text-[10px] uppercase tracking-[.25em] text-primary">no audit loaded</p>
        <h1 className="mt-2 font-display text-3xl font-extrabold leading-[1.05] md:text-4xl">Know what a merge can break before it lands.</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          Point BlastRadius at a GitHub repo or pull request, or paste a package.json or requirements.txt. Every operation above runs for real — validation, fetch, OSV scan, scoring, save — with its own timing and metadata. Anything it can't verify becomes a checklist item, not a silent pass.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {(samples ?? []).map((s) => (
            <button key={s.id} type="button" data-testid={`button-empty-sample-${s.id}`} disabled={disabled} onClick={() => onRun(s)}
              className="group inline-flex items-center gap-2 rounded-md border bg-background/70 px-3 py-2 text-left text-sm transition hover:-translate-y-0.5 hover:border-primary disabled:opacity-50">
              <span>
                <span className="block font-medium">{s.name}</span>
                <span className="block max-w-[260px] truncate text-[11px] text-muted-foreground">{s.description}</span>
              </span>
              {running === s.id ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <ArrowRight className="h-4 w-4 text-primary transition-transform group-hover:translate-x-0.5" />}
            </button>
          ))}
        </div>
        <p className="mt-5 text-[11px] text-muted-foreground">No account. History is kept as a list of audit ids in this browser. Each report has a share URL anyone holding it can open.</p>
      </div>
    </section>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden>
      <circle cx="12" cy="12" r="10.5" fill="none" stroke="hsl(var(--foreground))" strokeWidth="1.2" strokeDasharray="2 2.4" />
      <circle cx="12" cy="12" r="6.5" fill="none" stroke="hsl(var(--primary))" strokeWidth="1.6" />
      <circle cx="12" cy="12" r="2.6" fill="hsl(var(--primary))" />
    </svg>
  );
}
