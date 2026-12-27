import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { api, ApiError, saveDownload, saveText } from '../../api/client';
import { isBucketed, type DatasetVersion, type RunDetail } from '../../api/model';
import type {
  DatasetManifest, EngineStateCheck, EquitySample, FillRecord, InstrumentMeta, Metrics, OrderOutcome, OrderRecord, Side,
} from '../../api/types';
import { JsonBlock, Pager, QuantileTable } from '../../components/data';
import { DataTable, type Column } from '../../components/DataTable';
import { latencyLabel, ORDER_OUTCOMES, OUTCOME_MEANING, strategyName, tifLabel } from '../../components/describe';
import {
  DASH, fmtDuration, fmtInt, fmtMoney, fmtPct, fmtPnl, fmtPrice, fmtQty, fmtTicks,
} from '../../components/fmt';
import { reasonText, runLabelText, useDemoTitles } from '../../components/labels';
import { digitsForUnit, fmtNsUtc } from '../../components/ns';
import { useMediaQuery } from '../../components/PaneTabs';
import { SplitPane, type Pane } from '../../components/SplitPane';
import { Tabs } from '../../components/Tabs';
import { cssVar } from '../../components/theme';
import { Term } from '../../components/Tooltip';
import {
  BasisBadge, ClockText, Empty, ErrorBox, MoreInfo, Notice, Panel, Pill, SideBadge, Spinner, Stat,
  TimeDigitsContext, useAsync,
} from '../../components/ui';
import type { AsyncResult } from '../../components/ui';
import { useAccess } from '../../shell/access';
import { useDetail } from '../../shell/settings';
import { paths } from '../../shell/paths';
import { Workspace } from '../../shell/Workspace';
import { outcomeTone, words } from '../forensics/labels';
import { CopyableHash } from './CopyableHash';
import { lastPerSecond, TimeSeriesChart } from './TimeSeriesChart';
import type { ChartSeries } from './TimeSeriesChart';
import './runs.css';

const PAGE_SIZE = 100;

/** The width below which SplitPane stacks its panes in one scrolling flow. */
const STACK_QUERY = '(max-width: 959px)';

/** Equity points requested per chart; longer runs come back as DOWNSAMPLED buckets. */
const EQUITY_POINTS = 2000;

const ATTRIBUTION =
  'Charts on run pages use TradingView Lightweight Charts\u2122, Copyright (c) 2025 TradingView, Inc. https://www.tradingview.com/';

type RunTab = 'metrics' | 'charts' | 'fills' | 'manifest' | 'engine';

/** Independent requests keep one missing resource from hiding the rest of a stored run. */
function LoadState<T>({ result, label }: { result: AsyncResult<T>; label: string }) {
  return (
    <>
      {result.loading ? <Spinner label={label} /> : null}
      {result.error ? <ErrorBox error={result.error} onRetry={result.reload} /> : null}
    </>
  );
}

/** Quantity text; without the instrument the raw base-unit value (the unit goes in the header). */
function quantity(value: number | null, instrument: InstrumentMeta | null): string {
  if (value === null) return DASH;
  return instrument ? fmtQty(value, instrument) : String(value);
}

/** Price text; without the instrument the raw tick value (the unit goes in the header). */
function price(value: number | null, instrument: InstrumentMeta | null): string {
  if (value === null) return DASH;
  return instrument ? fmtPrice(value, instrument) : String(value);
}

function signClass(x: number | null | undefined): string | undefined {
  return x === null || x === undefined ? undefined : x > 0 ? 'up' : x < 0 ? 'down' : undefined;
}

export default function RunOverviewPage() {
  const { runId = '' } = useParams();
  return runId ? (
    <RunOverview key={runId} runId={runId} />
  ) : (
    <Workspace context={null} scroll>
      <Empty>No run id in this address.</Empty>
    </Workspace>
  );
}

/** The answer to "how did it go?" in one plain sentence, computed from the run's own metrics. */
function pnlSentence(m: Pick<Metrics, 'net_pnl' | 'fees'>): string {
  const net = m.net_pnl;
  const gross = net + m.fees;
  const amount = (x: number) => fmtMoney(Math.abs(x), 2);
  const head =
    Math.abs(net) < 0.005
      ? 'This simulation broke even after fees.'
      : `This simulation ${net > 0 ? 'made' : 'lost'} ${amount(net)} (quote currency) after fees.`;
  if (Math.abs(m.fees) < 0.005) return `${head} It paid no fees.`;
  const flat = Math.abs(gross) < 0.1 * Math.max(Math.abs(net), Math.abs(m.fees));
  const before = flat
    ? `Before fees it was roughly flat (${fmtPnl(gross, 2)})`
    : `Before fees it ${gross > 0 ? 'made' : 'lost'} ${amount(gross)}`;
  const fees =
    m.fees < 0
      ? `rebates of ${amount(m.fees)} added to it`
      : flat || (gross > 0) !== (net > 0)
        ? `fees of ${amount(m.fees)} made the difference`
        : `fees took ${amount(m.fees)}`;
  return `${head} ${before}; ${fees}.`;
}

