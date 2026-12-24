import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../../api/client';
import type { Run } from '../../api/model';
import type { OrderLatencyConfig } from '../../api/types';
import { latencyLabel, strategyName } from '../../components/describe';
import { DASH, fmtDuration, fmtInt, fmtPnl } from '../../components/fmt';
import { runLabelText, useDemoTitles } from '../../components/labels';
import { fmtNsUtc } from '../../components/ns';
import { ErrorBox, MoreInfo, Notice, Spinner, useAsync } from '../../components/ui';
import { GatedButton } from '../../shell/access';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { Workspace } from '../../shell/Workspace';
import { CopyableHash } from './CopyableHash';
import './runs.css';

/** Runs whose order latency is looked up when the list omits their configuration. */
const LATENCY_LOOKUPS = 40;

/**
 * Order latency per run. The list response may omit `config`; for the newest runs without one the
 * run resource is read (a few at a time) so the list can say which latency each run assumed.
 */
function useLatencies(list: readonly Run[] | null): Map<string, OrderLatencyConfig> {
  const missing = (list ?? []).filter((r) => r.config === null).slice(0, LATENCY_LOOKUPS).map((r) => r.run_id);
  const fetched = useAsync(
    async (signal) => {
      const out = new Map<string, OrderLatencyConfig>();
      for (let i = 0; i < missing.length; i += 4) {
        const batch = await Promise.all(missing.slice(i, i + 4).map((id) => api.run(id, { signal }).catch(() => null)));
        for (const r of batch) if (r) out.set(r.run_id, r.config.execution.order_latency);
      }
      return out;
    },
    [missing.join(',')],
  );
  return useMemo(() => {
    const out = new Map(fetched.data ?? []);
    for (const r of list ?? []) if (r.config) out.set(r.run_id, r.config.execution.order_latency);
    return out;
  }, [fetched.data, list]);
}

const PNL_NOTE =
  'Net P&L (profit and loss) is realized + unrealized \u2212 fees at the last sample, in quote currency, under each run\u2019s own assumptions. It is not comparable across datasets. Equal result hashes mean byte-identical tapes, fills and equity samples. A run is identified by the hash of its inputs, so repeating an experiment returns the same run.';

function signClass(x: number | null): string | undefined {
  return x === null ? undefined : x > 0 ? 'up' : x < 0 ? 'down' : undefined;
}

/** "3 hours ago", from a nanosecond Unix timestamp; the exact UTC time goes in the title. */
function relativeTime(ns: string | number, now = Date.now()): string {
  const ms = Number(BigInt(ns) / 1_000_000n);
  const s = Math.round((now - ms) / 1000);
  if (s < 45) return 'just now';
  const steps: [number, string][] = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [2592000, 'month'], [31536000, 'year']];
  let unit = 'minute';
  let size = 60;
  for (const [n, name] of steps) if (s >= n * 0.9) [size, unit] = [n, name];
  const v = Math.max(1, Math.round(s / size));
  return `${v} ${unit}${v === 1 ? '' : 's'} ago`;
}

/** The study prefix of a demo run label (`cost_of_latency: 1 ms …`). */
const STUDY_LABEL = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+): (.+)$/;

/** The headline study: Home and the experiment page are about this pair (1 ms vs 50 ms). */
const FEATURED_STUDY = 'cost_of_latency';

interface Group {
  /** The study id, or `OTHER` for runs whose label names no study. */
  key: string;
  runs: Run[];
}

const OTHER = 'other';

/** Runs grouped by the study (experiment family) in their label, the latency study first. */
function groupByStudy(list: readonly Run[]): Group[] {
  const groups = new Map<string, Group>();
  for (const r of list) {
    const key = STUDY_LABEL.exec(r.label ?? '')?.[1] ?? OTHER;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, runs: [] }));
    g.runs.push(r);
  }
  for (const g of groups.values()) g.runs.sort((a, b) => (a.label ?? '').localeCompare(b.label ?? '', 'en', { numeric: true }));
  const rank = (g: Group) => (g.key === FEATURED_STUDY ? 0 : g.key === OTHER ? 2 : 1);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

/** "Cost of latency" for a study id, from the demo titles or the id in words. */
function studyTitle(key: string, titles: ReadonlyMap<string, string>): string {
  if (key === OTHER) return 'Other results';
  const words = key.replace(/_/g, ' ');
  return titles.get(key) ?? words[0].toUpperCase() + words.slice(1);
}

