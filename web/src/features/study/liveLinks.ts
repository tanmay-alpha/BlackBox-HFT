// Reads which study runs are stored public demo runs (E3; matching rules in ./links.ts). The
// lookup is optional: the verified study is shown whatever it finds, so it always settles.

import { api, DEMO_WORKSPACE, describeError, isAbort, retryBusy } from '../../api/client';
import type { StudyResult } from './contract';
import { candidateRunIds, listedDemoRuns, type ListedDemoRun, type StoredRunFacts } from './links';

/** Longest wait for one read, its busy retries included. */
export const READ_TIMEOUT_MS = 20_000;
/** Longest wait for the whole lookup, however many runs are read one at a time. */
export const LINKS_TIMEOUT_MS = 45_000;

export interface LiveLinks {
  /** `null` when the demo list could not be read. */
  listed: ListedDemoRun[] | null;
  stored: ReadonlyMap<string, StoredRunFacts>;
  /** Why some runs are still unchecked; a retry may resolve them. `null` when every run is settled. */
  problem: string | null;
}

/** Runs `read` with a signal that aborts after `ms` or with `signal`, whichever is first. */
async function within<T>(signal: AbortSignal, ms: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, ms);
  try {
    return await read(ctl.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Reads the public demo list, then the stored facts of every study run a demo lists. A read that
 * fails or takes too long leaves its runs unchecked. `previous` is the result a retry continues
 * from: only what it left unchecked is read again. Rejects only when `signal` aborts.
 */
export async function loadLiveLinks(study: StudyResult, signal: AbortSignal, previous: LiveLinks | null = null): Promise<LiveLinks> {
  const deadline = performance.now() + LINKS_TIMEOUT_MS;
  let listed = previous?.listed ?? null;
  if (listed === null) {
    try {
      listed = listedDemoRuns(await within(signal, READ_TIMEOUT_MS, (s) => api.demos(undefined, { signal: s })));
    } catch (e) {
      if (signal.aborted) throw e;
      const why = isAbort(e) ? `no answer within ${READ_TIMEOUT_MS / 1000} s` : describeError(e).message;
      return { listed: null, stored: new Map(), problem: `The public demo runs could not be read (${why}).` };
    }
  }
  const ids = candidateRunIds([...study.cells, ...study.demo_anchors.runs], listed);
  const stored = new Map(previous?.stored);
  const missing = new Set(ids.filter((id) => !stored.has(id)));
  if (missing.size === 0) return { listed, stored, problem: null };
  // The verified run list carries every fact a match checks, so no run is read by id when it is
  // listed: one parallel `GET /runs/{id}` per candidate competed for the heavy-read permit on a
  // cold server and was refused `503 busy` (the compare-set fix, PHASE6_RELIABILITY A1).
  try {
    const list = await within(signal, READ_TIMEOUT_MS, (s) => retryBusy(() => api.runs({ workspace: DEMO_WORKSPACE }, { signal: s }), s));
    for (const r of list.items) if (missing.delete(r.run_id)) stored.set(r.run_id, r);
  } catch (e) {
    if (signal.aborted) throw e;
  }
  // Anything not in the list is read by id one at a time, retrying a busy refusal.
  for (const id of missing) {
    const left = deadline - performance.now();
    if (left <= 0) break;
    try {
      stored.set(id, await within(signal, Math.min(READ_TIMEOUT_MS, left), (s) => retryBusy(() => api.run(id, { signal: s }), s)));
      missing.delete(id);
    } catch (e) {
      if (signal.aborted) throw e;
    }
  }
  return {
    listed,
    stored,
    problem: missing.size > 0 ? `${missing.size} of ${ids.length} stored runs could not be read; they are not linked.` : null,
  };
}