function RunOverview({ runId }: { runId: string }) {
  const run = useAsync((signal) => api.run(runId, { signal }), [runId]);
  const access = useAccess();
  const rawLabel = run.data?.label ?? '';
  const label = runLabelText(rawLabel, useDemoTitles());
  return (
    <Workspace
      context={label || runId}
      scroll
      ownHeading
      toolbar={
        <>
          <Link className="btn" to={paths.runs()}>← All results</Link>
          {/* Downloads and rarer actions behind one disclosure. */}
          <details className="ws-more">
            <summary title="Downloads, sweep from this run, new simulation from this run, reload">More actions</summary>
            <div className="ws-more-body">
              <DownloadButtons runId={runId} disabled={!run.data} />
              {run.data ? <Link className="btn" to={paths.sweepForm(runId)}>Sweep from this run</Link> : null}
              {run.data ? <Link className="btn" to={paths.strategy({ from: runId })}>New simulation from this run</Link> : null}
              <button type="button" onClick={run.reload} disabled={run.loading}>Reload run</button>
            </div>
          </details>
        </>
      }
    >
      <div className="page run-page">
        {run.error instanceof ApiError && run.error.status === 404 && access.mode !== 'research' ? (
          <>
            <h1 className="hero-title">Result not found</h1>
            <Empty>
              Run <span className="mono">{runId}</span> was not found. It may be private to a workspace: runs created with
              an API key are visible only with that workspace&apos;s key.{' '}
              <button type="button" onClick={access.openKeyDialog}>Enter API key</button>
            </Empty>
          </>
        ) : (
          <LoadState result={run} label="Loading the result" />
        )}
        {run.data ? <RunContents run={run.data} label={label} /> : null}
      </div>
    </Workspace>
  );
}

/** Report and bundle downloads: reads, allowed anonymously; the key travels as a header, never in a URL. */
function DownloadButtons({ runId, disabled }: { runId: string; disabled: boolean }) {
  const [pending, setPending] = useState<'report' | 'export' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const download = async (what: 'report' | 'export') => {
    setPending(what);
    setError(null);
    try {
      if (what === 'report') saveText(await api.runReport(runId), `run-${runId}-report.md`);
      else saveDownload(await api.runExport(runId));
    } catch (e) {
      setError(e);
    } finally {
      setPending(null);
    }
  };
  return (
    <>
      <button type="button" onClick={() => void download('report')} disabled={disabled || pending !== null}>
        {pending === 'report' ? 'Downloading report\u2026' : 'Download report (.md)'}
      </button>
      <button type="button" onClick={() => void download('export')} disabled={disabled || pending !== null}>
        {pending === 'export' ? 'Downloading run\u2026' : 'Download run (.bbz)'}
      </button>
      {error !== null ? <ErrorBox error={error} /> : null}
    </>
  );
}