function RunRow({
  run,
  latency,
  compare,
  pickIndex,
  onPick,
  tools,
}: {
  run: Run;
  latency: OrderLatencyConfig | undefined;
  compare: boolean;
  pickIndex: number;
  onPick: () => void;
  /** Experiment actions (detailed mode). */
  tools: ReactNode;
}) {
  const titles = useDemoTitles();
  const detail = useDetail();
  // Within a study card the study prefix is the card's heading; the row says what differs.
  const label = run.label
    ? STUDY_LABEL.exec(run.label)?.[2].replace(/\b([Rr])isk-adverse\b/g, '$1isk-averse') ?? runLabelText(run.label, titles)
    : `Run ${run.run_id.slice(0, 8)}`;
  const utc = `${fmtNsUtc(run.created_at_ns, 0)} UTC`;
  return (
    <li className={`runs-row${pickIndex >= 0 ? ' is-picked' : ''}`}>
      {compare ? (
        <label className="runs-pick">
          <input
            type="checkbox"
            checked={pickIndex >= 0}
            onChange={onPick}
            aria-label={`Pick run ${run.label ?? run.run_id} for comparison`}
          />
          <span className="runs-pick-tag" aria-hidden="true">{pickIndex === 0 ? 'A' : pickIndex === 1 ? 'B' : ''}</span>
        </label>
      ) : null}
      <div className="runs-row-main">
        <Link className="runs-row-title" to={paths.run(run.run_id)} title={run.label ? `${run.label} (run ${run.run_id})` : `Run ${run.run_id}`}>
          {label}
        </Link>
        <div className="runs-row-meta">
          <span className="runs-chip">
            {strategyName(run.strategy_kind)}
            {run.interval_ns !== null ? <span className="muted"> · every {fmtDuration(run.interval_ns)}</span> : null}
          </span>
          <span title={`${run.dataset.id} v${run.dataset.version}`}>{run.dataset.id.replace(/[-_]+/g, ' ')} data</span>
          <span className="muted" title={utc}>{relativeTime(run.created_at_ns)}</span>
          <span className="muted">
            {fmtInt(run.counts.fills)} of {fmtInt(run.counts.orders)} orders filled
          </span>
          {detail === 'detailed' ? (
            <span className="muted mono">delay {latency ? latencyLabel(latency) : DASH}</span>
          ) : null}
        </div>
        {detail === 'detailed' ? (
          <div className="runs-row-ids detail-only">
            <CopyableHash value={run.run_id} label="run id" />
            <span className="muted mono">result {run.result_sha256.slice(0, 12)}</span>
            <span className="muted mono">{run.platform}{run.canonical ? ' (canonical)' : ''}</span>
            <span className="muted mono">{utc}</span>
          </div>
        ) : null}
      </div>
      <div className="runs-row-pnl">
        <span className={`runs-pnl ${signClass(run.metrics.net_pnl) ?? ''}`}>{fmtPnl(run.metrics.net_pnl, 2)}</span>
        <span className="muted runs-pnl-label">net P&amp;L</span>
      </div>
      <div className="runs-row-links">
        <Link to={paths.comparePair(run.run_id)}>Compare with…</Link>
        <Link to={paths.riskRun(run.run_id)}>Risk</Link>
        <Link to={paths.report(run.run_id)}>Report</Link>
        {detail === 'detailed' ? tools : null}
      </div>
    </li>
  );
}

function DeleteExperiment({ experimentId, name, onDeleted }: { experimentId: string; name: string; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const confirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      await api.deleteExperiment(experimentId);
      setConfirming(false);
      onDeleted();
    } catch (e) {
      setError(e);
    } finally {
      setDeleting(false);
    }
  };
  return (
    <>
      {confirming ? (
        <span className="row" role="group" aria-label={`Confirm deleting the experiment ${name}`}>
          <span>Delete this experiment?</span>
          <GatedButton scope="run" className="btn-danger" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? 'Deleting' : 'Confirm delete'}
          </GatedButton>
          <button type="button" onClick={() => setConfirming(false)} disabled={deleting}>Cancel</button>
        </span>
      ) : (
        <GatedButton scope="run" className="btn-danger runs-delete" onClick={() => setConfirming(true)} aria-label={`Delete the experiment ${name}`}>
          Delete
        </GatedButton>
      )}
      {error !== null ? <ErrorBox error={error} /> : null}
    </>
  );
}

