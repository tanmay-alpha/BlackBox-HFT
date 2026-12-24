// All experiments (`/experiments`): one card per canonical experiment of the chosen dataset with
// its question, the plain answer read from its stored runs and one "Open" action, then the most
// recent results. The reading guide, controlled settings and CLI reproduction of each experiment
// sit behind its "How it was set up" disclosure; "Run again" submits it as experiment jobs.
// System health, jobs and datasets have their own pages.

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { api } from '../../api/client';
import type { Demo, Run } from '../../api/model';
import { strategyName } from '../../components/describe';
import { fmtDuration, fmtPnl } from '../../components/fmt';
import { controlledItem, pathLabel, runLabelText, useDemoTitles } from '../../components/labels';
import { fmtNsUtc } from '../../components/ns';
import { ErrorBox, HashText, MoreInfo, Spinner, useAsync } from '../../components/ui';
import { GatedButton, useAccess } from '../../shell/access';
import { useAnnounce } from '../../shell/announce';
import { paths } from '../../shell/paths';
import { Workspace } from '../../shell/Workspace';
import { LATENCY_DEMO_ID } from '../explore/story';
import './mission.css';

/** Runs fetched once: the newest ones feed "Recent results" and the experiments' answers. */
const RUNS_FETCHED = 100;
const RECENT_RUNS = 8;

/** The demo's stored runs in demo order, or `null` while any has no visible canonical run. */
function storedDemoRuns(demo: Demo): string[] | null {
  const ids = demo.runs.map((r) => r.run_id);
  return ids.every((id): id is string => id !== null) ? ids : null;
}

const pnlClass = (v: number) => (v > 0 ? 'up' : v < 0 ? 'down' : undefined);

// ----- one experiment -------------------------------------------------------------------------

function SetupDetails({ demo }: { demo: Demo }) {
  return (
    <div className="ex-setup">
      <p>{demo.how_to_read}</p>
      <h3>What changes</h3>
      <p>{demo.varied.length === 0 ? 'Nothing.' : demo.varied.map(pathLabel).join(', ')}</p>
      <h3>Held the same ({demo.controlled.length} settings)</h3>
      <ul>
        {demo.controlled.map((c) => {
          const item = controlledItem(c);
          return (
            <li key={c} title={item.raw}>
              {item.value === '' ? item.label : `${item.label}: ${item.value}`}
            </li>
          );
        })}
      </ul>
      <h3>Runs</h3>
      <ol>
        {demo.runs.map((r, i) => (
          <li key={i}>
            {r.label}
            {i === 0 ? <span className="muted"> (baseline)</span> : null}
            {r.run_id ? (
              <span className="detail-only">
                {' '}
                <Link className="mono" to={paths.run(r.run_id)}>
                  <HashText hash={r.run_id} />
                </Link>
              </span>
            ) : (
              <span className="muted"> {'\u2014'} not simulated on this server yet</span>
            )}
          </li>
        ))}
      </ol>
      <div className="detail-only">
        <h3>Reproduce from the command line</h3>
        {demo.reproduce.map((cmd, i) => (
          <pre key={i} className="ex-cmd">
            {cmd}
          </pre>
        ))}
      </div>
    </div>
  );
}

