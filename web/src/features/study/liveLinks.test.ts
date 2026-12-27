// The optional stored-run lookup of a study: it never reads more than it needs, always settles,
// keeps what it already matched and stops when the page is left.

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { api, ApiError, isAbort } from '../../api/client';
import { matchRun } from './links';
import { LINKS_TIMEOUT_MS, loadLiveLinks, READ_TIMEOUT_MS } from './liveLinks';
import { ANCHOR_IDS, makeStudy } from './study.fixtures';

const study = makeStudy();
const [first, last] = study.demo_anchors.runs;

const demo = (...ids: (string | null)[]) => [{ id: 'execution_validation', runs: ids.map((run_id, i) => ({ label: `Run ${i}`, run_id })) }];
const facts = (run: typeof first, sha = run.dataset.sha256) => ({
  run_id: run.run_id,
  result_sha256: run.result_sha256,
  dataset: { id: 'synthetic-demo', events_sha256: sha },
});
const page = (...items: ReturnType<typeof facts>[]) => ({ items, incomplete: false, pages: 1 });
const offline = () => Promise.reject(new ApiError('network', 'Could not reach the BlackBox API.', 0));
/** Like `fetch`: never answers, and rejects once its signal aborts. */
const stalled = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const stop = () => reject(new ApiError('aborted', 'cancelled', 0));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
  });

// The stubs return only the fields the lookup reads, hence the loose types.
const demos = vi.spyOn(api, 'demos') as unknown as Mock;
const runs = vi.spyOn(api, 'runs') as unknown as Mock;
const run = vi.spyOn(api, 'run') as unknown as Mock;

beforeEach(() => {
  vi.useFakeTimers();
  demos.mockReset().mockResolvedValue(demo(...ANCHOR_IDS));
  runs.mockReset().mockResolvedValue(page(facts(first), facts(last)));
  run.mockReset().mockImplementation(offline);
});
afterEach(() => vi.useRealTimers());

const live = () => new AbortController().signal;

describe('loadLiveLinks', () => {
  it('reads neither the run list nor a run when no demo lists a study run', async () => {
    demos.mockResolvedValue(demo('f'.repeat(16), null));
    const r = await loadLiveLinks(study, live());
    expect(r).toMatchObject({ problem: null });
    expect(matchRun(first, r.listed, r.stored)).toEqual({ kind: 'not_stored', reason: 'no_stored_run' });
    expect(runs).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('offline: settles as unchecked with a problem to retry', async () => {
    demos.mockImplementation(offline);
    const r = await loadLiveLinks(study, live());
    expect(r.listed).toBeNull();
    expect(r.problem).toContain('could not be read');
    expect(runs).not.toHaveBeenCalled();
  });

  it('a demo list that never answers is given up after the read timeout', async () => {
    demos.mockImplementation((_: unknown, o: { signal: AbortSignal }) => stalled(o.signal));
    const pending = loadLiveLinks(study, live());
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    const r = await pending;
    expect(r.listed).toBeNull();
    expect(r.problem).toContain(`no answer within ${READ_TIMEOUT_MS / 1000} s`);
  });

  it('a stalled last lookup is given up; the earlier match stays and a retry reads only the missing run', async () => {
    runs.mockResolvedValue(page());
    run.mockImplementation((id: string, o: { signal: AbortSignal }) => (id === last.run_id ? stalled(o.signal) : Promise.resolve(facts(first))));
    const pending = loadLiveLinks(study, live());
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    const r = await pending;
    expect(matchRun(first, r.listed, r.stored).kind).toBe('stored');
    expect(matchRun(last, r.listed, r.stored)).toEqual({ kind: 'not_stored', reason: 'unchecked' });
    expect(r.problem).toContain('1 of 2');

    demos.mockClear();
    run.mockReset().mockResolvedValue(facts(last));
    const again = await loadLiveLinks(study, live(), r);
    expect(again.problem).toBeNull();
    expect(matchRun(first, again.listed, again.stored).kind).toBe('stored');
    expect(matchRun(last, again.listed, again.stored).kind).toBe('stored');
    expect(demos).not.toHaveBeenCalled();
    expect(run.mock.calls.map((c) => c[0])).toEqual([last.run_id]);
    // The earlier result is not modified: React still renders it while the retry runs.
    expect(r.stored.size).toBe(1);
  });

  it('a server that answers nothing after the demo list ends the whole lookup at its deadline', async () => {
    runs.mockImplementation((_: unknown, o: { signal: AbortSignal }) => stalled(o.signal));
    run.mockImplementation((_: string, o: { signal: AbortSignal }) => stalled(o.signal));
    const ids = Array.from({ length: 6 }, (_, i) => String(i).repeat(16));
    const many = { ...study, cells: ids.map((id) => ({ ...study.cells[0], run_id: id, config_sha256: id.repeat(4) })) };
    demos.mockResolvedValue(demo(...ids));
    const pending = loadLiveLinks(many, live());
    await vi.advanceTimersByTimeAsync(LINKS_TIMEOUT_MS);
    expect((await pending).problem).toContain('6 of 6');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads runs missing from the list one at a time', async () => {
    runs.mockImplementation(offline);
    let open = 0;
    let most = 0;
    run.mockImplementation(async (id: string) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 100));
      open -= 1;
      return facts(id === first.run_id ? first : last);
    });
    const pending = loadLiveLinks(study, live());
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await pending).stored.size).toBe(2);
    expect(most).toBe(1);
  });

  it('leaving the page rejects as an abort, starts no further read and leaves no timer', async () => {
    runs.mockResolvedValue(page());
    run.mockImplementation((_: string, o: { signal: AbortSignal }) => stalled(o.signal));
    const leave = new AbortController();
    const settled = loadLiveLinks(study, leave.signal).then(
      () => 'resolved',
      (e: unknown) => (isAbort(e) ? 'aborted' : e),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    leave.abort();
    expect(await settled).toBe('aborted');
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stored run on another dataset is a finding, not a failure to retry', async () => {
    runs.mockResolvedValue(page(facts(first, '9'.repeat(64)), facts(last)));
    const r = await loadLiveLinks(study, live());
    expect(r.problem).toBeNull();
    expect(matchRun(first, r.listed, r.stored)).toEqual({ kind: 'not_stored', reason: 'dataset_mismatch' });
    expect(run).not.toHaveBeenCalled();
  });
});