export default function RunsPage() {
  const runs = useAsync((signal) => api.runs({}, { signal }), []);
  const titles = useDemoTitles();
  const detail = useDetail();
  const [compare, setCompare] = useState(false);
  // In pick order: the first is scenario A, the second scenario B.
  const [picked, setPicked] = useState<string[]>([]);

  const list = runs.data?.items ?? null;
  // A picked run can disappear (its experiment deleted); only offer comparison for runs still listed.
  const live = picked.filter((id) => list?.some((r) => r.run_id === id));
  const latencies = useLatencies(detail === 'detailed' ? list : null);
  const groups = useMemo(() => (list ? groupByStudy(list) : []), [list]);
  // The latency pair (1 ms, 50 ms), offered first wherever a comparison starts.
  const featured = groups.find((g) => g.key === FEATURED_STUDY && g.runs.length === 2)?.runs ?? null;

  const toggle = (runId: string) =>
    setPicked((p) => (p.includes(runId) ? p.filter((id) => id !== runId) : [...p, runId]));

  const pickNote =
    live.length === 0
      ? 'Tick two runs to compare them.'
      : live.length === 1
        ? 'Run A picked; tick one more for B.'
        : live.length === 2
          ? 'A and B picked.'
          : `${live.length} runs picked.`;

  return (
    <Workspace context={null} scroll ownHeading>
      <div className="page runs-page">
        <header className="hero">
          <h1 className="hero-title">Results</h1>
          <p className="hero-lede">Every simulation stored on this server. Pick one to see what happened.</p>
          <div className="runs-hero-actions">
            <button
              type="button"
              className={compare ? 'cta-secondary is-on' : 'cta-secondary'}
              aria-pressed={compare}
              onClick={() => {
                if (!compare && picked.length === 0 && featured) setPicked(featured.map((r) => r.run_id));
                setCompare((c) => !c);
              }}
            >
              {compare ? 'Done comparing' : 'Compare'}
            </button>
            <Link className="cta" to={paths.strategy()}>New simulation</Link>
          </div>
        </header>
        <p className="note-sim">Simulated results on synthetic market data — not real trading.</p>

        {compare ? (
          <div className="runs-compare-bar card" role="region" aria-label="Compare runs">
            <span>{pickNote}</span>
            <span className="runs-compare-actions">
              {live.length === 2 ? (
                <button type="button" onClick={() => setPicked([live[1], live[0]])}>Swap A and B</button>
              ) : null}
              {live.length === 2 ? (
                <Link className="btn btn-primary" to={paths.comparePair(live[0], live[1])}>Compare A with B</Link>
              ) : null}
              {live.length >= 2 ? (
                <Link className="btn" to={paths.compareSet({ runs: live })}>Compare {live.length} runs as a set</Link>
              ) : null}
            </span>
          </div>
        ) : null}

        {runs.error ? <ErrorBox error={runs.error} onRetry={runs.reload} /> : null}
        {runs.loading && !list ? <Spinner label="Loading results" /> : null}
        {runs.data?.incomplete ? (
          <Notice tag="List incomplete">First {fmtInt(runs.data.items.length)} runs shown; older runs are not listed here.</Notice>
        ) : null}
        {list && list.length === 0 ? (
          <div className="card runs-empty">
            <p>No simulations are stored yet.</p>
            <Link className="cta" to={paths.strategy()}>Run your first simulation</Link>
          </div>
        ) : null}

        {groups.length > 0 ? (
          <div className="runs-groups">
            {groups.map((g) => {
              const name = studyTitle(g.key, titles);
              const pair = g.key === FEATURED_STUDY ? featured : null;
              return (
                <section
                  key={g.key}
                  className={`runs-group${pair ? ' is-featured' : ''}`}
                  aria-labelledby={`runs-group-${g.key}`}
                >
                  <header className="runs-group-head">
                    <h2 id={`runs-group-${g.key}`} className="runs-group-title">
                      {name}
                      <span className="muted runs-group-count">
                        {g.runs.length} run{g.runs.length === 1 ? '' : 's'}
                      </span>
                    </h2>
                    {pair ? (
                      <Link className="cta runs-group-cta" to={paths.comparePair(pair[0].run_id, pair[1].run_id)}>
                        Compare 1 ms with 50 ms delay
                      </Link>
                    ) : null}
                  </header>
                  {pair ? (
                    <p className="muted runs-group-lede">
                      The same strategy on the same data; only the latency (delay) differs. This is the pair the home page is about.
                    </p>
                  ) : null}
                  <ul className="runs-list card">
                    {g.runs.map((r) => (
                      <RunRow
                        key={r.run_id}
                        run={r}
                        latency={latencies.get(r.run_id)}
                        tools={
                          r.experiment_id ? (
                            <DeleteExperiment
                              experimentId={r.experiment_id}
                              name={r.label ? runLabelText(r.label, titles) : r.run_id}
                              onDeleted={runs.reload}
                            />
                          ) : null
                        }
                        compare={compare}
                        pickIndex={live.indexOf(r.run_id)}
                        onPick={() => toggle(r.run_id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : null}

        <div className="runs-foot">
          <button type="button" className="cta-secondary" onClick={runs.reload} disabled={runs.loading}>Reload</button>
        </div>
        <MoreInfo summary="What do these numbers mean?">
          <p>{PNL_NOTE}</p>
        </MoreInfo>
      </div>
    </Workspace>
  );
}