function RunContents({ run, label }: { run: RunDetail; label: string }) {
  // The instrument and clock precision of the exact dataset version this run used.
  const dataset = useAsync(
    (signal) => api.datasetVersion(run.dataset.id, run.dataset.version, { signal }),
    [run.dataset.id, run.dataset.version],
  );
  const manifest = dataset.data?.manifest ?? null;
  const instrument = manifest?.instrument ?? null;
  const digits = manifest ? digitsForUnit(manifest.timestamps.input_unit) : 9;
  const [tab, setTab] = useState<RunTab>('metrics');
  const detail = useDetail();
  // Below 960 px the panes stack in one scrolling flow; the blotter and details each take one
  // screen of the scroller.
  const narrow = useMediaQuery(STACK_QUERY);
  const ordersRef = useRef<HTMLElement>(null);
  const [params] = useSearchParams();
  const returning = useRef(params.get('order') !== null);
  // Back from an order: bring the blotter, not the summary, into view.
  useEffect(() => {
    if (!returning.current) return;
    returning.current = false;
    ordersRef.current?.scrollIntoView({ block: 'start' });
    if (!narrow) return;
    const root = ordersRef.current?.querySelector<HTMLElement>('.split-stack');
    const pane = root?.querySelector<HTMLElement>('[data-pane="orders"]');
    if (root && pane) root.scrollTop = pane.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
  }, [narrow]);

  const panes: Pane[] = [
    {
      id: 'orders',
      label: 'Order blotter',
      defaultSize: '55%',
      minSize: '30%',
      stackHeight: '100%',
      content: <OrdersBlotter runId={run.run_id} instrument={instrument} />,
    },
    {
      id: 'details',
      label: 'Run details',
      defaultSize: '45%',
      minSize: '25%',
      collapsible: true,
      stackHeight: '100%',
      content: (
        <Tabs<RunTab>
          label="Run details"
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'metrics', label: 'All figures' },
            { id: 'charts', label: 'Equity & position' },
            { id: 'fills', label: 'Fills', count: fmtInt(run.counts.fills) },
            { id: 'manifest', label: 'Reproducibility' },
            { id: 'engine', label: 'Engine cross-check' },
          ]}
        >
          {tab === 'metrics' ? <RunMetrics metrics={run.metrics} instrument={instrument} /> : null}
          {tab === 'charts' ? <AccountCharts runId={run.run_id} instrument={instrument} /> : null}
          {tab === 'fills' ? <FillsTable runId={run.run_id} instrument={instrument} /> : null}
          {tab === 'manifest' ? <Manifest run={run} dataset={dataset} /> : null}
          {tab === 'engine' ? (
            <EngineCheck
              check={run.engine_check}
              instrument={instrument}
              partialFill={run.config.execution.exchange_model === 'partial_fill'}
            />
          ) : null}
        </Tabs>
      ),
    },
  ];
  const m = run.metrics;
  const markout = m.markouts.length > 0 ? m.markouts[0] : null;
  const latency = latencyLabel(run.config.execution.order_latency);
  const next: { to: string; title: string; text: string; primary?: boolean }[] = [
    { to: paths.bookRun(run.run_id), title: 'Replay this run', text: 'Watch the order book move and see each order appear, wait and fill.', primary: true },
    { to: '#run-orders', title: 'Inspect an order', text: 'Pick any order below to read its story, step by step.' },
    { to: paths.riskRun(run.run_id), title: 'Risk & P&L', text: 'Drawdowns, exposure and where the profit or loss came from.' },
    { to: paths.report(run.run_id), title: 'Report', text: 'A shareable write-up of this result.' },
    { to: paths.comparePair(run.run_id), title: 'Compare', text: 'Put this result next to another and see what changed.' },
  ];

  return (
    <TimeDigitsContext.Provider value={digits}>
      <header className="hero run-hero">
        <p className="hero-eyebrow">
          Result · {strategyName(run.strategy_kind)} on {run.dataset.id.replace(/[-_]+/g, ' ')} data
        </p>
        <h1 className="hero-title" title={run.label ?? undefined}>{label || `Run ${run.run_id.slice(0, 8)}`}</h1>
        <p className="hero-lede run-answer">{pnlSentence(m)}</p>
        <p className="note-sim">Simulated results on synthetic market data — not real trading.</p>
        {detail === 'detailed' ? (
          <p className="detail-only run-ids">
            <CopyableHash value={run.run_id} label="run id" />
            <span className="muted mono">{run.dataset.id} v{run.dataset.version} · latency {latency}</span>
          </p>
        ) : null}
      </header>

      <div className="kpi-row run-kpis" aria-label="Run key figures">
        <div className="kpi">
          <span className="kpi-label">Net P&amp;L</span>
          <span className={`kpi-value ${signClass(m.net_pnl) ?? ''}`}>{fmtPnl(m.net_pnl, 2)}</span>
          <span className="kpi-sub">profit and loss after fees, quote currency</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Orders filled</span>
          <span className="kpi-value">{fmtInt(m.orders_filled)}</span>
          <span className="kpi-sub">of {fmtInt(m.orders_submitted)} sent · {fmtInt(m.fill_count)} fills (trades)</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Fill rate</span>
          <span className="kpi-value">{fmtPct(m.fill_ratio_orders)}</span>
          <span className="kpi-sub">orders that traded at least once</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Fees</span>
          <span className="kpi-value">{fmtMoney(m.fees, 2)}</span>
          <span className="kpi-sub">paid to the exchange; negative is a rebate</span>
        </div>
        {detail === 'detailed' ? (
          <>
            <div className="kpi detail-only">
              <span className="kpi-label">Realized P&amp;L</span>
              <span className={`kpi-value ${signClass(m.realized_pnl) ?? ''}`}>{fmtPnl(m.realized_pnl, 2)}</span>
              <span className="kpi-sub">before fees</span>
            </div>
            <div className="kpi detail-only">
              <span className="kpi-label"><Term term="markout">Markout</Term> {markout ? `+${fmtDuration(markout.horizon_ns)}` : ''}</span>
              <span className={`kpi-value ${signClass(markout?.mean_ticks) ?? ''}`}>{fmtTicks(markout ? markout.mean_ticks : null)}</span>
              <span className="kpi-sub">{markout ? `ticks · ${fmtInt(markout.fills)} measured fills` : 'no horizon recorded'}</span>
            </div>
            <div className="kpi detail-only">
              <span className="kpi-label"><Term term="spread_capture">Spread capture</Term></span>
              <span className="kpi-value">{fmtTicks(m.spread_capture_ticks)}</span>
              <span className="kpi-sub">ticks · maker fills</span>
            </div>
            <div className="kpi detail-only">
              <span className="kpi-label"><Term term="drawdown">Max drawdown</Term></span>
              <span className="kpi-value">{fmtMoney(m.max_drawdown, 2)}</span>
              <span className="kpi-sub">quote · sampled equity</span>
            </div>
          </>
        ) : null}
      </div>

      <section className="card run-equity" aria-labelledby="run-equity-title">
        <h2 id="run-equity-title" className="run-section-title">Account value over time</h2>
        <p className="muted">Net equity (profit and loss so far, after fees) through the simulated session.</p>
        <EquityChart runId={run.run_id} />
      </section>

      <section aria-labelledby="run-next-title" className="run-next">
        <h2 id="run-next-title" className="run-section-title">What next?</h2>
        <div className="card-grid">
          {next.map((n) =>
            n.to.startsWith('#') ? (
              <a key={n.title} className="card card-link" href={n.to}>
                <strong>{n.title} →</strong>
                <span className="muted">{n.text}</span>
              </a>
            ) : (
              <Link key={n.title} className={`card card-link${n.primary ? ' run-next-primary' : ''}`} to={n.to}>
                <strong>{n.title} →</strong>
                <span className="muted">{n.text}</span>
              </Link>
            ),
          )}
        </div>
      </section>

      <MoreInfo summary="How this was simulated">
        <p>
          The strategy ({strategyName(run.strategy_kind)}) was replayed against the{' '}
          <Link to={paths.dataset(run.dataset.id)}>{run.dataset.id}</Link> order-book data (version {run.dataset.version}),
          with an order latency (delay) of {latency}. Queue position — how much is ahead of an order at its price — cannot be
          seen in Level-2 data, so it is estimated by a model; fills are simulated, never sent to an exchange, and do not move
          the replayed prices.
        </p>
        <p>
          Net P&amp;L is realized + unrealized − fees at the last account sample, in quote currency. It depends on this
          run&apos;s assumptions and is not comparable across datasets. Identical inputs on the same platform reproduce the
          same result hash.
        </p>
      </MoreInfo>

      <section id="run-orders" ref={ordersRef} className="run-orders" aria-labelledby="run-orders-title">
        <h2 id="run-orders-title" className="run-section-title">Every order</h2>
        <p className="muted">Open any order to read what happened to it. The side panel holds every figure, the fills and the reproducibility record.</p>
        <div className="run-split">
          <SplitPane id="forensics.run" panes={panes} />
        </div>
      </section>
    </TimeDigitsContext.Provider>
  );
}

