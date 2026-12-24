// Job presentation shared by the Simulation Workbench and Overview (UI_DESIGN_SPEC.md §10.4,
// §11.5): state pill, progress, heartbeat, and the full job detail with its actions.

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

import { api } from '../../api/client';
import type { Job } from '../../api/model';
import { DASH, fmtInt } from '../../components/fmt';
import { fmtNsUtc } from '../../components/ns';
import { ErrorBox, HashText, MoreInfo, Pill } from '../../components/ui';
import { valueLabel } from '../../components/labels';
import { GatedButton } from '../../shell/access';
import { useAnnounce } from '../../shell/announce';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { ageSeconds, heartbeatStale, isTerminal, STATE_LABEL, STATE_NOTE, STATE_TONE } from './jobs';

import './sim.css';

/** `47 s`, `1 min 12 s`, `2 h 3 min`. */
export function fmtSeconds(s: number | null): string {
  if (s === null) return DASH;
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export const utc = (ns: string | null) => (ns === null ? DASH : fmtNsUtc(ns, 3));

/** The job's state as a friendly chip; the API's own word is in the title (and on screen in the detailed level). */
export function JobStatePill({ job }: { job: Job }) {
  const detailed = useDetail() === 'detailed';
  return (
    <Pill tone={STATE_TONE[job.state]} title={`${STATE_NOTE[job.state]} (${job.state})`}>
      {STATE_LABEL[job.state]}
      {detailed ? <span className="mono job-state-raw">{job.state}</span> : null}
    </Pill>
  );
}

/** `just now`, `47 s ago`, `3 min ago`, `2 h ago`, then the UTC date. */
export function agoText(ns: string | null, nowMs: number): string {
  if (ns === null) return DASH;
  const s = ageSeconds(ns, nowMs);
  if (s === null) return DASH;
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return fmtNsUtc(ns, 0);
}

/** What a job is, in words. */
export function jobWhat(job: Job): string {
  if (job.kind === 'run') return 'Simulation';
  const k = valueLabel(job.kind);
  return k.charAt(0).toUpperCase() + k.slice(1);
}

/** Queue position as the server reports it; never estimated. */
export function queueText(job: Job): string {
  if (job.state !== 'queued') return DASH;
  if (job.queue_position === null) return 'position unknown';
  return job.queue_depth !== null ? `#${job.queue_position} of ${job.queue_depth}` : `#${job.queue_position}`;
}

/** `ticks 600 / 1,200 · 50%`, or the indeterminate wording when nothing is reported. */
export function progressText(job: Job): string {
  const p = job.progress;
  if (!p) return job.state === 'running' ? 'running \u2014 no progress reported' : DASH;
  const pct = p.total > 0 ? ` \u00b7 ${Math.floor((p.done / p.total) * 100)}%` : '';
  return `${fmtInt(p.done)} of ${fmtInt(p.total)} ${p.unit}${pct}`;
}

export function JobProgress({ job }: { job: Job }) {
  const p = job.progress;
  const text = progressText(job);
  if (!p || p.total <= 0) {
    return <span className="job-progress-text">{text}</span>;
  }
  return (
    <span className="job-progress">
      <span
        className="job-progress-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={p.total}
        aria-valuenow={p.done}
        aria-valuetext={text}
      >
        <span className="job-progress-fill" style={{ width: `${Math.min(100, (p.done / p.total) * 100)}%` }} />
      </span>
      <span className="job-progress-text num">{text}</span>
    </span>
  );
}

export function heartbeatText(job: Job, nowMs: number): string {
  if (job.state !== 'running' && job.state !== 'cancelling') return DASH;
  const age = ageSeconds(job.last_heartbeat_at_ns, nowMs);
  if (age === null) return 'no heartbeat yet';
  const every = job.heartbeat_interval_ms !== null ? ` (every ${Math.round(job.heartbeat_interval_ms / 1000)} s)` : '';
  return `${fmtSeconds(age)} ago${every}`;
}

/** Re-submits the configuration of the job's experiment (same content address). */
async function resubmit(job: Job) {
  const page = await api.experimentsPage({ run_id: job.experiment_fingerprint.slice(0, 16), limit: 1 });
  const exp = page.items[0];
  if (!exp) throw new Error(`No experiment of this workspace has fingerprint ${job.experiment_fingerprint}; nothing to re-submit.`);
  const full = await api.experiment(exp.id);
  if (!full.config) throw new Error(`Experiment ${exp.id} was returned without its configuration.`);
  return api.submitExperiment(full.config, exp.label === '' ? null : exp.label);
}

export function JobDetail({ job, nowMs, onChanged }: { job: Job; nowMs: number; onChanged: (job: Job | null) => void }) {
  const navigate = useNavigate();
  const announce = useAnnounce();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const stale = heartbeatStale(job, nowMs);
  const started = ageSeconds(job.started_at_ns, nowMs);
  const runIds = job.run_ids.length > 0 ? job.run_ids : job.run_id ? [job.run_id] : [];
  const cancellable = !isTerminal(job.state) && job.state !== 'cancelling';
  const resubmittable = job.state === 'failed' || job.state === 'cancelled' || job.state === 'expired';

  const cancel = async () => {
    setPending(true);
    setError(null);
    try {
      const updated = await api.cancelJob(job.id);
      const msg = updated.detached
        ? `Your experiment was detached from job ${job.id.slice(0, 12)}; it continues for another workspace.`
        : `Cancel requested for job ${job.id.slice(0, 12)}: ${updated.state}.`;
      setNote(msg);
      announce(msg);
      onChanged(updated);
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };

  const again = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await resubmit(job);
      if (r.job) {
        announce(`Re-submitted: job ${r.job.id.slice(0, 12)} ${r.job.state}${r.created ? '' : ' (existing live job returned)'}.`);
        navigate(paths.job(r.job.id));
      } else if (r.run) {
        announce(`Already simulated \u2014 stored run ${r.run.run_id} returned.`);
        navigate(paths.run(r.run.run_id));
      }
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };

  const runId = runIds[0] ?? null;
  return (
    <div className="job-detail" data-testid="job-detail" data-job-state={job.state}>
      <div className="job-head">
        <JobStatePill job={job} />
        <p className="job-sentence">{STATE_NOTE[job.state]}</p>
      </div>
      {job.state === 'queued' && job.queue_position !== null ? (
        <p className="job-line">
          Place in the queue: <span className="num">{queueText(job).replace('#', '')}</span>.
        </p>
      ) : null}
      {job.state === 'running' || job.state === 'cancelling' || (job.progress && job.state !== 'completed') ? (
        <div className="job-line">
          <JobProgress job={job} />
        </div>
      ) : null}
      {stale ? (
        <p className="job-warn" role="note">
          The simulator has not checked in for {fmtSeconds(ageSeconds(job.last_heartbeat_at_ns, nowMs))}. The job may be stuck, or the
          free server may be restarting.
        </p>
      ) : null}
      {job.error ? (
        <div className="error-box" role="alert" data-error-state={job.error.category}>
          <div className="error-box-head">Why it failed</div>
          <div className="error-box-message">{job.error.message}</div>
          <div className="error-box-message mono small">
            {job.error.category} {'\u00b7'} {job.error.code}
          </div>
        </div>
      ) : null}
      {job.state === 'expired' ? <p className="job-warn">{job.expired_reason ?? 'The server gave no reason.'}</p> : null}
      {runIds.length > 0 ? (
        <div className="job-results" data-testid="job-run-links">
          {runIds.map((id) => (
            <div key={id} className="job-run-links" data-run-id={id}>
              <Link className="btn btn-primary job-cta" to={paths.report(id)} data-testid="job-see-results">
                See results <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <Link className="btn job-cta" to={paths.run(id)} data-testid="job-open-run">
                Order by order
              </Link>
              <Link className="btn job-cta" to={paths.bookRun(id)}>
                Replay it
              </Link>
              <Link className="btn job-cta" to={paths.comparePair(id)}>
                Compare
              </Link>
            </div>
          ))}
        </div>
      ) : null}
      {note ? <p className="note">{note}</p> : null}
      <ErrorBox error={error} />
      {cancellable || resubmittable || job.error ? (
        <div className="row job-actions">
          {cancellable ? (
            <GatedButton onClick={() => void cancel()} blockedReason={pending ? 'Working\u2026' : null} data-testid="cancel-job">
              Cancel job
            </GatedButton>
          ) : null}
          {resubmittable ? (
            <GatedButton onClick={() => void again()} blockedReason={pending ? 'Working\u2026' : null} data-testid="resubmit-job">
              Try again
            </GatedButton>
          ) : null}
          {job.error ? (
            <button
              type="button"
              onClick={() => void navigator.clipboard?.writeText(`job ${job.id}\n${job.error?.category} ${job.error?.code}\n${job.error?.message}`)}
            >
              Copy details
            </button>
          ) : null}
        </div>
      ) : null}
      <MoreInfo summary="Timings and identifiers">
        <dl className="kv">
          <dt>Started</dt>
          <dd>
            {agoText(job.started_at_ns, nowMs)}
            {job.state === 'running' && started !== null ? ` \u00b7 running for ${fmtSeconds(started)}` : ''}
          </dd>
          <dt>Finished</dt>
          <dd>{agoText(job.finished_at_ns, nowMs)}</dd>
          <dt>What</dt>
          <dd title={job.kind}>{jobWhat(job)}</dd>
          <dt>Job</dt>
          <dd className="mono wrap-anywhere">{job.id}</dd>
          <dt>Run</dt>
          <dd className="mono wrap-anywhere">{runId ?? DASH}</dd>
          <dt>Experiment</dt>
          <dd>
            <HashText hash={job.experiment_fingerprint} chars={16} />
          </dd>
          <dt>Platform</dt>
          <dd className="mono">{job.platform}</dd>
          <dt>Progress</dt>
          <dd>
            <span className="mono">{progressText(job)}</span>
            {job.progress?.tape_events !== null && job.progress?.tape_events !== undefined && !(job.state === 'completed' && job.progress.tape_events === 0) ? (
              <span className="note"> tape events {fmtInt(job.progress.tape_events)}</span>
            ) : null}
          </dd>
          <dt>Heartbeat</dt>
          <dd className="mono">{heartbeatText(job, nowMs)}</dd>
          <dt>Attempt</dt>
          <dd className="mono">
            {job.attempt} of {job.max_attempts}
            {job.lease_losses > 0 ? ` \u00b7 ${job.lease_losses} lease loss${job.lease_losses === 1 ? '' : 'es'} (re-queued)` : ''}
          </dd>
          <dt>Created (UTC)</dt>
          <dd className="mono">{utc(job.created_at_ns)}</dd>
          <dt>Queued (UTC)</dt>
          <dd className="mono">{utc(job.queued_at_ns)}</dd>
          <dt>Started (UTC)</dt>
          <dd className="mono">{utc(job.started_at_ns)}</dd>
          <dt>Finished (UTC)</dt>
          <dd className="mono">{utc(job.finished_at_ns)}</dd>
          {job.cancel_requested_at_ns !== null ? (
            <>
              <dt>Cancel requested (UTC)</dt>
              <dd className="mono">{utc(job.cancel_requested_at_ns)}</dd>
            </>
          ) : null}
        </dl>
      </MoreInfo>
    </div>
  );
}