/** The plain answer: each stored run's simulated net P&L, read from the fetched runs. */
function Answer({ demo, byId }: { demo: Demo; byId: ReadonlyMap<string, Run> | null }) {
  const stored = storedDemoRuns(demo);
  if (!stored) return <p className="ex-answer muted">Not every run of this experiment has been simulated on this server yet.</p>;
  if (!byId) return <p className="ex-answer muted">Loading the result{'\u2026'}</p>;
  const runs = stored.map((id) => byId.get(id) ?? null);
  if (runs.some((r) => r === null)) return <p className="ex-answer muted">Open it to see how the runs compare.</p>;
  return (
    <div className="ex-answer">
      <p className="ex-answer-lead">Net P&amp;L (profit and loss after fees) in each run:</p>
      <ul className="ex-results">
        {demo.runs.map((d, i) => {
          const pnl = (runs[i] as Run).metrics.net_pnl;
          return (
            <li key={i}>
              <span className="ex-result-label">{d.label}</span>
              <span className={`ex-result-value num ${pnlClass(pnl) ?? ''}`}>{fmtPnl(pnl, 4)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ExperimentCard({
  demo,
  byId,
  pending,
  onRun,
}: {
  demo: Demo;
  byId: ReadonlyMap<string, Run> | null;
  pending: boolean;
  onRun: (demo: Demo) => void;
}) {
  const stored = storedDemoRuns(demo);
  const guided = demo.id === LATENCY_DEMO_ID && stored !== null;
  return (
    <article className="card ex-card" aria-labelledby={`ex-${demo.id}`}>
      <h2 id={`ex-${demo.id}`} className="ex-title">
        {demo.title}
      </h2>
      <p className="ex-question">{demo.question}</p>
      <Answer demo={demo} byId={byId} />
      <div className="ex-actions">
        {guided ? (
          <Link className="cta" to={paths.explore()}>
            Open
          </Link>
        ) : stored ? (
          <Link className="cta" to={paths.compareSet({ runs: stored, demo: demo.id })}>
            Open
          </Link>
        ) : null}
        {guided && stored ? (
          <Link className="cta-secondary" to={paths.compareSet({ runs: stored, demo: demo.id })}>
            Compare runs
          </Link>
        ) : null}
        <GatedButton
          className="cta-secondary"
          onClick={() => onRun(demo)}
          blockedReason={pending ? 'Submitting\u2026' : null}
          title="Submit every configuration as an experiment job (needs an API key)."
        >
          Run again
        </GatedButton>
      </div>
      <MoreInfo summary="How it was set up">
        <SetupDetails demo={demo} />
      </MoreInfo>
    </article>
  );
}

// ----- recent results -------------------------------------------------------------------------

function RecentResults({ runs, titles }: { runs: Run[]; titles: ReadonlyMap<string, string> }) {
  if (runs.length === 0) {
    return (
      <p className="muted">
        No results yet. Open an experiment above or set up a run in the <Link to={paths.strategy()}>Strategy Lab</Link>.
      </p>
    );
  }
  return (
    <ul className="card ex-recent">
      {runs.map((r) => (
        <li key={r.run_id}>
          <Link className="ex-recent-link" to={paths.run(r.run_id)}>
            <span className="ex-recent-main">
              <span className="ex-recent-title">{r.label ? runLabelText(r.label, titles) : 'Unlabelled run'}</span>
              <span className="ex-recent-sub muted">
                {strategyName(r.strategy_kind)} every {fmtDuration(r.interval_ns)} {'\u00b7'} {r.dataset.id}
                <span className="detail-only">
                  {' '}
                  {'\u00b7'} <HashText hash={r.run_id} /> {'\u00b7'} {fmtNsUtc(r.created_at_ns, 0)} UTC
                </span>
              </span>
            </span>
            <span className={`ex-recent-pnl num ${pnlClass(r.metrics.net_pnl) ?? ''}`} title="Net P&L (profit and loss after fees)">
              {fmtPnl(r.metrics.net_pnl, 4)}
            </span>
          </Link>
          <span className="ex-recent-more detail-only">
            <Link to={paths.riskRun(r.run_id)}>Risk</Link>
            <Link to={paths.report(r.run_id)}>Report</Link>
          </span>
        </li>
      ))}
    </ul>
  );
}

// ----- page -----------------------------------------------------------------------------------

export default function MissionControlPage() {
  const access = useAccess();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const titles = useDemoTitles();
  const [datasetId, setDatasetId] = useState('');
  const datasets = useAsync((signal) => api.datasets({ signal }), []);
  const demos = useAsync((signal) => api.demos(datasetId || undefined, { signal }), [datasetId]);
  const runs = useAsync((signal) => api.runsPage({ limit: RUNS_FETCHED }, { signal }), []);
  const [pending, setPending] = useState<string | null>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);
  const list = datasets.data?.items ?? [];
  const byId = useMemo(() => (runs.data ? new Map(runs.data.items.map((r) => [r.run_id, r])) : null), [runs.data]);

  const runDemo = async (demo: Demo) => {
    setRunError(null);
    setNote(null);
    setPending(demo.id);
    try {
      const results = [];
      for (const r of demo.runs) {
        results.push(await api.submitExperiment(r.config, `${demo.id}: ${r.label}`));
      }
      const ids = results.map((r) => r.experiment.run_id);
      if (results.every((r) => r.run !== null)) {
        announce(`All ${ids.length} runs of ${demo.title} are stored; opening the comparison.`);
        navigate(paths.compareSet({ runs: ids, demo: demo.id }));
      } else {
        const queued = results.filter((r) => r.job !== null).length;
        const text = `${queued} of ${ids.length} runs of ${demo.title} were submitted as jobs; the rest are stored. Follow them in My jobs, then open the results.`;
        setNote(text);
        announce(text);
        demos.reload();
      }
    } catch (e) {
      setRunError(e);
    } finally {
      setPending(null);
    }
  };

  return (
    <Workspace context={datasetId || null} scroll ownHeading>
      <div className="page ex-page">
        <header className="hero">
          <p className="hero-eyebrow">Experiments</p>
          <h1 className="hero-title">All experiments</h1>
          <p className="hero-lede">
            Each experiment changes one thing {'\u2014'} like the latency (delay) of your orders or the fees {'\u2014'} and keeps everything else the same, so
            you can see what that one thing is worth.
          </p>
          <p className="note-sim">Simulated results on synthetic market data {'\u2014'} not real trading.</p>
        </header>

        <div className="ex-toolbar">
          <label className="ex-dataset">
            <span>Market data</span>
            <select value={datasetId} onChange={(e) => setDatasetId(e.target.value)} disabled={list.length === 0}>
              <option value="">{list.length > 0 ? `Default (${list[0].title})` : 'Default'}</option>
              {list.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
          {access.mode === 'demo' ? (
            <p className="muted ex-demo">
              Public demo: every result opens; running experiments again needs an{' '}
              <button type="button" className="btn-link" onClick={access.openKeyDialog}>
                API key
              </button>
              .
            </p>
          ) : null}
        </div>

        {pending !== null ? <Spinner label="Submitting the experiment's runs" /> : null}
        {note ? (
          <p className="ex-note">
            {note} <Link to={paths.sim({ mine: 1 })}>Open my jobs</Link>
          </p>
        ) : null}
        <ErrorBox error={runError} />

        <section aria-label="Experiments">
          {demos.error ? <ErrorBox error={demos.error} onRetry={demos.reload} /> : null}
          {demos.loading && !demos.data ? <Spinner label="Loading experiments" /> : null}
          {demos.data ? (
            demos.data.length === 0 ? (
              <p className="muted">The server offers no experiments for this market data.</p>
            ) : (
              <div className="card-grid ex-grid">
                {demos.data.map((d) => (
                  <ExperimentCard key={d.id} demo={d} byId={runs.error ? new Map() : byId} pending={pending !== null} onRun={(x) => void runDemo(x)} />
                ))}
              </div>
            )
          ) : null}
        </section>

        <section className="ex-section" aria-labelledby="ex-recent-title">
          <div className="ex-section-head">
            <h2 id="ex-recent-title">Recent results</h2>
            <Link to={paths.runs()}>All runs</Link>
          </div>
          {runs.error ? <ErrorBox error={runs.error} onRetry={runs.reload} /> : null}
          {runs.loading && !runs.data ? <Spinner label="Loading recent results" /> : null}
          {runs.data ? <RecentResults runs={runs.data.items.slice(0, RECENT_RUNS)} titles={titles} /> : null}
        </section>
      </div>
    </Workspace>
  );
}