/** The equity line alone, for the summary; the full account charts sit in the details tabs. */
function EquityChart({ runId }: { runId: string }) {
  const equity = useAsync((signal) => api.equity(runId, { max_points: EQUITY_POINTS }, { signal }), [runId]);
  const page = equity.data;
  const series = useMemo((): ChartSeries[] | null => {
    if (!page) return null;
    const points = isBucketed(page)
      ? lastPerSecond(page.items, (b) => b.last, (b) => b.t1_ns)
      : lastPerSecond(page.items as EquitySample[], (s) => s.equity, (s) => s.ts);
    return [{ id: 'equity', label: 'Net equity (quote)', color: cssVar('--accent'), points }];
  }, [page]);
  return (
    <>
      <LoadState result={equity} label="Loading the account value" />
      {series && series[0].points.length > 0 ? (
        <TimeSeriesChart series={series} formatValue={(v) => fmtPnl(v, 2)} ariaLabel="Simulated net equity over time after dataset origin" />
      ) : page ? (
        <Empty>No account samples were recorded.</Empty>
      ) : null}
      <p className="note run-attrib">{ATTRIBUTION}</p>
    </>
  );
}

function Manifest({ run, dataset }: { run: RunDetail; dataset: AsyncResult<DatasetVersion & { manifest: DatasetManifest }> }) {
  const version = dataset.data;
  return (
    <Panel title="Reproducibility manifest" fill>
      <div className="col">
        <dl className="kv">
          <dt>Label</dt><dd>{run.label ?? <span className="dim">unlabelled</span>}</dd>
          <dt>Run id</dt><dd><CopyableHash value={run.run_id} label="run id" /></dd>
          <dt>Config fingerprint</dt><dd><CopyableHash value={run.fingerprint} label="config fingerprint" /></dd>
          <dt>Result SHA-256</dt><dd><CopyableHash value={run.result_sha256} label="result SHA-256" /></dd>
          <dt>Summary SHA-256</dt><dd className="mono wrap-anywhere">{run.summary_sha256}</dd>
          <dt>Bundle SHA-256</dt><dd className="mono wrap-anywhere">{run.bundle?.sha256 ?? 'no bundle recorded'}</dd>
          <dt>BlackBox / contract</dt><dd className="mono">{run.blackbox_version} / v{run.contract_version}</dd>
          <dt>Simulation revision</dt><dd className="mono">{run.simulation_revision}</dd>
          <dt>Engine</dt><dd className="mono">{run.engine.name} {run.engine.version}</dd>
          <dt>Engine features</dt><dd className="mono">{run.engine.features.join(', ') || DASH}</dd>
          <dt>Dataset id / version</dt><dd className="mono wrap-anywhere"><Link to={paths.dataset(run.dataset.id)}>{run.dataset.id}</Link> v{run.dataset.version}</dd>
          <dt>Dataset events SHA-256</dt><dd className="mono wrap-anywhere">{run.dataset.events_sha256}</dd>
          <dt>Dataset origin</dt><dd className="mono">{fmtNsUtc(run.dataset.origin_ns, 9)}</dd>
          <dt>Platform</dt><dd className="mono">{run.platform}{run.canonical ? ' (canonical)' : ''}</dd>
          <dt>Build profile</dt><dd className="mono">{run.build_profile}</dd>
          <dt>Seed</dt><dd className="mono">{run.config.seed}</dd>
          <dt>Created</dt><dd className="mono">{fmtNsUtc(run.created_at_ns, 0)}</dd>
          <dt>Wall time</dt><dd className="mono">{fmtDuration(run.wall_time_ms * 1_000_000)}</dd>
          <dt>Strategy ticks / tape events</dt><dd className="mono">{fmtInt(run.counts.ticks)} / {fmtInt(run.counts.tape_events)}</dd>
          <dt>Orders / fills / equity samples</dt><dd className="mono">{fmtInt(run.counts.orders)} / {fmtInt(run.counts.fills)} / {fmtInt(run.counts.equity_samples)}</dd>
        </dl>
        <p className="note">Identical inputs on the same platform reproduce the same result hash. Config identity covers the contract version, engine name and version, dataset hash, full configuration and seed; labels and wall-clock timing are not hashed.</p>
        <JsonBlock summary="Full run configuration (JSON)" value={run.config} />
        <h3 className="run-subhead">Dataset instrument</h3>
        <div className="row">
          <button type="button" onClick={dataset.reload} disabled={dataset.loading}>Reload dataset version</button>
        </div>
        <LoadState result={dataset} label="Loading instrument for price and quantity formatting" />
        {version ? (
          <p className="mono">
            v{version.version} · {version.manifest.source.symbol} · tick {version.manifest.instrument.tick_size} · lot {version.manifest.instrument.lot_size} · contract size {version.manifest.instrument.contract_size}
          </p>
        ) : <p className="note">Until the instrument is available, prices are explicitly shown in ticks and quantities in base units.</p>}
      </div>
    </Panel>
  );
}

