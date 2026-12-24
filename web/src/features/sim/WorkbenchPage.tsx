// Jobs & sweeps (UI_DESIGN_SPEC.md §11.5): every simulation waits in a queue, runs, then saves its
// results. The page answers "what is the simulator doing?" first, then shows the selected job
// (`/sim/jobs/:jobId`) with its next actions, then the job list as friendly status chips.
// Identifiers, heartbeats and attempts are in the detailed level. Polling follows API_CONTRACT
// §8.5 (2 s; 5 s when waking or hidden).

import { useMemo, useRef } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

import { api, PAGE_LIMIT } from '../../api/client';
import { LIVE_JOB_STATES, type Job, type JobState } from '../../api/model';
import { DataTable, type Column } from '../../components/DataTable';
import { RouteTabs } from '../../components/Tabs';
import { DASH, fmtInt } from '../../components/fmt';
import { Empty, ErrorBox, Spinner } from '../../components/ui';
import { useAccess } from '../../shell/access';
import { useHealth } from '../../shell/health';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { useNow, workerHealth } from '../../shell/StatusBar';
import { Workspace } from '../../shell/Workspace';
import { agoText, heartbeatText, JobDetail, JobProgress, JobStatePill, jobWhat, queueText, utc } from './JobViews';
import { isTerminal, STATE_LABEL, usePolledJob, usePolledJobs } from './jobs';
import './sim.css';

const ALL_STATES: JobState[] = ['created', 'queued', 'running', 'cancelling', 'completed', 'failed', 'cancelled', 'expired'];

const FILTERS: { id: string; label: string; states: readonly JobState[] | undefined }[] = [
  { id: 'live', label: 'Active (waiting or running)', states: LIVE_JOB_STATES },
  { id: 'all', label: 'All jobs', states: undefined },
  ...ALL_STATES.map((s) => ({ id: s, label: STATE_LABEL[s], states: [s] as const })),
];

const PAGE = PAGE_LIMIT;

export function SimTabs() {
  return (
    <RouteTabs
      label="Jobs and sweeps"
      items={[
        { to: paths.sim(), label: 'Jobs', end: true },
        { to: paths.sweepForm(), label: 'New sweep' },
        { to: paths.runs(), label: 'Results' },
      ]}
    />
  );
}

/** One plain sentence: what the simulator is doing now. */
function nowSentence(running: number, waiting: number): string {
  if (running === 0 && waiting === 0) return 'The simulator is idle. Nothing is waiting.';
  const r = running === 0 ? 'Nothing is running' : `${fmtInt(running)} simulation${running === 1 ? ' is' : 's are'} running`;
  const w = waiting === 0 ? 'nothing is waiting' : `${fmtInt(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting`;
  return `${r} and ${w}.`;
}

