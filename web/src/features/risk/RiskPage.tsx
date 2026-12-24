// Risk & Performance (UI_DESIGN_SPEC.md §11.7). Everything shown is served by the v1 run
// endpoints: `GET /runs/{id}` (bb-core `Metrics`) and `GET /runs/{id}/equity` (account samples or
// downsampled buckets). Series derived here (drawdown) are computed from the served equity samples
// only and labelled DERIVED with their formula. The only figure combined in the browser is gross
// trading P&L = net P&L + fees, both served. Caveats follow docs/research/MARKET_MICROSTRUCTURE.md
// §3 and §5.3: one path of a replay without market impact, no annualised Sharpe or Sortino, no
// ratio extrapolated beyond the data span.
//
// Reading order: the answer (net result and what made it), the charts, then every metric.

import { useMemo, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { api } from '../../api/client';
import { isBucketed, type Comparison, type EquityBucket, type EquityPage, type Run, type RunDetail } from '../../api/model';
import type { Basis, EquitySample, Metrics } from '../../api/types';
import { DataTable, type Column } from '../../components/DataTable';
import { strategyName } from '../../components/describe';
import { QuantileTable } from '../../components/data';
import { DASH, fmtDuration, fmtInt, fmtNum, fmtPct, fmtPnl, fmtTicks } from '../../components/fmt';
import { pathLabel, runLabelText, unitLabel, useDemoTitles } from '../../components/labels';
import { usePhone } from '../../components/PaneTabs';
import { cssVar } from '../../components/theme';
import { Badge, BasisBadge, BASIS_MEANING, Empty, ErrorBox, MoreInfo, Notice, Panel, Spinner, useAsync } from '../../components/ui';
import { paths } from '../../shell/paths';
import { Workspace } from '../../shell/Workspace';
import { RunContextLinks } from '../runs/RunContextLinks';
import { lastPerSecond, TimeSeriesChart, type ChartSeries } from '../runs/TimeSeriesChart';
import { ExecutionAnalytics, PageTable, RiskAnalytics } from './AnalyticsPanels';
import { useQuoteDigits } from './precision';
import { simNoteText } from './SimNote';
import './risk.css';

const MAX_POINTS = 5000;

/** Units as words, so a reader never has to guess what "quote" means. */
const UNIT = {
  quote: unitLabel('quote'),
  base: unitLabel('base'),
  count: unitLabel('count'),
  ratio: unitLabel('ratio'),
  ticks: unitLabel('ticks'),
} as const;

/** Drawdown from the running peak of the served equity, per sample (DERIVED). */
export function drawdownSeries<T>(items: readonly T[], equity: (x: T) => number, peakOf: (x: T) => number = equity): number[] {
  let peak = Number.NEGATIVE_INFINITY;
  return items.map((x) => {
    peak = Math.max(peak, peakOf(x));
    return peak - equity(x);
  });
}

/** Time covered by the served equity series, in ns (first to last sample or bucket). */
function equitySpanNs(page: EquityPage): number | null {
  if (page.items.length === 0) return null;
  if (isBucketed(page)) {
    const b = page.items as EquityBucket[];
    return b[b.length - 1].t1_ns - b[0].t0_ns;
  }
  const s = page.items as EquitySample[];
  return s[s.length - 1].ts - s[0].ts;
}

function RunPicker() {
  const qd = useQuoteDigits();
  const detailed = qd === 4;
  const navigate = useNavigate();
  const runs = useAsync((signal) => api.runs({}, { signal }), []);
  const titles = useDemoTitles();
  const columns = useMemo<Column<Run>[]>(
    () => [
      { id: 'run', header: 'Run', rowHeader: true, cell: (r) => <Link className="mono" to={paths.riskRun(r.run_id)}>{r.run_id}</Link>, raw: (r) => r.run_id },
      {
        id: 'label',
        header: 'Label',
        cell: (r) => (r.label ? <span title={r.label}>{runLabelText(r.label, titles)}</span> : <span className="dim">unlabelled</span>),
        sortValue: (r) => r.label ?? '',
      },
      { id: 'strategy', header: 'Strategy', cell: (r) => <span>{strategyName(r.strategy_kind)} every {fmtDuration(r.interval_ns)}</span> },
      { id: 'dataset', header: 'Dataset', cell: (r) => <span className="mono">{r.dataset.id} v{r.dataset.version}</span> },
      { id: 'net', header: detailed ? 'Net P&L' : 'Profit after fees', unit: 'quote', numeric: true, cell: (r) => fmtPnl(r.metrics.net_pnl, qd), sortValue: (r) => r.metrics.net_pnl },
      { id: 'dd', header: detailed ? 'Max drawdown' : 'Worst drop from a peak', unit: 'quote', numeric: true, cell: (r) => fmtNum(r.metrics.max_drawdown, qd), sortValue: (r) => r.metrics.max_drawdown },
    ],
    [titles, qd, detailed],
  );
  return (
    <Workspace toolbar={<span className="note">Pick a run to see its risk and performance.</span>}>
      <Panel title="Runs" fill flush caption={runs.data?.incomplete ? `List incomplete: first ${runs.data.items.length} runs shown.` : undefined}>
        {runs.loading ? <Spinner label="Loading runs" /> : null}
        <ErrorBox error={runs.error} onRetry={runs.reload} />
        {runs.data ? (
          <DataTable
            label="Runs"
            columns={columns}
            rows={runs.data.items}
            rowKey={(r) => r.run_id}
            onActivate={(r) => navigate(paths.riskRun(r.run_id))}
            fill
            empty={<Empty>No completed runs are visible in this workspace.</Empty>}
          />
        ) : null}
      </Panel>
    </Workspace>
  );
}

// ----- answer ----------------------------------------------------------------------------------

/** "gain" / "loss" / "no change" by sign: a smaller loss is still a loss. */
function outcomeWord(x: number): string {
  return x > 0 ? 'gain' : x < 0 ? 'loss' : 'no change';
}

function Figure({ label, value, unit, basis, detail }: { label: string; value: string; unit: string; basis: Basis; detail: ReactNode }) {
  return (
    <div className="risk-figure">
      <dt>
        {label} <BasisBadge basis={basis} />
      </dt>
      <dd className="risk-figure-value mono">{value}</dd>
      <dd className="risk-figure-detail">
        <span className="risk-figure-unit">{unit}</span> · {detail}
      </dd>
    </div>
  );
}

/** The run's experiment, the label prefix before ": " (`cost_of_latency: 1 ms …`). */
const experimentOf = (label: string | null | undefined) => (label ? (/^([^:]+):\s/.exec(label)?.[1] ?? null) : null);

/** The settings a comparison varies, by family (`execution.order_latency.entry_ns` → `execution.order_latency`). */
function settingFamilies(c: Comparison): string[] {
  return [...new Set(c.config_diffs.map((d) => d.path.split('.').slice(0, 2).join('.')))];
}

/**
 * Stored comparisons that include this run, best suggestion first: the run's own experiment,
 * then like-for-like, then the fewest settings changed (one setting is the cleanest contrast).
 */
function ComparisonLinks({ runId, label }: { runId: string; label: string | null }) {
  const list = useAsync((signal) => api.readableComparisons({ signal }), []);
  const titles = useDemoTitles();
  if (list.error) return null;
  if (!list.data) return <span className="dim">Looking for comparisons with this run…</span>;
  const mine = list.data.items
    .filter((c) => c.run_a === runId || c.run_b === runId)
    .map((c) => ({ c, families: settingFamilies(c), own: experimentOf(c.label) !== null && experimentOf(c.label) === experimentOf(label) }))
    .sort(
      (x, y) =>
        Number(y.own) - Number(x.own) ||
        Number(y.c.eligibility.like_for_like) - Number(x.c.eligibility.like_for_like) ||
        x.families.length - y.families.length ||
        x.c.config_diffs.length - y.c.config_diffs.length,
    );
  if (mine.length === 0) {
    return (
      <span className="dim">
        No stored comparison includes this run. <Link to={paths.comparePair(runId)}>Compare with another run</Link>
      </span>
    );
  }
  return (
    <ul className="risk-compare-links" aria-label="Comparisons with this run">
      {mine.slice(0, 4).map(({ c, families }) => {
        const o = c.run_a === runId ? { id: c.run_b, label: c.label_b } : { id: c.run_a, label: c.label_a };
        return (
          <li key={c.id}>
            <Link to={paths.comparePair(c.run_a, c.run_b)}>
              Compare with {o.label ? <span title={o.label}>{runLabelText(o.label, titles)}</span> : <span className="mono">{o.id}</span>}
            </Link>
            {families.length === 1 && c.eligibility.like_for_like ? <span className="dim"> (one setting changed: {pathLabel(families[0]).toLowerCase()})</span> : null}{' '}
            <span className="detail-only">{c.eligibility.like_for_like ? <Badge kind="ok">like-for-like</Badge> : <Badge kind="warn">not like-for-like</Badge>}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Answer({ run, synthetic, spanNs }: { run: RunDetail; synthetic: boolean | null; spanNs: number | null }) {
  const qd = useQuoteDigits();
  const m = run.metrics;
  const gross = m.net_pnl + m.fees;
  const filled = m.orders_filled + m.orders_partially_filled;
  const caveats = [
    synthetic === null ? null : synthetic ? 'Synthetic data, not a market recording' : 'Recorded market data',
    'fills and queue position are modeled',
    'no market impact',
    spanNs === null ? 'one short sample' : `one ${fmtDuration(spanNs)} sample`,
    'nothing annualised',
  ].filter((x): x is string => x !== null);
  const verb = m.net_pnl > 0 ? 'Made' : m.net_pnl < 0 ? 'Lost' : 'Broke even:';
  return (
    <section className="risk-answer" aria-labelledby="risk-answer-title">
      <p className="hero-eyebrow">Risk &amp; P&amp;L (profit and loss)</p>
      <h2 id="risk-answer-title" className="risk-answer-title">
        {verb} {m.net_pnl !== 0 ? <span className="tnum">{fmtNum(Math.abs(m.net_pnl), 2)}</span> : null} overall; the worst dip from a peak was{' '}
        <span className="tnum">{fmtNum(m.max_drawdown, 2)}</span>; {fmtPct(m.fill_ratio_orders)} of orders got a fill (traded).
      </h2>
      <div className="kpi-row risk-kpis">
        <div className="kpi">
          <div className="kpi-label">Profit after fees</div>
          <div className={`kpi-value ${m.net_pnl > 0 ? 'risk-up' : m.net_pnl < 0 ? 'risk-down' : ''}`}>{fmtPnl(m.net_pnl, qd)}</div>
          <div className="kpi-sub">{UNIT.quote}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Worst drop from a peak</div>
          <div className="kpi-value">{fmtNum(m.max_drawdown, qd)}</div>
          <div className="kpi-sub">{UNIT.quote}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Orders that traded</div>
          <div className="kpi-value">{fmtPct(m.fill_ratio_orders)}</div>
          <div className="kpi-sub">
            {fmtInt(filled)} of {fmtInt(m.orders_submitted)}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Fees paid</div>
          <div className="kpi-value">{fmtNum(m.fees, qd)}</div>
          <div className="kpi-sub">{m.fees >= 0 ? UNIT.quote : `${UNIT.quote}, net rebate`}</div>
        </div>
      </div>
      <p className="note-sim">{simNoteText(synthetic)}{m.risk_halted ? ' The strategy was stopped by a risk rule.' : ''}</p>
      <div className="risk-answer-compare">
        <ComparisonLinks runId={run.run_id} label={run.label} />
      </div>
      <MoreInfo summary="How the profit is made up">
      <p className="risk-answer-lead">
        Before fees, trading made a {outcomeWord(gross)} of <span className="mono">{fmtNum(Math.abs(gross), qd)}</span>;{' '}
        {m.fees >= 0 ? (
          <>
            modeled fees cost <span className="mono">{fmtNum(m.fees, qd)}</span>
          </>
        ) : (
          <>
            modeled fees paid a net rebate of <span className="mono">{fmtNum(-m.fees, qd)}</span>
          </>
        )}
        . Net P&amp;L = gross trading P&amp;L − fees.
      </p>
      <dl className="risk-figures">
        <Figure label="Net P&L" value={fmtPnl(m.net_pnl, qd)} unit={UNIT.quote} basis="derived" detail={`realized ${fmtPnl(m.realized_pnl, qd)} + unrealized ${fmtPnl(m.unrealized_pnl, qd)} − fees ${fmtNum(m.fees, qd)}`} />
        <Figure label="Gross trading P&L" value={fmtPnl(gross, qd)} unit={UNIT.quote} basis="derived" detail="realized + unrealized, before fees; includes open inventory" />
        <Figure label="Fees" value={fmtNum(m.fees, qd)} unit={UNIT.quote} basis="modeled" detail="positive is charged, negative is a rebate" />
        <Figure label="Max drawdown" value={fmtNum(m.max_drawdown, qd)} unit={UNIT.quote} basis="derived" detail="running peak minus sampled net equity; an amount, not %" />
        <Figure label="Fill ratio" value={fmtPct(m.fill_ratio_orders)} unit="of orders" basis="modeled" detail={`${fmtInt(filled)} of ${fmtInt(m.orders_submitted)} submitted orders with any fill, as of run end`} />
        <Figure
          label="Inventory at end"
          value={fmtNum(m.final_position, 4)}
          unit={UNIT.base}
          basis="derived"
          detail={`mean |position| ${fmtNum(m.mean_abs_position, 4)}; max long ${fmtNum(m.max_long, 4)}, max short ${fmtNum(m.max_short, 4)}`}
        />
      </dl>
      <p className="risk-caveat">{caveats.join(' · ')}.</p>
      </MoreInfo>
    </section>
  );
}

// ----- charts ----------------------------------------------------------------------------------

function Charts({ page }: { page: EquityPage }) {
  const qd = useQuoteDigits();
  const charts = useMemo(() => {
    if (isBucketed(page)) {
      const b = page.items as EquityBucket[];
      const at = (x: EquityBucket) => x.t1_ns;
      const dd = drawdownSeries(b, (x) => x.min_equity, (x) => x.max_equity);
      return {
        equity: [
          { id: 'last', label: 'Equity, last in bucket', color: cssVar('--derived'), points: lastPerSecond(b, (x) => x.last, at) },
          { id: 'min', label: 'Bucket minimum', color: cssVar('--fg-2'), dashed: true, points: lastPerSecond(b, (x) => x.min_equity, at) },
        ] as ChartSeries[],
        drawdown: [{ id: 'dd', label: 'Drawdown upper bound', color: cssVar('--down'), points: lastPerSecond(b.map((x, i) => ({ t: at(x), v: dd[i] })), (p) => p.v, (p) => p.t) }] as ChartSeries[],
        position: null,
        fees: null,
      };
    }
    const s = page.items as EquitySample[];
    const ts = (x: EquitySample) => x.ts;
    const dd = drawdownSeries(s, (x) => x.equity);
    return {
      equity: [{ id: 'equity', label: 'Net equity (quote)', color: cssVar('--derived'), points: lastPerSecond(s, (x) => x.equity, ts) }] as ChartSeries[],
      drawdown: [{ id: 'dd', label: 'Drawdown from running peak', color: cssVar('--down'), points: lastPerSecond(s.map((x, i) => ({ t: x.ts, v: dd[i] })), (p) => p.v, (p) => p.t) }] as ChartSeries[],
      position: [
        { id: 'position', label: 'Position (exchange-side fills)', color: cssVar('--fg-0'), stepped: true, points: lastPerSecond(s, (x) => x.position, ts) },
        { id: 'known', label: 'Position known to strategy', color: cssVar('--accent'), stepped: true, dashed: true, points: lastPerSecond(s, (x) => x.known_position, ts) },
      ] as ChartSeries[],
      fees: [{ id: 'fees', label: 'Cumulative fees', color: cssVar('--warn'), points: lastPerSecond(s, (x) => x.fees, ts) }] as ChartSeries[],
    };
  }, [page]);
  return (
    <>
      {page.downsampled ? (
        <Notice tag="Downsampled">
          The server returned {fmtInt(page.items.length)} buckets of {fmtDuration(page.bucket_ns)} instead of every sample. Equity shows each bucket's last value at its end;
          drawdown is an upper bound (running max of bucket maxima minus bucket minimum). Position and fees need raw samples and are not shown.
        </Notice>
      ) : null}
      <div className="risk-charts">
        <Panel title="Money over time" basis="derived" caption={`Profit after fees, in ${UNIT.quote}.`}>
          <TimeSeriesChart series={charts.equity} formatValue={(v) => fmtPnl(v, qd)} ariaLabel="Simulated net equity over time after dataset origin" />
        </Panel>
        <Panel title="Drop from the best point" basis="derived" caption={`How far below its best level the account was, in ${UNIT.quote}.`}>
          <TimeSeriesChart series={charts.drawdown} topMargin={0.24} formatValue={(v) => fmtNum(v, qd)} ariaLabel="Drawdown from the running equity peak over time" />
        </Panel>
        {charts.position ? (
          <Panel title="Position held" basis="modeled" caption={`Amount held, in ${UNIT.base} (positive = bought, negative = sold short).`}>
            <TimeSeriesChart series={charts.position} formatValue={(v) => fmtNum(v, 4)} ariaLabel="Simulated position over time" />
          </Panel>
        ) : null}
        {charts.fees ? (
          <Panel title="Fees paid so far" basis="modeled" caption={`Running total of fees, in ${UNIT.quote}.`}>
            <TimeSeriesChart series={charts.fees} formatValue={(v) => fmtNum(v, qd)} ariaLabel="Cumulative modeled fees over time" />
          </Panel>
        ) : null}
      </div>
      <p className="note detail-only">
        Local sample clock, relative to the dataset origin; each series shows the last point per second (no averaging), the chart library's time resolution.
      </p>
    </>
  );
}

// ----- full metric tables ----------------------------------------------------------------------

interface MetricRow {
  key: string;
  label: string;
  value: string;
  unit: string;
  basis: Basis;
  caveat: string;
}

function runMetricRows(m: Metrics, sampledNote: string, qd: 2 | 4): MetricRow[] {
  return [
    {
      key: 'net',
      label: 'Net P&L',
      value: fmtPnl(m.net_pnl, qd),
      unit: UNIT.quote,
      basis: 'derived',
      caveat: `Net = realized P&L ${fmtPnl(m.realized_pnl, qd)} + unrealized P&L ${fmtPnl(m.unrealized_pnl, qd)} − fees ${fmtNum(m.fees, qd)}. Realized and unrealized are before fees.`,
    },
    { key: 'gross', label: 'Gross trading P&L (before fees)', value: fmtPnl(m.net_pnl + m.fees, qd), unit: UNIT.quote, basis: 'derived', caveat: 'Realized + unrealized P&L, before fees; includes open inventory. Equals net P&L + fees.' },
    { key: 'fees', label: 'Fees', value: fmtNum(m.fees, qd), unit: UNIT.quote, basis: 'modeled', caveat: 'Quote currency; positive is charged, negative is a rebate. From the configured maker/taker rates.' },
    { key: 'turnover', label: 'Turnover', value: fmtNum(m.turnover, 2), unit: UNIT.quote, basis: 'derived', caveat: 'Traded notional.' },
    { key: 'volume', label: 'Volume', value: fmtNum(m.volume, 4), unit: UNIT.base, basis: 'derived', caveat: 'Traded quantity.' },
    { key: 'dd', label: qd === 4 ? 'Maximum drawdown' : 'Worst drop from a peak', value: fmtNum(m.max_drawdown, qd), unit: UNIT.quote, basis: 'derived', caveat: `Peak to trough on the equity series as sampled (${sampledNote}). Path-dependent; not a risk forecast.` },
    { key: 'mean_abs', label: 'Mean |position|', value: fmtNum(m.mean_abs_position, 4), unit: UNIT.base, basis: 'derived', caveat: 'Inventory risk, time-averaged over samples.' },
    { key: 'max_long', label: 'Max long / max short', value: `${fmtNum(m.max_long, 4)} / ${fmtNum(m.max_short, 4)}`, unit: UNIT.base, basis: 'derived', caveat: '' },
    { key: 'final', label: 'Final position', value: fmtNum(m.final_position, 4), unit: UNIT.base, basis: 'derived', caveat: 'Open inventory; unrealized P&L uses the last valid local mid.' },
    { key: 'risk_blocks', label: 'Risk blocks', value: fmtInt(m.risk_blocks), unit: UNIT.count, basis: 'modeled', caveat: m.risk_halted ? 'The strategy was HALTED by a risk rule.' : 'No risk halt.' },
  ];
}

function executionRows(m: Metrics): MetricRow[] {
  const submitted = m.orders_submitted;
  return [
    { key: 'orders', label: 'Orders submitted', value: fmtInt(submitted), unit: UNIT.count, basis: 'modeled', caveat: `${fmtInt(m.orders_intended)} intended, ${fmtInt(m.orders_risk_blocked)} risk-blocked, ${fmtInt(m.orders_refused)} refused.` },
    { key: 'fills', label: 'Fills', value: fmtInt(m.fill_count), unit: UNIT.count, basis: 'modeled', caveat: `${fmtInt(m.maker_fill_count)} maker, ${fmtInt(m.taker_fill_count)} taker; from the engine's queue and exchange models.` },
    {
      key: 'fill_ratio_orders',
      label: 'Fill ratio (orders)',
      value: fmtPct(m.fill_ratio_orders),
      unit: UNIT.ratio,
      basis: 'modeled',
      caveat: `${fmtInt(m.orders_filled)} filled + ${fmtInt(m.orders_partially_filled)} partially filled over ${fmtInt(submitted)} submitted. End-of-run fraction, not a censoring-adjusted probability. Outstanding, partially filled and in-flight orders may still change after the replay ends.`,
    },
    { key: 'fill_ratio_qty', label: 'Fill ratio (quantity)', value: fmtPct(m.fill_ratio_qty), unit: UNIT.ratio, basis: 'modeled', caveat: 'Filled over submitted quantity. End-of-run fraction, not a censoring-adjusted probability. Outstanding, partially filled and in-flight orders may still change after the replay ends.' },
    {
      key: 'spread_capture',
      label: 'Spread capture',
      value: fmtNum(m.spread_capture, 4),
      unit: UNIT.quote,
      basis: 'derived',
      caveat: 'Against the mid at fill time t, same-timestamp book batch included; on recorded data this choice can flip the sign.',
    },
    { key: 'spread_capture_ticks', label: 'Spread capture per unit', value: fmtTicks(m.spread_capture_ticks), unit: UNIT.ticks, basis: 'derived', caveat: 'Same reference mid "at t" as above.' },
    ...m.markouts.map((k) => ({
      key: `markout_${k.horizon_ns}`,
      label: `Markout ${fmtDuration(k.horizon_ns)}`,
      value: fmtTicks(k.mean_ticks),
      unit: UNIT.ticks,
      basis: 'derived' as const,
      caveat: `Quantity-weighted mean over ${fmtInt(k.fills)} fills; negative is adverse selection. No confidence interval is served.`,
    })),
    { key: 'cancels', label: 'Cancels sent', value: fmtInt(m.cancels_sent), unit: UNIT.count, basis: 'modeled', caveat: `${fmtInt(m.cancels_rejected)} rejected.` },
  ];
}

const METRIC_COLUMNS: Column<MetricRow>[] = [
  { id: 'label', header: 'Metric', rowHeader: true, cell: (r) => r.label },
  {
    id: 'value',
    header: 'Value',
    numeric: true,
    cell: (r) => (
      <span className="risk-value">
        {r.value} <span className="dim">{r.unit}</span>
      </span>
    ),
    raw: (r) => `${r.value} ${r.unit}`,
  },
  { id: 'basis', header: 'Basis', cell: (r) => <BasisBadge basis={r.basis} />, raw: (r) => r.basis },
  { id: 'caveat', header: 'How it is measured', className: () => 'wrap', cell: (r) => <span className="note">{r.caveat || DASH}</span> },
];

// ----- page ------------------------------------------------------------------------------------

function RunRisk({ runId }: { runId: string }) {
  const run = useAsync((signal) => api.run(runId, { signal }), [runId]);
  const equity = useAsync((signal) => api.equity(runId, { max_points: MAX_POINTS }, { signal }), [runId]);
  const analytics = useAsync((signal) => api.runAnalytics(runId, { signal }), [runId]);
  const r = run.data;
  const datasetId = r?.dataset.id ?? null;
  const dataset = useAsync((signal) => (datasetId === null ? Promise.resolve(null) : api.dataset(datasetId, { signal })), [datasetId]);
  const sampledNote = r?.config ? `every ${fmtInt(r.config.record.sample_every_ticks)} ticks` : 'sampling as recorded';
  const spanNs = equity.data ? equitySpanNs(equity.data) : null;
  const titles = useDemoTitles();
  const phone = usePhone();
  const qd = useQuoteDigits();

  const identity = r ? `${r.label ? runLabelText(r.label, titles) : 'unlabelled'} \u00b7 ${strategyName(r.strategy_kind)} \u00b7 ${r.dataset.id} v${r.dataset.version}` : null;
  const links = (
    <>
      <RunContextLinks runId={runId} omit={['risk']} />
      <Link to={paths.risk()} className="risk-other">
        Other run
      </Link>
    </>
  );
  // Phones: the run and its identity stay; the other views go behind one disclosure, so the
  // toolbar is one row instead of a 168 px block that never scrolls away.
  const toolbar = (
    <>
      <span className="mono detail-only">{runId}</span>
      {identity ? (
        <span className="note risk-identity" title={r?.label ? `${identity} (label: ${r.label})` : identity}>
          {identity}
        </span>
      ) : null}
      {phone ? (
        <details className="ws-more">
          <summary>Run links</summary>
          <div className="ws-more-body">{links}</div>
        </details>
      ) : (
        links
      )}
    </>
  );

  return (
    <Workspace context={`run ${runId}`} toolbar={toolbar} scroll>
      <div className="col risk-body">
        {run.loading ? <Spinner label="Loading run" /> : null}
        <ErrorBox error={run.error} onRetry={run.reload} />
        {r ? (
          <>
            <Answer run={r} synthetic={dataset.data ? dataset.data.kind === 'synthetic' : null} spanNs={spanNs} />
            {equity.loading ? (
              <div className="risk-charts-pending">
                <Spinner label="Loading equity samples" />
              </div>
            ) : null}
            <ErrorBox error={equity.error} onRetry={equity.reload} />
            {equity.data && equity.data.items.length === 0 ? <Empty>No account samples were recorded.</Empty> : null}
            {equity.data && equity.data.items.length > 0 ? <Charts page={equity.data} /> : null}
            {equity.data?.next_cursor ? <p className="note">The equity window was cut by the server ({equity.data.truncated_by}); later samples are not shown.</p> : null}

            <MoreInfo summary="All metrics" className="risk-all">
            <div className="col risk-body-inner">
            <Panel title="Run metrics" flush caption={`bb-core Metrics recorded with the run. ${BASIS_MEANING.derived} Modeled values come from the simulation's fill, queue and fee models.`}>
              <PageTable rows={runMetricRows(r.metrics, sampledNote, qd).length}>
                <DataTable label="Run metrics" columns={METRIC_COLUMNS} rows={runMetricRows(r.metrics, sampledNote, qd)} rowKey={(x) => x.key} />
              </PageTable>
            </Panel>
            <Panel title="Execution counts and markouts" flush>
              <PageTable rows={executionRows(r.metrics).length}>
                <DataTable label="Execution metrics" columns={METRIC_COLUMNS} rows={executionRows(r.metrics)} rowKey={(x) => x.key} />
              </PageTable>
            </Panel>
            {analytics.loading ? <Spinner label="Loading analytics" /> : null}
            <ErrorBox error={analytics.error} onRetry={analytics.reload} />
            {analytics.data ? <RiskAnalytics risk={analytics.data.risk} /> : null}
            <Panel title="Timing" basis="modeled" flush caption="Latencies are the configured latency model's draws; order age is right-censored at the end.">
              <PageTable rows={5}>
                <QuantileTable
                  label="Timing distributions"
                  rows={[
                    { label: 'Entry latency', q: r.metrics.entry_latency_ns, fmt: fmtDuration },
                    { label: 'Response latency', q: r.metrics.response_latency_ns, fmt: fmtDuration },
                    { label: 'Round trip', q: r.metrics.round_trip_ns, fmt: fmtDuration },
                    { label: 'Time to first fill', q: r.metrics.time_to_first_fill_ns, fmt: fmtDuration },
                    { label: 'Order age', q: r.metrics.order_age_ns, fmt: fmtDuration },
                  ]}
                />
              </PageTable>
            </Panel>
            {analytics.data?.execution_unavailable ? (
              <Notice tag="Execution analytics unavailable" tone="info">
                {analytics.data.execution_unavailable}
              </Notice>
            ) : null}
            {analytics.data?.execution ? <ExecutionAnalytics execution={analytics.data.execution} /> : null}
            </div>
            </MoreInfo>
          </>
        ) : null}
      </div>
    </Workspace>
  );
}

export default function RiskPage() {
  const { runId } = useParams();
  return runId ? <RunRisk runId={runId} /> : <RunPicker />;
}
