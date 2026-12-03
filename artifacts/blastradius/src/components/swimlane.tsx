import { useEffect, useRef, useState } from 'react';
import type { Audit, RunStep } from '@workspace/api-client-react';
import { Play, Square, Radio, History, X } from 'lucide-react';
import { LANES, STEP_DEFS, STATUS_VAR, fmtMs, isTerminal, redact, stepFor, type Lane } from '@/lib/audit';
import type { StreamState } from '@/hooks/use-audit-stream';

type ViewStatus = RunStep['status'] | 'replaying';

function StatusDot({ status }: { status: ViewStatus }) {
  const v = status === 'replaying' ? '--primary' : STATUS_VAR[status] ?? '--muted-foreground';
  return (
    <span className="relative inline-flex h-2 w-2">
      {(status === 'running' || status === 'replaying') && (
        <span className="absolute inset-0 rounded-full br-ring" style={{ background: `hsl(var(${v}))` }} />
      )}
      <span
        className={`relative h-2 w-2 rounded-full ${status === 'pending' ? 'border border-dashed' : ''}`}
        style={status === 'pending' ? { borderColor: `hsl(var(${v}))` } : { background: `hsl(var(${v}))` }}
      />
    </span>
  );
}

function StepBox({
  n, def, step, status, selected, onSelect, compact,
}: {
  n: number; def: (typeof STEP_DEFS)[number]; step?: RunStep; status: ViewStatus; selected: boolean; onSelect: () => void; compact?: boolean;
}) {
  const v = status === 'replaying' ? '--primary' : STATUS_VAR[status] ?? '--muted-foreground';
  const pending = status === 'pending';
  return (
    <button
      type="button"
      data-testid={`step-box-${n}`}
      onClick={onSelect}
      disabled={!step}
      className={`group relative w-full text-left rounded-md border bg-card px-2.5 py-2 transition-all duration-200 enabled:hover:-translate-y-0.5 enabled:hover:shadow-[0_6px_18px_-10px_hsl(var(--foreground)/.4)] disabled:cursor-default ${
        status === 'running' || status === 'replaying' ? 'br-sweep' : ''
      } ${pending ? 'border-dashed bg-card/50' : ''} ${selected ? 'ring-2 ring-offset-1 ring-offset-background' : ''}`}
      style={{
        borderLeft: `3px solid hsl(var(${v}))`,
        ...(selected ? ({ '--tw-ring-color': `hsl(var(${v}))` } as React.CSSProperties) : {}),
      }}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[10px] font-bold tabular-nums text-muted-foreground">{String(n).padStart(2, '0')}</span>
        <StatusDot status={status} />
        <span className="ml-auto font-mono text-[10px] tabular-nums" style={{ color: `hsl(var(${v}))` }} data-testid={`text-step-ms-${n}`}>
          {pending || status === 'replaying' ? (status === 'replaying' ? 'replay' : '—') : `${(step?.duration_ms ?? 0).toFixed(1)} ms`}
        </span>
      </div>
      <div className={`mt-1 font-medium leading-tight ${compact ? 'text-sm' : 'text-[12.5px]'}`}>{def.name}</div>
      <div className="font-mono text-[9.5px] uppercase tracking-wider text-muted-foreground mt-0.5">
        {def.from === def.to ? def.from : `${def.from} → ${def.to}`}
      </div>
      <div className="mt-1 text-[11px] leading-snug text-muted-foreground line-clamp-3" data-testid={`text-step-summary-${n}`}>
        {pending ? 'Waiting on earlier steps' : status === 'replaying' ? `Replaying ${fmtMs(step?.duration_ms)} recorded` : step?.summary || status}
      </div>
      <span className="mt-1 block font-mono text-[9px] uppercase tracking-wider" style={{ color: `hsl(var(${v}))` }}>{status}</span>
    </button>
  );
}