function EngineCheck({ check: c, instrument, partialFill }: { check: EngineStateCheck; instrument: InstrumentMeta | null; partialFill: boolean }) {
  const qtyUnit = instrument ? '' : ' (base units)';
  return (
    <Panel title="Engine cross-check" basis="modeled" fill>
      <div className="col">
            <div className="row">
              <Pill tone={c.agrees ? 'ok' : 'warn'}>{c.agrees ? 'agrees' : 'disagrees'}</Pill>
              <span className="note">BlackBox ledger versus the engine's final local-side account state.</span>
            </div>
            {!c.agrees ? <Notice tag="DISAGREES">{partialFill ? 'Disagreement under the partial-fill model is expected; the engine note below explains why.' : 'The final ledger and engine state do not agree. Review the engine note below.'}</Notice> : null}
            <table className="table">
              <thead><tr><th scope="col">Measure</th><th scope="col" className="num">Ledger</th><th scope="col" className="num">Engine</th></tr></thead>
              <tbody>
                <tr><th scope="row">Position{qtyUnit}</th><td className="num">{quantity(c.ledger_position, instrument)}</td><td className="num">{quantity(c.engine_position, instrument)}</td></tr>
                <tr><th scope="row">Cash / balance (quote, before fees)</th><td className="num">{fmtPnl(c.ledger_cash, 4)}</td><td className="num">{fmtPnl(c.engine_balance, 4)}</td></tr>
                <tr><th scope="row">Fees (quote)</th><td className="num">{fmtMoney(c.ledger_fees, 4)}</td><td className="num">{fmtMoney(c.engine_fee, 4)}</td></tr>
                <tr><th scope="row">Fill / trade count</th><td className="num">{fmtInt(c.ledger_fills)}</td><td className="num">{fmtInt(c.engine_num_trades)}</td></tr>
              </tbody>
            </table>
            {c.note !== '' ? <p className="note run-engine-note">{c.note}</p> : <p className="note">No engine note.</p>}
      </div>
    </Panel>
  );
}

function MetricGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="col"><h3 className="run-subhead">{title}</h3><div className="stats">{children}</div></section>;
}

function RunMetrics({ metrics: m, instrument: inst }: { metrics: Metrics; instrument: InstrumentMeta | null }) {
  const orders = [
    ['Intended', m.orders_intended], ['Submitted', m.orders_submitted],
    ['Risk blocked', m.orders_risk_blocked], ['Refused', m.orders_refused],
    ['Filled', m.orders_filled], ['Partially filled', m.orders_partially_filled],
    ['Cancelled', m.orders_canceled], ['Expired', m.orders_expired],
    ['Working at end', m.orders_working_at_end], ['Cancels sent', m.cancels_sent],
    ['Cancels rejected', m.cancels_rejected],
  ] as const;
  const baseUnits = inst ? '' : ' (base units)';
  return (
    <Panel title="Run metrics" basis="derived" fill caption={`Arithmetic over the simulated tape, fills and sampled account state. Missing measurements are shown as ${DASH}, never as zero.`}>
      <div className="col">
        <MetricGroup title="Orders">{orders.map(([label, value]) => <Stat key={label} label={label} value={fmtInt(value)} />)}</MetricGroup>
        <MetricGroup title="Fills and activity">
          <Stat label="Simulated fills" value={fmtInt(m.fill_count)} />
          <Stat label="Maker fills" value={fmtInt(m.maker_fill_count)} />
          <Stat label="Taker fills" value={fmtInt(m.taker_fill_count)} />
          <Stat label={<Term term="fill_ratio">Order fill ratio</Term>} value={fmtPct(m.fill_ratio_orders)} hint="At least one fill / submitted orders" />
          <Stat label="Quantity fill ratio" value={fmtPct(m.fill_ratio_qty)} />
          <Stat label={`Volume${baseUnits}`} value={quantity(m.volume, inst)} />
          <Stat label={<>Turnover <span className="unit">quote</span></>} value={fmtMoney(m.turnover, 4)} />
        </MetricGroup>
        <section className="col">
          <h3 className="run-subhead">Timing quantiles</h3>
          <QuantileTable label="Timing quantiles" rows={[
            { label: 'Order age (exchange)', q: m.order_age_ns, fmt: fmtDuration },
            { label: 'Arrival to first fill (exchange)', q: m.time_to_first_fill_ns, fmt: fmtDuration },
            { label: 'Entry latency', q: m.entry_latency_ns, fmt: fmtDuration },
            { label: 'Response latency', q: m.response_latency_ns, fmt: fmtDuration },
            { label: 'New-order round trip (local)', q: m.round_trip_ns, fmt: fmtDuration },
          ]} />
        </section>
        <MetricGroup title={`Inventory${baseUnits}`}>
          <Stat label="Final position" value={quantity(m.final_position, inst)} />
          <Stat label="Maximum long" value={quantity(m.max_long, inst)} />
          <Stat label="Maximum short" value={quantity(m.max_short, inst)} />
          <Stat label="Mean absolute position" value={quantity(m.mean_abs_position, inst)} hint="Over account samples" />
        </MetricGroup>
        <MetricGroup title="P&L (quote)">
          <Stat label="Realized P&L" value={fmtPnl(m.realized_pnl, 4)} hint="Before fees" />
          <Stat label="Unrealized P&L" value={fmtPnl(m.unrealized_pnl, 4)} />
          <Stat label={<Term term="fees">Fees</Term>} value={fmtMoney(m.fees, 4)} hint="Negative is a rebate" />
          <Stat label="Net P&L" value={fmtPnl(m.net_pnl, 4)} hint="Realized + unrealized − fees, last sample" />
        </MetricGroup>
        <MetricGroup title="Execution quality">
          <Stat label={<><Term term="spread_capture">Spread capture</Term> <span className="unit">quote</span></>} value={fmtPnl(m.spread_capture, 4)} hint="Maker fills, mid at fill" />
          <Stat label={<><Term term="spread_capture">Spread capture</Term> <span className="unit">ticks</span></>} value={fmtTicks(m.spread_capture_ticks)} hint="Quantity-weighted" />
        </MetricGroup>
        <section className="col">
          <h3 className="run-subhead"><Term term="markout">Markouts</Term></h3>
          {m.markouts.length === 0 ? <Empty>No markout horizons were recorded.</Empty> : (
            <table className="table">
              <caption>Post-fill mid-price markouts — negative means adverse selection. Quantity-weighted mean in ticks; horizons without a valid future mid have no measurement.</caption>
              <thead><tr><th scope="col">Horizon</th><th scope="col" className="num">Measured fills</th><th scope="col" className="num">Mean markout <span className="unit">ticks</span></th></tr></thead>
              <tbody>{m.markouts.map((markout) => <tr key={markout.horizon_ns}><th scope="row">{fmtDuration(markout.horizon_ns)}</th><td className="num">{fmtInt(markout.fills)}</td><td className={`num ${signClass(markout.mean_ticks) ?? ''}`}>{fmtTicks(markout.mean_ticks)}</td></tr>)}</tbody>
            </table>
          )}
        </section>
        <MetricGroup title="Risk">
          <Stat label="Risk blocks" value={fmtInt(m.risk_blocks)} />
          <Stat label="Risk halted" value={<Pill tone={m.risk_halted ? 'warn' : 'neutral'}>{m.risk_halted ? 'yes' : 'no'}</Pill>} />
          <Stat label={<><Term term="drawdown">Maximum drawdown</Term> <span className="unit">quote</span></>} value={fmtMoney(m.max_drawdown, 4)} hint="Peak-to-trough sampled equity" />
        </MetricGroup>
      </div>
    </Panel>
  );
}

