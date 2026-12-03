import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAuditQueryKey,
  getGetSummaryQueryKey,
  useUpdateChecklistItem,
  type Audit,
} from '@workspace/api-client-react';
import { AlertTriangle, Check, ExternalLink, Link2, ShieldAlert } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { errMessage, fmtMs, sevRank, sevVar, STATUS_VAR } from '@/lib/audit';

export function ScoreDial({ score, status }: { score: number; status: string }) {
  const clamped = Math.max(0, Math.min(100, score));
  const v = clamped >= 70 ? '--fail' : clamped >= 40 ? '--primary' : clamped >= 15 ? '--warn' : '--ok';
  return (
    <div className="relative h-32 w-32 shrink-0" data-testid="dial-score">
      <svg viewBox="0 0 120 120" className="h-full w-full">
        {[56, 44, 32, 20].map((r, i) => (
          <circle key={r} cx="60" cy="60" r={r} fill="none" stroke="hsl(var(--foreground))" strokeOpacity={0.08 + i * 0.02} strokeDasharray={i % 2 ? '2 4' : undefined} />
        ))}
        <circle
          cx="60" cy="60" r="56" fill="none" stroke={`hsl(var(${v}))`} strokeWidth="5" strokeLinecap="round"
          strokeDasharray={`${(clamped / 100) * 351.9} 351.9`} transform="rotate(-90 60 60)"
          style={{ transition: 'stroke-dasharray .8s cubic-bezier(.2,.7,.2,1)' }}
        />
        <circle cx="60" cy="60" r={6 + (clamped / 100) * 14} fill={`hsl(var(${v}) / .18)`} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-4xl font-extrabold tabular-nums leading-none" style={{ color: `hsl(var(${v}))` }} data-testid="text-blast-score">
          {status === 'running' ? '··' : Math.round(score)}
        </span>
        <span className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">blast / 100</span>
      </div>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const label = status === 'recovered' ? 'Recovered · partial data' : status === 'failed' ? 'Failed' : status === 'running' ? 'Running' : 'Succeeded';
  return (
    <span
      data-testid={`status-audit-${status}`}
      className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
      style={{ color: `hsl(var(${STATUS_VAR[status] ?? '--muted-foreground'}))`, background: `hsl(var(${STATUS_VAR[status] ?? '--muted-foreground'}) / .12)` }}
    >
      {label}
    </span>
  );
}

export function Report({ audit }: { audit: Audit }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const update = useUpdateChecklistItem();
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const findings = audit.findings_json.slice().sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  const coverage = findings.filter((f) => f.type === 'coverage');
  const rest = findings.filter((f) => f.type !== 'coverage');
  const done = audit.checklist.filter((c) => c.is_completed).length;

  const toggle = async (itemId: string, next: boolean) => {
    setBusy(itemId);
    try {
      const item = await update.mutateAsync({ id: audit.id, itemId, data: { is_completed: next } });
      qc.setQueryData<Audit>(getGetAuditQueryKey(audit.id), (old) =>
        old ? { ...old, checklist: old.checklist.map((c) => (c.id === item.id ? item : c)) } : old,
      );
      qc.invalidateQueries({ queryKey: getGetSummaryQueryKey() });
    } catch (e) {
      toast({ title: 'Checklist not saved', description: errMessage(e), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  const share = async () => {
    const url = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/?audit=${audit.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ title: 'Copy failed', description: url });
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-lg border bg-card p-4 br-rise" data-testid="panel-report-head">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <ScoreDial score={audit.blast_score} status={audit.status} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={audit.status} />
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{audit.source_type}</span>
              {audit.failure_mode && audit.failure_mode !== 'none' && (
                <span className="font-mono text-[10px] uppercase tracking-wider text-[hsl(var(--warn))]">failure lab: {audit.failure_mode}</span>
              )}
            </div>
            <h1 className="mt-1 break-all font-display text-2xl font-extrabold leading-tight" data-testid="text-target-name">{audit.target_name}</h1>
            <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-xs sm:grid-cols-4">
              <Stat k="duration" v={fmtMs(audit.total_duration_ms)} />
              <Stat k="packages" v={String(audit.package_count)} />
              <Stat k="findings" v={String(audit.findings_json.length)} />
              <Stat k="checklist" v={`${done}/${audit.checklist.length}`} />
            </dl>
            {audit.coverage && <p className="mt-2 text-xs text-muted-foreground" data-testid="text-coverage">Coverage: {audit.coverage}</p>}
            {audit.error && (
              <p className="mt-2 rounded border border-[hsl(var(--fail)/.3)] bg-[hsl(var(--fail)/.06)] px-2 py-1 text-xs text-[hsl(var(--fail))]" data-testid="text-audit-error">{audit.error}</p>
            )}
          </div>
          <button type="button" data-testid="button-share" onClick={share} className="inline-flex items-center gap-1.5 self-start rounded-md border px-2.5 py-1.5 text-xs font-medium hover:border-foreground">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy share link'}
          </button>
        </div>
        <p className="mt-3 border-t pt-2 text-[11px] text-muted-foreground">
          Share links are unguessable but not private: anyone holding this URL can read the report and tick its checklist. Tokens are never part of it.
        </p>
      </section>

      {coverage.length > 0 && (
        <section className="rounded-lg border border-[hsl(var(--warn)/.45)] bg-[hsl(var(--warn)/.07)] p-3" data-testid="panel-coverage">
          <div className="flex items-center gap-2 font-display text-sm font-bold text-[hsl(var(--warn))]">
            <AlertTriangle className="h-4 w-4" /> Coverage gaps — what this audit could not see
          </div>
          <ul className="mt-1.5 space-y-1 text-sm">
            {coverage.map((f) => (
              <li key={f.id} data-testid={`text-coverage-${f.id}`}><span className="font-medium">{f.title}.</span> <span className="text-muted-foreground">{f.description}</span></li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <section className="rounded-lg border bg-card" data-testid="panel-findings">
          <header className="flex items-center gap-2 border-b px-4 py-2.5">
            <ShieldAlert className="h-4 w-4 text-primary" />
            <h2 className="font-display text-base font-bold">Findings</h2>
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">{rest.length}</span>
          </header>
          {rest.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              {audit.status === 'running' ? 'Scanning. Findings appear when the run finishes.' : 'No vulnerabilities, unpinned packages, or risky files were found in what was scanned. Check coverage before treating this as clean.'}
            </p>
          ) : (
            <ul className="divide-y">
              {rest.map((f) => (
                <li key={f.id} className="flex gap-3 px-4 py-3" data-testid={`row-finding-${f.id}`}>
                  <span className="mt-0.5 w-[74px] shrink-0 rounded-sm py-0.5 text-center font-mono text-[10px] font-bold uppercase" style={{ color: `hsl(var(${sevVar(f.severity)}))`, background: `hsl(var(${sevVar(f.severity)}) / .12)` }}>
                    {f.severity}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{f.title}</div>
                    <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[11px] text-muted-foreground">
                      <span>{f.type.replace('_', ' ')}</span>
                      {f.package_name && <span>{f.package_name}{f.version ? `@${f.version}` : ''}</span>}
                      {f.advisory_id && <span>{f.advisory_id}</span>}
                    </div>
                    <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{f.description}</p>
                    {f.url && (
                      <a href={f.url} target="_blank" rel="noreferrer noopener" data-testid={`link-advisory-${f.id}`} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline">
                        Advisory <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border bg-card self-start" data-testid="panel-checklist">
          <header className="border-b px-4 py-2.5">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-bold">Review checklist</h2>
              <span className="ml-auto font-mono text-[11px] text-muted-foreground">{done}/{audit.checklist.length}</span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full origin-left bg-accent transition-transform duration-500" style={{ transform: `scaleX(${audit.checklist.length ? done / audit.checklist.length : 0})` }} />
            </div>
          </header>
          {audit.checklist.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">No review actions generated{audit.status === 'running' ? ' yet' : ''}.</p>
          ) : (
            <ul className="p-2">
              {audit.checklist.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    data-testid={`checkbox-item-${c.id}`}
                    disabled={busy === c.id}
                    onClick={() => toggle(c.id, !c.is_completed)}
                    className="flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition hover:bg-muted/60 disabled:opacity-60"
                  >
                    <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border transition-all ${c.is_completed ? 'border-accent bg-accent text-accent-foreground scale-100' : 'border-input'} ${busy === c.id ? 'br-pulse' : ''}`}>
                      {c.is_completed && <Check className="h-3 w-3" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0">
                      <span className={`text-sm ${c.is_completed ? 'text-muted-foreground line-through decoration-1' : ''}`}>{c.title}</span>
                      <span className="block font-mono text-[10px] uppercase" style={{ color: `hsl(var(${sevVar(c.severity)}))` }}>{c.severity}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[9px] uppercase tracking-widest text-muted-foreground">{k}</dt>
      <dd className="font-bold tabular-nums">{v}</dd>
    </div>
  );
}