export function Swimlane({
  audit, streamState, loading,
}: { audit?: Audit | null; streamState: StreamState; loading?: boolean }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [replayIdx, setReplayIdx] = useState<number | null>(null);
  const [speed, setSpeed] = useState<0.5 | 1>(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    setReplayIdx(null);
    setSelected(null);
  }, [audit?.id]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const canReplay = !!audit && isTerminal(audit) && audit.steps.length > 0;
  const sorted = (audit?.steps ?? []).slice().sort((a, b) => a.step_number - b.step_number);

  const stopReplay = () => {
    if (timer.current) clearTimeout(timer.current);
    setReplayIdx(null);
  };
  const startReplay = () => {
    stopReplay();
    if (!sorted.length) return;
    const tick = (i: number) => {
      if (i >= sorted.length) {
        setReplayIdx(null);
        return;
      }
      setReplayIdx(i);
      // Persisted duration_ms only; zero-length steps still show for one frame.
      timer.current = setTimeout(() => tick(i + 1), Math.max(16, sorted[i].duration_ms / speed));
    };
    tick(0);
  };

  const statusOf = (n: number): ViewStatus => {
    const s = stepFor(audit, n);
    if (replayIdx !== null) {
      const pos = sorted.findIndex((x) => x.step_number === n);
      if (pos === -1 || pos > replayIdx) return 'pending';
      if (pos === replayIdx) return 'replaying';
      return s!.status;
    }
    return s?.status ?? 'pending';
  };

  const live = audit && !isTerminal(audit);
  const mode = replayIdx !== null ? 'replay' : live ? 'live' : audit ? 'record' : 'idle';
  const selStep = selected ? stepFor(audit, selected) : undefined;
  const selDef = selected ? STEP_DEFS[selected - 1] : undefined;
  const replayTotal = sorted.reduce((a, s) => a + s.duration_ms, 0);

  return (
    <section className="rounded-lg border bg-card/70 backdrop-blur-sm" data-testid="panel-swimlane">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <h2 className="font-display text-base font-bold">Audit trace</h2>
        <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">7 steps · 4 lanes</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {mode === 'live' && (
            <span data-testid="badge-live" className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider" style={{ color: 'hsl(var(--run))', borderColor: 'hsl(var(--run)/.4)' }}>
              <Radio className="h-3 w-3 br-pulse" /> Live SSE · {streamState}
            </span>
          )}
          {mode === 'replay' && (
            <span data-testid="badge-replay" className="inline-flex items-center gap-1.5 rounded-full bg-primary px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-primary-foreground">
              <History className="h-3 w-3" /> Replay {speed}x · recorded timings, not live
            </span>
          )}
          {mode === 'record' && (
            <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Persisted record</span>
          )}
          <div className="flex rounded-md border p-0.5" role="group" aria-label="Replay speed">
            {([0.5, 1] as const).map((s) => (
              <button
                key={s}
                type="button"
                disabled={replayIdx !== null}
                data-testid={`button-speed-${s}`}
                onClick={() => setSpeed(s)}
                className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${speed === s ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {s}x
              </button>
            ))}
          </div>
          {replayIdx === null ? (
            <button
              type="button"
              data-testid="button-replay"
              onClick={startReplay}
              disabled={!canReplay}
              title={canReplay ? `Replays ${fmtMs(replayTotal / speed)} of recorded step time` : 'Available once a run has finished'}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:border-foreground disabled:opacity-40"
            >
              <Play className="h-3 w-3" /> Replay last run
            </button>
          ) : (
            <button type="button" data-testid="button-stop-replay" onClick={stopReplay} className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium hover:border-foreground">
              <Square className="h-3 w-3" /> Stop
            </button>
          )}
        </div>
      </header>

      {/* Desktop: lane grid */}
      <div className="hidden md:block overflow-x-auto">
        <div className="grid min-w-[980px]" style={{ gridTemplateColumns: '112px repeat(7, minmax(0,1fr))' }}>
          {LANES.map((lane, li) => (
            <LaneRow key={lane} lane={lane} li={li}>
              {STEP_DEFS.map((def) => {
                const fromI = LANES.indexOf(def.from);
                const toI = LANES.indexOf(def.to);
                const lo = Math.min(fromI, toI), hi = Math.max(fromI, toI);
                const st = statusOf(def.n);
                const v = st === 'replaying' ? '--primary' : STATUS_VAR[st];
                return (
                  <div key={def.n} className="relative min-h-[118px] border-l border-dashed border-border/70 p-1.5">
                    {li >= lo && li <= hi && li !== toI && (
                      <div className="absolute inset-y-0 left-1/2 w-px" style={{ background: `hsl(var(${v}) / ${st === 'pending' ? 0.25 : 0.7})` }}>
                        {li === fromI && <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-card" style={{ borderColor: `hsl(var(${v}))` }} />}
                      </div>
                    )}
                    {li === toI && (
                      <div className="relative z-10 br-rise" style={{ animationDelay: `${def.n * 40}ms` }}>
                        <StepBox n={def.n} def={def} step={stepFor(audit, def.n)} status={st} selected={selected === def.n} onSelect={() => setSelected(selected === def.n ? null : def.n)} />
                      </div>
                    )}
                  </div>
                );
              })}
            </LaneRow>
          ))}
        </div>
      </div>

      {/* Mobile: vertical stack */}
      <ol className="md:hidden space-y-2 p-3">
        {STEP_DEFS.map((def) => (
          <li key={def.n}>
            <StepBox compact n={def.n} def={def} step={stepFor(audit, def.n)} status={statusOf(def.n)} selected={selected === def.n} onSelect={() => setSelected(selected === def.n ? null : def.n)} />
          </li>
        ))}
      </ol>

      {loading && !audit && <div className="h-1 w-full br-sweep" />}

      {selStep && selDef && (
        <div className="border-t px-4 py-3 br-rise" data-testid="panel-step-detail">
          <div className="flex items-start gap-3">
            <div>
              <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Step {selDef.n} · {selStep.layer || selDef.to} · {selStep.status} · {fmtMs(selStep.duration_ms)}
              </div>
              <div className="font-display text-lg font-bold">{selDef.name}</div>
              <p className="text-sm text-muted-foreground">{selStep.summary}</p>
            </div>
            <button type="button" data-testid="button-close-detail" onClick={() => setSelected(null)} className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close detail">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Safe input / output metadata — credentials are never stored or shown</p>
          <pre className="mt-1 max-h-72 overflow-auto rounded-md border bg-background/70 p-3 font-mono text-[11.5px] leading-relaxed" data-testid="text-step-detail-json">
            {JSON.stringify(redact(selStep.detail_json), null, 2)}
          </pre>
        </div>
      )}
    </section>
  );
}

function LaneRow({ lane, li, children }: { lane: Lane; li: number; children: React.ReactNode }) {
  return (
    <>
      <div className={`flex items-center border-r px-3 ${li % 2 ? 'bg-muted/40' : ''} ${li ? 'border-t' : ''}`}>
        <div>
          <div className="font-mono text-[9px] text-muted-foreground">L{li + 1}</div>
          <div className="font-display text-sm font-bold leading-tight">{lane}</div>
        </div>
      </div>
      <div className={`col-span-7 grid grid-cols-7 ${li % 2 ? 'bg-muted/40' : ''} ${li ? 'border-t' : ''}`}>{children}</div>
    </>
  );
}
