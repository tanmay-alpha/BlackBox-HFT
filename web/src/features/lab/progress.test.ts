import { describe, expect, it } from 'vitest';

import type { SubmitExperimentResult } from '../../api/model';
import { currentJob, jobStages, jobView, runReadiness } from './progress';
import type { Job } from './progress';

/** A job with only the fields the Lab reads; the rest of the wire shape is not built here. */
function job(id: string, state: Job['state'], extra: Partial<Job> = {}): Job {
  return {
    id,
    state,
    queue_position: null,
    queue_depth: null,
    progress: null,
    error: null,
    expired_reason: null,
    started_at_ns: null,
    run_id: null,
    ...extra,
  } as unknown as Job;
}

function result(j: Job | null, opts: { created?: boolean; storedRun?: string } = {}): SubmitExperimentResult {
  return {
    created: opts.created ?? true,
    experiment: { id: 'exp-1', run_id: 'run-new', status: 'pending' },
    job: j,
    run: opts.storedRun ? { run_id: opts.storedRun } : null,
  } as unknown as SubmitExperimentResult;
}

describe('jobView (PHASE3_REVIEW D1: a queued job is never described as already simulated)', () => {
  it('shows the submitted job as queued before the first poll lands', () => {
    const v = jobView(result(job('j1', 'queued', { queue_position: 1, queue_depth: 3 })), null);
    expect(v.phase).toBe('queued');
    expect(v.ready).toBe(false);
    expect(v.job?.id).toBe('j1');
    expect(`${v.headline} ${v.detail}`).not.toMatch(/already simulated|not needed/i);
    expect(v.detail).toContain('Nothing has been simulated yet');
    expect(v.detail).toContain('position 1 of 3');
  });

  it('ignores a polled job from an earlier submission', () => {
    const stale = job('j0', 'completed', { run_id: 'run-old' });
    const v = jobView(result(job('j1', 'queued')), stale);
    expect(v.job?.id).toBe('j1');
    expect(v.phase).toBe('queued');
    expect(currentJob(job('j1', 'queued'), stale)?.id).toBe('j1');
  });

  it('follows the poll through running to completed', () => {
    const r = result(job('j1', 'queued'));
    const running = jobView(r, job('j1', 'running', { started_at_ns: '1', progress: { done: 300, total: 1199, unit: 'ticks', tape_events: 0 } }));
    expect(running.phase).toBe('running');
    expect(running.ready).toBe(false);
    expect(running.detail).toContain('300 of 1,199 ticks done');
    const done = jobView(r, job('j1', 'completed', { run_id: 'run-new' }));
    expect(done.phase).toBe('completed');
    expect(done.ready).toBe(true);
    expect(jobStages(done).map((s) => s.state)).toEqual(['done', 'done', 'done']);
  });

  it('says "already simulated" only when the server returned a stored run and no job', () => {
    const v = jobView(result(null, { storedRun: 'run-old' }), null);
    expect(v.phase).toBe('stored');
    expect(v.ready).toBe(true);
    expect(v.headline).toBe('Already simulated');
    expect(jobStages(v)).toEqual([]);
  });

  it('reports a shared job and a failure honestly', () => {
    const shared = jobView(result(job('j1', 'running'), { created: false }), null);
    expect(shared.detail).toMatch(/already submitted/);
    const failed = jobView(result(job('j1', 'queued')), job('j1', 'failed', { error: { category: 'internal', code: 'x', message: 'Worker crashed.' } as Job['error'] }));
    expect(failed.phase).toBe('failed');
    expect(failed.ready).toBe(false);
    expect(failed.detail).toContain('Worker crashed.');
    expect(jobStages(failed).map((s) => s.state)).toEqual(['done', 'skipped', 'error']);
  });
});

describe('runReadiness (PHASE3_REVIEW D2: never "Ready to run" while invalid)', () => {
  it('blocks running while the configuration has problems', () => {
    expect(runReadiness(1, null)).toEqual({ state: 'blocked', status: '1 thing to fix' });
    expect(runReadiness(3, null).status).toBe('3 things to fix');
  });

  it('blocks even when an earlier submission completed', () => {
    expect(runReadiness(2, 'completed').state).toBe('blocked');
    expect(runReadiness(2, 'stored').status).not.toBe('Ready to run');
  });

  it('is ready when valid and reports the job phase after submission', () => {
    expect(runReadiness(0, null)).toEqual({ state: 'ready', status: 'Ready to run' });
    expect(runReadiness(0, 'queued')).toEqual({ state: 'submitted', status: 'Waiting to run' });
    expect(runReadiness(0, 'running').status).toBe('Running');
    expect(runReadiness(0, 'completed')).toEqual({ state: 'done', status: 'Results ready' });
    expect(runReadiness(0, 'stored').state).toBe('done');
    expect(runReadiness(0, 'failed').state).toBe('failed');
  });

  it('says a key is needed instead of "Ready to run" in the public demo', () => {
    expect(runReadiness(0, null, false)).toEqual({ state: 'needs-key', status: 'Needs an API key to run' });
    expect(runReadiness(2, null, false).state).toBe('needs-key');
  });
});