export default function WorkbenchPage() {
  const { jobId } = useParams();
  const location = useLocation();
  const submitted = typeof location.state?.submitted === 'string' ? (location.state.submitted as string) : null;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const access = useAccess();
  const health = useHealth();
  const now = useNow();
  const detailed = useDetail() === 'detailed';
  const filterId = FILTERS.some((f) => f.id === params.get('state')) ? (params.get('state') as string) : 'live';
  const filter = FILTERS.find((f) => f.id === filterId) ?? FILTERS[0];
  const mine = params.get('mine') === '1' && access.mode === 'research';

  const truncated = useRef(false);
  const list = usePolledJobs(
    async (signal) => {
      const page = await api.jobsPage({ state: filter.states, mine: mine || undefined, limit: PAGE }, { signal });
      truncated.current = page.next_cursor !== null;
      return page.items;
    },
    `${filterId}|${mine ? 1 : 0}|${access.whoami?.workspace.slug ?? ''}`,
  );
  const selected = usePolledJob(jobId ?? null);
  const job = selected.jobs[0] ?? null;
  const worker = health.status ? workerHealth(health.status, health.checkedAt, now.getTime()) : null;
  const nowMs = now.getTime();

  const columns = useMemo<Column<Job>[]>(() => {
    const simple: Column<Job>[] = [
      { id: 'state', header: 'Status', cell: (j) => <JobStatePill job={j} />, sortValue: (j) => j.state },
      {
        id: 'job',
        header: 'Job',
        rowHeader: true,
        cell: (j) => (
          <Link to={paths.job(j.id)} className="job-row-link">
            {jobWhat(j)}
            {detailed ? <span className="mono"> {j.id.slice(0, 13)}</span> : null}
          </Link>
        ),
        raw: (j) => j.id,
      },
      { id: 'created', header: 'Started', cell: (j) => agoText(j.created_at_ns, nowMs), sortValue: (j) => BigInt(j.created_at_ns) },
      {
        id: 'progress',
        header: 'Progress',
        cell: (j) => (j.state === 'queued' ? <span className="num">{queueText(j).replace('#', 'place ')}</span> : <JobProgress job={j} />),
      },
    ];
    if (!detailed) return simple;
    return [
      ...simple,
      {
        id: 'experiment',
        header: 'Experiment',
        cell: (j) => <span className="mono" title={j.experiment_fingerprint}>{j.experiment_fingerprint.slice(0, 12)}</span>,
      },
      { id: 'created-utc', header: 'Created (UTC)', cell: (j) => <span className="mono">{utc(j.created_at_ns)}</span> },
      { id: 'hb', header: 'Heartbeat', cell: (j) => <span className="mono">{heartbeatText(j, nowMs)}</span> },
      { id: 'attempt', header: 'Attempt', numeric: true, cell: (j) => `${j.attempt}/${j.max_attempts}`, sortValue: (j) => j.attempt },
      { id: 'error', header: 'Failure', cell: (j) => (j.error ? `${j.error.category} \u00b7 ${j.error.code}` : j.expired_reason ?? DASH) },
    ];
  }, [nowMs, detailed]);

  const setFilter = (id: string) => {
    const next = new URLSearchParams(params);
    if (id === 'live') next.delete('state');
    else next.set('state', id);
    setParams(next);
  };

  const stale = list.error !== null && list.updatedAt !== null;
  const running = worker?.running ?? list.jobs.filter((j) => j.state === 'running').length;
  const waiting = worker?.queueDepth ?? list.jobs.filter((j) => j.state === 'queued' || j.state === 'created').length;

  const jobCard = jobId ? (
    <section className="sim-card sim-job" aria-labelledby="sim-job-title">
      <div className="sim-card-head">
        <h2 id="sim-job-title" className="sim-card-title">
          {job ? jobWhat(job) : 'Job'}
          {detailed && job ? <span className="mono sim-id"> {job.id.slice(0, 13)}</span> : null}
        </h2>
        <Link to={{ pathname: paths.sim(), search: params.toString() }} className="sim-back">
          <ArrowLeft size={14} aria-hidden="true" /> All jobs
        </Link>
      </div>
      {submitted && job && job.id === jobId && isTerminal(job.state) ? (
        <p className="sim-flash" role="status">
          Your job is {STATE_LABEL[job.state].toLowerCase()}.
        </p>
      ) : submitted ? (
        <p className="sim-flash" role="status">
          {submitted}
        </p>
      ) : null}
      {selected.error ? <ErrorBox error={selected.error} onRetry={selected.reload} /> : null}
      {!job && selected.loading ? <Spinner label="Loading job" /> : null}
      {job ? (
        <JobDetail
          job={job}
          nowMs={nowMs}
          onChanged={() => {
            selected.reload();
            list.reload();
          }}
        />
      ) : null}
    </section>
  ) : null;

  return (
    <Workspace context={jobId ? `job ${jobId.slice(0, 12)}` : null} toolbar={<SimTabs />} scroll ownHeading>
      <div className="sim-page">
        <header className="sim-hero">
          <p className="sim-eyebrow">Jobs &amp; sweeps</p>
          <h1 className="sim-title">{nowSentence(running, waiting)}</h1>
          <p className="sim-lede">
            Every simulation waits in a queue, runs, then saves its results. Follow your jobs here and open their results when they are done.
          </p>
          <div className="sim-actions">
            <Link to={paths.strategy()} className="btn btn-primary sim-cta">
              Run a simulation
            </Link>
            <Link to={paths.sweepForm()} className="btn sim-cta">
              Start a sweep
            </Link>
          </div>
          {health.phase === 'waking' ? (
            <p className="sim-flash">The free server is waking up; the first answer can take about a minute. The list keeps its last data.</p>
          ) : null}
          {detailed && worker ? <p className="sim-lede muted">Simulator: {worker.label}</p> : null}
        </header>

        {jobCard}

        <section className="sim-card" aria-labelledby="sim-list-title">
          <div className="sim-card-head">
            <h2 id="sim-list-title" className="sim-card-title">
              Job queue
            </h2>
            <div className="sim-filters">
              <label className="sim-filter">
                <span>Show</span>
                <select value={filterId} onChange={(e) => setFilter(e.target.value)} data-testid="job-filter">
                  {FILTERS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sim-filter" title={access.mode === 'research' ? 'Only jobs created by this key' : 'Needs an API key: in the demo there is no "mine".'}>
                <input
                  type="checkbox"
                  checked={mine}
                  aria-disabled={access.mode !== 'research' || undefined}
                  onChange={(e) => {
                    if (access.mode !== 'research') return access.openKeyDialog();
                    const next = new URLSearchParams(params);
                    if (e.target.checked) next.set('mine', '1');
                    else next.delete('mine');
                    setParams(next);
                  }}
                />
                <span>Mine only</span>
              </label>
              <button type="button" onClick={list.reload}>
                Refresh
              </button>
            </div>
          </div>
          {stale ? <p className="sim-flash">The last refresh failed; showing the last list.</p> : null}
          {truncated.current ? <p className="sim-lede muted">The newest {PAGE} jobs are shown.</p> : null}
          {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : null}
          {list.loading && list.updatedAt === null ? <Spinner label="Loading jobs" /> : null}
          {list.updatedAt !== null ? (
            <DataTable
              label="Jobs"
              columns={columns}
              rows={list.jobs}
              rowKey={(j) => j.id}
              selectedKey={jobId ?? null}
              onSelect={(j) => navigate({ pathname: paths.job(j.id), search: params.toString() })}
              onActivate={(j) => navigate({ pathname: paths.job(j.id), search: params.toString() })}
              maxHeight={520}
              empty={
                <Empty>
                  {filter.id === 'live' ? (
                    <>
                      No job is waiting or running. <Link to={paths.strategy()}>Run a simulation</Link> or{' '}
                      <button type="button" className="btn-link" onClick={() => setFilter('all')}>
                        show finished jobs
                      </button>
                      .
                    </>
                  ) : (
                    <>No {filter.id === 'all' ? '' : `${filter.label.toLowerCase()} `}jobs{mine ? ' created by this key' : ''} yet.</>
                  )}
                </Empty>
              }
            />
          ) : null}
        </section>
        <p className="sim-note-sim">Simulated results {'\u2014'} not real trading.</p>
      </div>
    </Workspace>
  );
}