function AccountCharts({ runId, instrument }: { runId: string; instrument: InstrumentMeta | null }) {
  const equity = useAsync((signal) => api.equity(runId, { max_points: EQUITY_POINTS }, { signal }), [runId]);
  const page = equity.data;
  const series = useMemo((): { equity: ChartSeries[]; position: ChartSeries[] | null } | null => {
    if (!page) return null;
    if (isBucketed(page)) {
      return {
        equity: [{ id: 'equity', label: 'Net equity at bucket end (quote)', color: cssVar('--derived'), points: lastPerSecond(page.items, (b) => b.last, (b) => b.t1_ns) }],
        position: null,
      };
    }
    const samples = page.items as EquitySample[];
    const at = (s: EquitySample) => s.ts;
    return {
      equity: [{ id: 'equity', label: 'Net equity (quote)', color: cssVar('--derived'), points: lastPerSecond(samples, (s) => s.equity, at) }],
      position: [
        { id: 'position', label: 'Position from exchange-side simulated fills', color: cssVar('--fg-0'), points: lastPerSecond(samples, (s) => s.position, at), stepped: true },
        { id: 'known', label: 'Position known to strategy', color: cssVar('--accent'), points: lastPerSecond(samples, (s) => s.known_position, at), stepped: true, dashed: true },
      ],
    };
  }, [page]);
  return (
    <Panel title="Account charts" basis="derived" fill actions={<button type="button" onClick={equity.reload} disabled={equity.loading}>Reload charts</button>}>
      <div className="col">
        <LoadState result={equity} label="Loading equity and position samples" />
        {page && page.items.length === 0 ? <Empty>No account samples were recorded.</Empty> : null}
        {page && series && page.items.length > 0 ? (
          <>
            {page.downsampled ? (
              <Notice tag="DOWNSAMPLED" tone="info">
                The run has more than {fmtInt(EQUITY_POINTS)} account samples, so the server returned {fmtInt(page.items.length)} buckets
                {page.bucket_ns !== null ? ` of ${fmtDuration(page.bucket_ns)}` : ''}. The equity line plots each bucket&apos;s last equity at the bucket end; minima and maxima within a bucket are not drawn. Position is not part of the buckets and is not charted.
              </Notice>
            ) : null}
            {!page.downsampled && page.next_cursor !== null ? (
              <Notice tag="INCOMPLETE">The first {fmtInt(page.items.length)} account samples are charted; the response limit ended the page before the end of the run.</Notice>
            ) : null}
            <section className="col">
              <h3 className="run-subhead">Equity <span className="unit">quote</span></h3>
              {series.equity.some((s) => s.points.length > 0) ? <TimeSeriesChart series={series.equity} formatValue={(v) => fmtPnl(v, 2)} ariaLabel="Simulated net equity over time after dataset origin" /> : <Empty>No finite equity samples.</Empty>}
              <p className="note">Lightweight Charts has second-resolution time. Resampled to the last {page.downsampled ? 'bucket' : 'sample'} per second, without averaging; time is relative to dataset origin.</p>
            </section>
            {series.position ? (
              <section className="col">
                <h3 className="run-subhead">Position <span className="unit">base quantity</span></h3>
                {series.position.some((s) => s.points.length > 0) ? <TimeSeriesChart series={series.position} formatValue={(value) => quantity(value, instrument)} ariaLabel="Simulated position and strategy-known position over time after dataset origin" /> : <Empty>No finite position samples.</Empty>}
                <p className="note">Lightweight Charts has second-resolution time. Resampled to the last sample per second. Dashed position includes only fill notifications already received by the strategy.</p>
              </section>
            ) : null}
          </>
        ) : null}
        <p className="note">{ATTRIBUTION}</p>
      </div>
    </Panel>
  );
}

