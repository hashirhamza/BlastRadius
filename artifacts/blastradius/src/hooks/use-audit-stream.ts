import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAuditQueryKey,
  getGetSummaryQueryKey,
  getListAuditsQueryKey,
  type Audit,
} from '@workspace/api-client-react';
import { isTerminal } from '@/lib/audit';

export type StreamState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'closed';

/** Live SSE feed. Each named "snapshot" event carries a full Audit and replaces the cache entry. */
export function useAuditStream(id: string | null, shouldStream: boolean) {
  const qc = useQueryClient();
  const [state, setState] = useState<StreamState>('idle');
  const [events, setEvents] = useState(0);
  const retry = useRef(0);

  useEffect(() => {
    if (!id || !shouldStream) {
      setState((s) => (s === 'idle' ? s : 'closed'));
      return;
    }
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let done = false;

    const open = () => {
      setState(retry.current ? 'reconnecting' : 'connecting');
      es = new EventSource('/api/audits/' + id + '/events');
      es.onopen = () => {
        retry.current = 0;
        setState('live');
      };
      es.addEventListener('snapshot', (ev) => {
        try {
          const audit = JSON.parse((ev as MessageEvent).data) as Audit;
          qc.setQueryData(getGetAuditQueryKey(id), audit);
          setEvents((n) => n + 1);
          if (isTerminal(audit)) {
            done = true;
            es?.close();
            setState('closed');
            qc.invalidateQueries({ queryKey: getListAuditsQueryKey() });
            qc.invalidateQueries({ queryKey: getGetSummaryQueryKey() });
          }
        } catch {
          /* malformed frame: polling keeps us correct */
        }
      });
      es.onerror = () => {
        if (done) return;
        if (es?.readyState === EventSource.CLOSED) {
          retry.current += 1;
          setState('reconnecting');
          timer = setTimeout(open, Math.min(8000, 800 * 2 ** retry.current));
        } else {
          setState('reconnecting');
        }
      };
    };
    open();
    return () => {
      done = true;
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [id, shouldStream, qc]);

  useEffect(() => setEvents(0), [id]);
  return { state, events };
}