const SIDES: readonly Side[] = ['buy', 'sell'];

const SIMPLE_ORDER_COLUMNS: Record<string, true> = { order: true, decision: true, side: true, price: true, qty: true, outcome: true };

/** Blotter filters, page and last opened order in the address, so Back from an order restores them. */
function useBlotterState() {
  const [params, setParams] = useSearchParams();
  const outcomeRaw = params.get('outcome');
  const outcome: OrderOutcome | '' = ORDER_OUTCOMES.find((o) => o === outcomeRaw) ?? '';
  const sideRaw = params.get('side');
  const side: Side | '' = SIDES.find((s) => s === sideRaw) ?? '';
  const offsetRaw = params.get('offset');
  const offset = offsetRaw !== null && /^\d{1,9}$/.test(offsetRaw) ? Number(offsetRaw) : 0;
  const orderRaw = params.get('order');
  const order = orderRaw !== null && /^\d{1,15}$/.test(orderRaw) ? orderRaw : null;
  const update = useCallback(
    (patch: Record<string, string | number | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === '' || (k === 'offset' && v === 0)) next.delete(k);
            else next.set(k, String(v));
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return { outcome, side, offset, order, update };
}

function OrdersBlotter({ runId, instrument }: { runId: string; instrument: InstrumentMeta | null }) {
  const navigate = useNavigate();
  const { outcome, side, offset, order, update } = useBlotterState();
  const orders = useAsync((signal) => api.orders(runId, { outcome: outcome || undefined, side: side || undefined, offset, limit: PAGE_SIZE }, { signal }), [runId, outcome, side, offset]);
  const page = orders.data;
  const priceUnit = instrument ? undefined : 'ticks';
  const qtyUnit = instrument ? undefined : 'base units';
  // The opened order is remembered (replacing this entry) before the order page is pushed.
  const remember = useCallback((orderId: number) => update({ order: orderId }), [update]);
  const detailed = useDetail() === 'detailed';

  const columns = useMemo<Column<OrderRecord>[]>(() => {
    const all: Column<OrderRecord>[] = [
    { id: 'order', header: 'Order', rowHeader: true, cell: (o) => <Link className="mono run-order-link" to={paths.order(runId, o.order_id)} tabIndex={-1} onClick={() => remember(o.order_id)} aria-label={`Order ${o.order_id}`}>{o.order_id}</Link>, raw: (o) => String(o.order_id), sortValue: (o) => o.order_id },
    detailed
      ? { id: 'decision', header: 'Decision time', unit: 'local', cell: (o) => <ClockText ns={o.decision_ts} />, raw: (o) => String(o.decision_ts), sortValue: (o) => o.decision_ts }
      : { id: 'decision', header: 'Placed at', unit: 's', numeric: true, cell: (o) => (o.decision_ts / 1e9).toFixed(3), raw: (o) => String(o.decision_ts), sortValue: (o) => o.decision_ts },
    { id: 'side', header: 'Side', cell: (o) => <SideBadge side={o.side} />, sortValue: (o) => o.side },
    { id: 'price', header: 'Price', unit: priceUnit, numeric: true, cell: (o) => price(o.price_tick, instrument), sortValue: (o) => o.price_tick },
    { id: 'qty', header: 'Qty', unit: qtyUnit, numeric: true, cell: (o) => quantity(o.qty, instrument), sortValue: (o) => o.qty },
    { id: 'tif', header: 'Time in force', cell: (o) => tifLabel(o.tif), sortValue: (o) => o.tif },
    { id: 'outcome', header: 'Outcome', cell: (o) => <Pill tone={outcomeTone(o.outcome)} title={OUTCOME_MEANING[o.outcome]}>{words(o.outcome)}</Pill>, sortValue: (o) => o.outcome },
    { id: 'filled', header: 'Filled', unit: qtyUnit, numeric: true, cell: (o) => quantity(o.filled_qty, instrument), sortValue: (o) => o.filled_qty },
    { id: 'qentry', header: 'Queue ahead at entry', unit: qtyUnit, term: 'queue_position', numeric: true, cell: (o) => quantity(o.queue_ahead_at_entry, instrument), sortValue: (o) => o.queue_ahead_at_entry },
    { id: 'qmin', header: 'Min queue ahead', unit: qtyUnit, term: 'queue_position', numeric: true, cell: (o) => quantity(o.min_queue_ahead, instrument), sortValue: (o) => o.min_queue_ahead },
    { id: 'reason', header: 'Reason', cell: (o) => (o.reason ? <span title={o.reason}>{reasonText(o.reason)}</span> : DASH), sortValue: (o) => o.reason, raw: (o) => o.reason },
    ];
    // Simple mode: when, side, price, size and a plain outcome; model internals stay in Detailed.
    return detailed ? all : all.filter((c) => SIMPLE_ORDER_COLUMNS[c.id]);
  }, [runId, instrument, priceUnit, qtyUnit, remember, detailed]);

  return (
    <Panel
      title="Order blotter"
      basis="modeled"
      flush
      fill
      caption={detailed ? "Decision time is local-clock time after dataset origin. Queue quantities are estimated queue positions (modeled), not source data. Open an order for its full simulated lifecycle." : "Placed at: seconds into the session. Open an order to read what happened to it."}
      actions={
        <>
          <label className="row" htmlFor="run-outcome">Outcome
            <select id="run-outcome" value={outcome} onChange={(event) => update({ outcome: event.target.value, offset: 0, order: null })}>
              <option value="">All outcomes</option>
              {ORDER_OUTCOMES.map((value) => <option key={value} value={value}>{words(value)}</option>)}
            </select>
          </label>
          <label className="row" htmlFor="run-side">Side
            <select id="run-side" value={side} onChange={(event) => update({ side: event.target.value, offset: 0, order: null })}>
              <option value="">Both sides</option><option value="buy">Buy</option><option value="sell">Sell</option>
            </select>
          </label>
          <button type="button" onClick={orders.reload} disabled={orders.loading}>Reload orders</button>
        </>
      }
    >
      <LoadState result={orders} label="Loading orders" />
      {page ? (
        <DataTable
          label="Orders"
          rows={page.items}
          rowKey={(o) => String(o.order_id)}
          columns={columns}
          selectedKey={order}
          onActivate={(o) => {
            remember(o.order_id);
            navigate(paths.order(runId, o.order_id));
          }}
          empty={page.total === 0 ? 'No orders match these filters.' : 'No orders on this page. Return to the first page.'}
          footer={
            // A byte-capped page holds fewer rows than asked; paging continues at `next_offset`.
            <Pager offset={page.offset} limit={page.next_offset !== null ? page.next_offset - page.offset : PAGE_SIZE} total={page.total} onOffset={(next) => update({ offset: next, order: null })} noun="orders" />
          }
          fill
        />
      ) : null}
    </Panel>
  );
}

function FillsTable({ runId, instrument }: { runId: string; instrument: InstrumentMeta | null }) {
  const navigate = useNavigate();
  const fills = useAsync((signal) => api.fills(runId, { signal }), [runId]);
  const list = fills.data?.items ?? null;
  const priceUnit = instrument ? undefined : 'ticks';
  const qtyUnit = instrument ? undefined : 'base units';
  const columns = useMemo<Column<FillRecord>[]>(() => [
    { id: 'ts', header: 'Time', unit: 'exchange', cell: (f) => <ClockText ns={f.ts} />, raw: (f) => String(f.ts), sortValue: (f) => f.ts },
    { id: 'order', header: 'Order', rowHeader: true, cell: (f) => <Link className="mono" to={paths.order(runId, f.order_id)} tabIndex={-1}>{f.order_id}</Link>, raw: (f) => String(f.order_id), sortValue: (f) => f.order_id },
    { id: 'side', header: 'Side', cell: (f) => <SideBadge side={f.side} />, sortValue: (f) => f.side },
    { id: 'price', header: 'Price', unit: priceUnit, numeric: true, cell: (f) => price(f.price_tick, instrument), sortValue: (f) => f.price_tick },
    { id: 'qty', header: 'Qty', unit: qtyUnit, numeric: true, cell: (f) => quantity(f.qty, instrument), sortValue: (f) => f.qty },
    { id: 'liq', header: 'Liquidity', cell: (f) => (f.maker ? 'maker' : 'taker'), sortValue: (f) => (f.maker ? 'maker' : 'taker') },
    { id: 'fee', header: 'Fee', unit: 'quote', term: 'fees', numeric: true, cell: (f) => fmtMoney(f.fee, 4), sortValue: (f) => f.fee },
    { id: 'value', header: 'Value', unit: 'quote', numeric: true, cell: (f) => fmtMoney(f.value, 4), sortValue: (f) => f.value },
    { id: 'pos', header: 'Position after', unit: qtyUnit, numeric: true, cell: (f) => quantity(f.position_after, instrument), sortValue: (f) => f.position_after },
    { id: 'rpnl', header: 'Realized P&L', unit: 'quote', numeric: true, cell: (f) => fmtPnl(f.realized_pnl, 4), className: (f) => signClass(f.realized_pnl), sortValue: (f) => f.realized_pnl },
    { id: 'mid', header: 'Mid at fill (derived)', unit: priceUnit, numeric: true, cell: (f) => price(f.mid_tick, instrument), sortValue: (f) => f.mid_tick },
  ], [runId, instrument, priceUnit, qtyUnit]);
  return (
    <Panel
      title="Simulated fills"
      basis="modeled"
      flush
      fill
      caption={<>Fill time is exchange-clock time after dataset origin. Monetary amounts are quote currency; realized P&amp;L is before fees. Mid at fill is <BasisBadge basis="derived" /> from the dataset&apos;s reconstructed book.</>}
      actions={<button type="button" onClick={fills.reload} disabled={fills.loading}>Reload fills</button>}
    >
      <LoadState result={fills} label="Loading simulated fills" />
      {list ? (
        <DataTable
          label="Simulated fills"
          rows={list}
          rowKey={(f) => String(f.seq)}
          columns={columns}
          onActivate={(f) => navigate(paths.order(runId, f.order_id))}
          empty="No simulated fills in this run."
          footer={
            fills.data?.incomplete ? (
              <Notice tag="List incomplete">First {fmtInt(list.length)} fills shown; the run has more. Open an order for its own fills.</Notice>
            ) : (
              <span className="note">{fmtInt(list.length)} fills, all loaded</span>
            )
          }
          fill
        />
      ) : null}
    </Panel>
  );
}
