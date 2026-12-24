// Datasets (`/data`): one card per installed dataset with a plain description, its size and
// period and "Replay". `/data/:id` answers what the dataset is first; its identity, quality
// report and files sit behind "Technical details" (hashes only in the detailed level). Vendor
// datasets show aggregate manifest statistics only, never raw rows.

import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { api } from '../../api/client';
import type { DatasetSummary, DatasetVersion } from '../../api/model';
import type {
  DataLevel,
  DatasetManifest,
  InputFile,
  JsonValue,
  LocalTsProvenance,
  QualityCheck,
  QualityReport,
  Severity,
} from '../../api/types';
import { DataTable } from '../../components/DataTable';
import type { Column } from '../../components/DataTable';
import { JsonBlock, QuantileTable } from '../../components/data';
import { severityBadge } from '../../components/describe';
import {
  fmtBytes,
  fmtDuration,
  fmtInt,
  fmtOriginUtc,
  fmtPct,
  fmtTicks,
  humanizeNsText,
  stepDecimals,
} from '../../components/fmt';
import { digitsForUnit } from '../../components/ns';
import { Tabs } from '../../components/Tabs';
import { Badge, ClockText, ErrorBox, HashText, MoreInfo, Notice, Spinner, TimeDigitsContext, useAsync } from '../../components/ui';
import type { BadgeKind } from '../../components/ui';
import { useInspector } from '../../shell/inspector';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { Workspace } from '../../shell/Workspace';
import './datasets.css';

// Plain wording for the server's level codes; the raw code stays in the cell's tooltip.
const LEVEL_TEXT: Record<string, string | undefined> = {
  l2_mbp: 'Order book by price level (L2) \u2014 individual orders not visible',
  l2_mbp_with_trades: 'Order book by price level (L2) with trades \u2014 individual orders not visible',
};

const LOCAL_TS: Record<LocalTsProvenance, { badge: BadgeKind; label: string; meaning: string }> = {
  measured: {
    badge: 'observed',
    label: 'measured',
    meaning:
      'Receipt timestamps were recorded by the capturing host. Feed latency is a measurement at that host\u2019s location, which is generally not where a strategy would run.',
  },
  synthetic: {
    badge: 'warn',
    label: 'synthetic',
    meaning: 'Receipt timestamps were produced by the synthetic generator from a configured latency.',
  },
  assumed: {
    badge: 'modeled',
    label: 'assumed',
    meaning:
      'The source had no receipt timestamps; they were set to exchange time plus an assumed latency. Feed latency is an assumption, not an observation.',
  },
};

function worstFailed(q: QualityReport): Severity | null {
  const rank: Record<Severity, number> = { info: 0, warn: 1, error: 2 };
  let worst: Severity | null = null;
  for (const c of q.checks) {
    if (c.passed) continue;
    if (worst === null || rank[c.severity] > rank[worst]) worst = c.severity;
  }
  return worst;
}

function failedCount(q: QualityReport): number {
  return q.checks.filter((c) => !c.passed).length;
}

/** Paths of integers in `value` that JSON parsing could not represent exactly (above 2^53 − 1). */
function unsafeIntegerPaths(value: JsonValue, path: string, out: string[]): string[] {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => unsafeIntegerPaths(v, `${path}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) unsafeIntegerPaths(v as JsonValue, `${path}.${k}`, out);
  }
  return out;
}

function QualitySummaryBadge({ q }: { q: QualityReport }) {
  const failed = failedCount(q);
  const worst = worstFailed(q);
  if (worst === null) {
    return <Badge kind="ok">quality: {q.checks.length} checks passed</Badge>;
  }
  return (
    <Badge kind={severityBadge(worst)}>
      quality: {failed} of {q.checks.length} checks failed (worst: {worst})
    </Badge>
  );
}

const CHECK_COLUMNS: Column<QualityCheck>[] = [
  {
    id: 'result',
    header: 'Result',
    cell: (c) => (c.passed ? <Badge kind="ok">pass</Badge> : <Badge kind={severityBadge(c.severity)}>fail</Badge>),
    sortValue: (c) => (c.passed ? 1 : 0),
    raw: (c) => (c.passed ? 'pass' : 'fail'),
  },
  {
    id: 'severity',
    header: 'Severity',
    cell: (c) => <Badge kind={c.passed ? 'neutral' : severityBadge(c.severity)}>{c.severity}</Badge>,
    sortValue: (c) => ({ info: 0, warn: 1, error: 2 })[c.severity],
    raw: (c) => c.severity,
  },
  { id: 'check', header: 'Check', rowHeader: true, cell: (c) => <span className="mono">{c.id}</span>, sortValue: (c) => c.id },
  {
    id: 'occurrences',
    header: 'Occurrences',
    unit: 'count',
    numeric: true,
    cell: (c) => fmtInt(c.count),
    sortValue: (c) => c.count,
  },
  { id: 'detail', header: 'Detail', cell: (c) => <span className="dataset-detail-cell">{c.title}</span>, raw: (c) => c.title },
];

const FILE_COLUMNS: Column<InputFile>[] = [
  { id: 'name', header: 'File or URL', rowHeader: true, cell: (f) => <span className="mono wrap-anywhere">{f.name}</span>, sortValue: (f) => f.name },
  { id: 'role', header: 'Role', cell: (f) => <span className="mono">{f.role}</span>, sortValue: (f) => f.role },
  { id: 'rows', header: 'Rows', unit: 'count', numeric: true, cell: (f) => fmtInt(f.rows), sortValue: (f) => f.rows },
  {
    id: 'size',
    header: 'Size',
    numeric: true,
    cell: (f) => <span title={`${f.bytes} bytes`}>{fmtBytes(f.bytes)}</span>,
    sortValue: (f) => f.bytes,
    raw: (f) => String(f.bytes),
  },
  { id: 'sha256', header: 'SHA-256 (as read)', cell: (f) => <HashText hash={f.sha256} chars={16} />, raw: (f) => f.sha256 },
];

function CheckInspector({ check }: { check: QualityCheck }) {
  useInspector(
    `Check ${check.id}`,
    <div className="col">
      <dl className="kv">
        <dt>Check</dt>
        <dd className="mono">{check.id}</dd>
        <dt>Title</dt>
        <dd className="prose">{check.title}</dd>
        <dt>Result</dt>
        <dd>{check.passed ? <Badge kind="ok">pass</Badge> : <Badge kind={severityBadge(check.severity)}>fail</Badge>}</dd>
        <dt>Severity</dt>
        <dd>{check.severity}</dd>
        <dt>Occurrences</dt>
        <dd className="num">{fmtInt(check.count)}</dd>
      </dl>
      <h3>Detail</h3>
      <p className="prose">{humanizeNsText(check.detail)}</p>
      <h3>
        Examples ({check.examples.length})
      </h3>
      {check.examples.length === 0 ? (
        <p className="note">The check recorded no examples.</p>
      ) : (
        <ul className="mono small dataset-examples">
          {check.examples.map((ex, i) => (
            <li key={i} className="wrap-anywhere">
              {humanizeNsText(ex)}
            </li>
          ))}
        </ul>
      )}
    </div>,
    [check],
  );
  return null;
}

function IdentityTab({ ds, version }: { ds: DatasetManifest; version: DatasetVersion }) {
  const inst = ds.instrument;
  const ts = LOCAL_TS[ds.timestamps.local_ts];
  const digits = digitsForUnit(ds.timestamps.input_unit);
  return (
    <div className="dataset-identity">
      <section className="col" aria-label="Identity">
        <h3>Identity</h3>
        <dl className="kv">
          <dt>Dataset id</dt>
          <dd className="mono">{ds.id}</dd>
          <dt>Version</dt>
          <dd className="mono">
            v{version.version} <span className="dim">(normalization v{version.normalization_version}, contract v{version.contract_version})</span>
          </dd>
          <dt>Data level</dt>
          <dd className="prose" title={ds.level}>{LEVEL_TEXT[ds.level] ?? ds.level}</dd>
          <dt>Span</dt>
          <dd>
            <ClockText ns={ds.start} /> {'\u2192'} <ClockText ns={ds.end} />{' '}
            <span className="dim">({fmtDuration(ds.end - ds.start)}, exchange clock)</span>
          </dd>
          <dt>Origin</dt>
          <dd className="mono" title={`${ds.origin_ns} ns since the Unix epoch`}>
            {fmtOriginUtc(ds.origin_ns, 0, digits)}
          </dd>
          <dt>Tick size</dt>
          <dd className="mono">{inst.tick_size.toFixed(stepDecimals(inst.tick_size))}</dd>
          <dt>Lot size</dt>
          <dd className="mono">{inst.lot_size.toFixed(stepDecimals(inst.lot_size))}</dd>
          <dt>Contract size</dt>
          <dd className="mono">{inst.contract_size}</dd>
          <dt>Event file</dt>
          <dd>
            <span className="mono">{ds.events_file}</span> <span className="dim">({fmtBytes(ds.events_bytes)})</span>
          </dd>
          <dt className="detail-only">Dataset hash</dt>
          <dd className="detail-only">
            <HashText hash={version.events_sha256} chars={16} /> <span className="dim">sha256 of the events</span>
          </dd>
          <dt>Source</dt>
          <dd>
            <span className="mono">{version.source?.vendor ?? 'source not reported'}</span>{' '}
            <span className="dim">
              {version.source ? `licence ${version.source.licence}` : ''}
              {version.source && !version.source.hostable ? '; not hostable' : ''}
            </span>
          </dd>
        </dl>
      </section>

      <section className="col" aria-label="Events and timestamps">
        <h3>Events</h3>
        <dl className="kv">
          <dt>Engine rows</dt>
          <dd className="num">{fmtInt(ds.counts.rows)}</dd>
          <dt>Trades</dt>
          <dd className="num">{fmtInt(ds.counts.trades)}</dd>
          <dt>Depth updates</dt>
          <dd className="num">{fmtInt(ds.counts.depth_updates)}</dd>
          <dt>Snapshots</dt>
          <dd>
            <span className="num">{fmtInt(ds.counts.snapshots)}</span>{' '}
            <span className="dim">({fmtInt(ds.counts.snapshot_levels)} levels)</span>
          </dd>
          <dt>Depth clears</dt>
          <dd className="num">{fmtInt(ds.counts.depth_clears)}</dd>
        </dl>
        <h3>Timestamp provenance</h3>
        <dl className="kv">
          <dt>Local receipt time</dt>
          <dd className="prose">
            <Badge kind={ts.badge} title={ts.meaning}>
              {ts.label}
            </Badge>{' '}
            <span className="dim">{ts.meaning}</span>
          </dd>
          <dt>Source unit</dt>
          <dd className="mono">{ds.timestamps.input_unit}</dd>
          <dt>Local shift applied</dt>
          <dd>
            {fmtDuration(ds.timestamps.local_ts_shift_ns)}
            {ds.timestamps.local_ts_shift_ns !== 0 ? (
              <span className="dim"> (added to every local timestamp to undo clock skew)</span>
            ) : null}
          </dd>
          <dt>Note</dt>
          <dd className="prose">
            {ds.timestamps.note ? humanizeNsText(ds.timestamps.note) : <span className="dim">none</span>}
          </dd>
        </dl>
      </section>

      <section className="col" aria-label="Source and licence">
        <h3>Source</h3>
        <dl className="kv">
          <dt>Vendor</dt>
          <dd>{ds.source.vendor}</dd>
          <dt>Exchange</dt>
          <dd>{ds.source.exchange}</dd>
          <dt>Symbol</dt>
          <dd className="mono">{ds.source.symbol}</dd>
          <dt>Exchange time means</dt>
          <dd className="prose">{ds.source.exch_ts_semantics}</dd>
          <dt>Licence note</dt>
          <dd className="prose">{ds.source.license_note}</dd>
        </dl>
      </section>
    </div>
  );
}

function QualityTab({ ds }: { ds: DatasetManifest }) {
  const q = ds.quality;
  const [selectedId, setSelectedId] = useState<string | null>(
    () => q.checks.find((c) => !c.passed)?.id ?? null,
  );
  const selected = q.checks.find((c) => c.id === selectedId) ?? null;
  return (
    <section className="col" aria-label="Data quality report">
      <div className="row">
        <QualitySummaryBadge q={q} />
        <span className="note">
          Book valid (two-sided, not crossed) for <span className="mono">{fmtPct(q.book_valid_fraction)}</span> of the
          exchange-clock span.
        </span>
      </div>
      <QuantileTable
        label="Data quality distributions"
        rows={[
          {
            label: 'Feed latency (local receipt \u2212 exchange time)',
            q: q.feed_latency_ns,
            fmt: fmtDuration,
          },
          {
            label: 'Spread at top-of-book changes (ticks)',
            unit: 'ticks',
            q: q.spread_ticks,
            fmt: fmtTicks,
          },
          {
            label: 'Gap between consecutive exchange events',
            q: q.inter_event_gap_ns,
            fmt: fmtDuration,
          },
        ]}
      />
      <h3>
        All {q.checks.length} checks ({failedCount(q)} failed)
      </h3>
      <p className="note">Select a check to show its full detail and examples in the inspector.</p>
      <DataTable
        label="Data quality checks"
        rows={q.checks}
        rowKey={(c) => c.id}
        columns={CHECK_COLUMNS}
        selectedKey={selectedId}
        onSelect={(c) => setSelectedId(c.id)}
        onActivate={(c) => setSelectedId(c.id)}
        empty="The manifest lists no quality checks for this dataset."
      />
      {selected ? <CheckInspector check={selected} /> : null}
    </section>
  );
}

function FilesTab({ ds }: { ds: DatasetManifest }) {
  const unsafe = useMemo(() => (ds.generator === null ? [] : unsafeIntegerPaths(ds.generator, 'generator', [])), [ds.generator]);
  const detailed = useDetail() === 'detailed';
  const columns = detailed ? FILE_COLUMNS : FILE_COLUMNS.filter((c) => c.id !== 'sha256');
  return (
    <section className="col" aria-label="Input files">
      <h3>Input files</h3>
      <DataTable
        label="Input files"
        rows={ds.source.inputs}
        rowKey={(f) => `${f.name}-${f.role}-${f.sha256}`}
        columns={columns}
        empty="The manifest lists no input files."
      />
      {ds.generator !== null ? (
        <>
          {unsafe.map((p) => (
            <Notice key={p} tag="PRECISION" tone="warn">
              <span className="mono">{p}</span> arrived as a JSON number above 2^53 {'\u2212'} 1; its last digits may
              have been rounded by the browser. The exact origin is <span className="mono">origin_ns</span> ={' '}
              <span className="mono">{ds.origin_ns}</span>.
            </Notice>
          ))}
          <JsonBlock
            summary="Generator configuration (regenerates this synthetic dataset exactly)"
            value={ds.generator}
          />
        </>
      ) : null}
    </section>
  );
}

type DetailTab = 'identity' | 'quality' | 'files';

const SIM_NOTE: Record<'synthetic' | 'recorded', string> = {
  synthetic: 'Synthetic market data \u2014 generated by a program, not real trading.',
  recorded: 'Recorded market data \u2014 any strategy results on it are simulated, not real trading.',
};

/** One plain sentence on where the dataset's events come from. */
function plainSource(d: DatasetSummary): string {
  const v = d.current_version;
  return d.kind === 'synthetic'
    ? 'Generated by BlackBox from a fixed seed to behave like a real order book. Realistic, but not real market data.'
    : `Recorded from ${v ? `${v.instrument.symbol} on ${v.instrument.exchange}` : 'an exchange'}${v?.source ? ` (via ${v.source.vendor})` : ''} and converted for replay.`;
}

/** Start date (UTC) and length of the dataset's current version. */
function period(v: DatasetVersion): string {
  return `${fmtOriginUtc(v.origin_ns, v.start_ns, 0).slice(0, 10)} \u00b7 ${fmtDuration(v.end_ns - v.start_ns)} long`;
}

function qualityText(v: DatasetVersion): string {
  const q = v.quality;
  if (!q) return 'Not checked';
  if (q.passed) return q.warning_count > 0 ? `Checks passed (${fmtInt(q.warning_count)} warnings)` : 'All checks passed';
  return `${fmtInt(q.error_count)} errors, ${fmtInt(q.warning_count)} warnings`;
}

function DatasetCard({ d }: { d: DatasetSummary }) {
  const v = d.current_version;
  return (
    <article className="card ds-card" aria-labelledby={`ds-${d.id}`}>
      <div className="ds-card-head">
        <span className={`ds-kind ds-kind-${d.kind}`}>{d.kind === 'synthetic' ? 'Synthetic' : 'Recorded'}</span>
        <h2 id={`ds-${d.id}`} className="ds-card-title">
          <Link to={paths.dataset(d.id)}>{d.title}</Link>
        </h2>
      </div>
      <p className="ds-card-text">{plainSource(d)}</p>
      {v ? (
        <dl className="ds-facts">
          <div>
            <dt>Size</dt>
            <dd className="num">
              {fmtInt(v.rows)} events {'\u00b7'} {fmtBytes(v.events_bytes)}
            </dd>
          </div>
          <div>
            <dt>Period</dt>
            <dd className="num">{period(v)}</dd>
          </div>
        </dl>
      ) : (
        <p className="muted">No current version.</p>
      )}
      <p className="ds-card-id detail-only">
        <span className="mono">{d.id}</span>
        {v ? (
          <>
            {' '}
            {'\u00b7'} v{v.version} {'\u00b7'} <HashText hash={v.events_sha256} chars={16} />
          </>
        ) : null}
      </p>
      <div className="ds-actions">
        <Link className="cta" to={paths.bookDataset(d.id)}>
          Replay
        </Link>
        <Link className="cta-secondary" to={paths.dataset(d.id)}>
          Details
        </Link>
      </div>
    </article>
  );
}

function HowToCreate() {
  return (
    <div className="card col">
      <p>No datasets are installed in the server&apos;s dataset directory.</p>
      <p>Create one with the BlackBox command-line tool, then reload this page:</p>
      <ul>
        <li>
          <code>blackbox synth</code> {'\u2014'} generates a seeded synthetic Level-2 dataset. It is labelled as generated everywhere and is not
          market data.
        </li>
        <li>
          <code>blackbox ingest-tardis</code> {'\u2014'} converts recorded Tardis.dev <code>incremental_book_L2</code> and <code>trades</code> CSV files
          that you supply.
        </li>
      </ul>
      <p>
        Run either command with <code>--help</code> for its options. Market data is never bundled: vendor redistribution terms apply.
      </p>
    </div>
  );
}

function DatasetIndex() {
  const datasets = useAsync((signal) => api.datasets({ signal }), []);
  const list = datasets.data?.items ?? null;
  return (
    <Workspace scroll ownHeading>
      <div className="page ds-page">
        <header className="hero">
          <p className="hero-eyebrow">Market data</p>
          <h1 className="hero-title">Datasets</h1>
          <p className="hero-lede">
            Every experiment replays one of these order books event by event. Each is a Level-2 order book: the prices people are bidding and
            asking, and how much is waiting at each price.
          </p>
          <p className="lede ds-kinds">
            <strong>Synthetic</strong> data is generated by a program to behave like a market; <strong>recorded</strong> data was captured from a
            real exchange.
          </p>
          <p className="note-sim">Simulated results on synthetic market data {'\u2014'} not real trading.</p>
        </header>
        {datasets.error ? <ErrorBox error={datasets.error} onRetry={datasets.reload} /> : null}
        {!list && !datasets.error ? <Spinner label="Loading datasets" /> : null}
        {datasets.data?.incomplete ? <p className="muted">First {fmtInt(datasets.data.items.length)} datasets shown.</p> : null}
        {list ? (
          list.length === 0 ? (
            <HowToCreate />
          ) : (
            <div className="card-grid">
              {list.map((d) => (
                <DatasetCard key={d.id} d={d} />
              ))}
            </div>
          )
        ) : null}
      </div>
    </Workspace>
  );
}

function DatasetDetail({ summary, ds, version }: { summary: DatasetSummary; ds: DatasetManifest; version: DatasetVersion }) {
  const [tab, setTab] = useState<DetailTab>('identity');
  const failed = failedCount(ds.quality);
  return (
    <TimeDigitsContext.Provider value={digitsForUnit(ds.timestamps.input_unit)}>
      <div className="page ds-page">
        <Link className="ds-back" to={paths.datasets()}>
          {'\u2190'} All datasets
        </Link>
        <header className="hero">
          <p className="hero-eyebrow">{ds.kind === 'synthetic' ? 'Synthetic dataset' : 'Recorded dataset'}</p>
          <h1 className="hero-title">{summary.title}</h1>
          <p className="hero-lede">{plainSource(summary)}</p>
          <p className="note-sim">{SIM_NOTE[summary.kind]}</p>
        </header>
        <div className="kpi-row">
          <div className="kpi">
            <span className="kpi-label">Events</span>
            <span className="kpi-value">{fmtInt(version.rows)}</span>
            <span className="kpi-sub">book updates and trades</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Length</span>
            <span className="kpi-value">{fmtDuration(version.end_ns - version.start_ns)}</span>
            <span className="kpi-sub">from {fmtOriginUtc(version.origin_ns, version.start_ns, 0).slice(0, 10)}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Size</span>
            <span className="kpi-value">{fmtBytes(version.events_bytes)}</span>
            <span className="kpi-sub">version {version.version}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Quality</span>
            <span className="kpi-value ds-kpi-text">{qualityText(version)}</span>
            <span className="kpi-sub">{ds.quality.checks.length} automatic checks</span>
          </div>
        </div>
        <div className="ds-actions">
          <Link className="cta" to={paths.bookDataset(summary.id)}>
            Replay the order book
          </Link>
          <Link className="cta-secondary" to={paths.strategy({ dataset: summary.id })}>
            Test a strategy on it
          </Link>
        </div>
        <MoreInfo summary="Technical details: identity, quality checks and files">
          <Tabs
            label="Dataset detail"
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'identity', label: 'Identity' },
              { id: 'quality', label: 'Quality', count: `${fmtInt(failed)} failed` },
              { id: 'files', label: 'Files', count: fmtInt(ds.source.inputs.length) },
            ]}
          >
            {tab === 'identity' ? <IdentityTab ds={ds} version={version} /> : null}
            {tab === 'quality' ? <QualityTab key={ds.id} ds={ds} /> : null}
            {tab === 'files' ? <FilesTab ds={ds} /> : null}
          </Tabs>
        </MoreInfo>
      </div>
    </TimeDigitsContext.Provider>
  );
}

/** Loads the dataset's current version with its full manifest. */
function SelectedDataset({ datasetId }: { datasetId: string }) {
  const detail = useAsync((signal) => api.dataset(datasetId, { signal }), [datasetId]);
  const d = detail.data;
  const current = d?.current_version ?? null;
  let body: ReactNode;
  if (detail.error) {
    body = (
      <div className="page ds-page">
        <Link className="ds-back" to={paths.datasets()}>
          {'\u2190'} All datasets
        </Link>
        <ErrorBox error={detail.error} onRetry={detail.reload} />
      </div>
    );
  } else if (!d) {
    body = (
      <div className="page ds-page">
        <Spinner label="Loading dataset" />
      </div>
    );
  } else if (!current) {
    body = (
      <div className="page ds-page">
        <Link className="ds-back" to={paths.datasets()}>
          {'\u2190'} All datasets
        </Link>
        <h1>{d.title}</h1>
        <p className="muted">
          Dataset <span className="mono">{d.id}</span> has no current version.
        </p>
      </div>
    );
  } else {
    body = <DatasetDetail key={`${d.id}@${current.version}`} summary={d} ds={current.manifest} version={current} />;
  }
  return (
    <Workspace context={datasetId} scroll ownHeading>
      {body}
    </Workspace>
  );
}

export default function DatasetsPage() {
  const { datasetId } = useParams<{ datasetId?: string }>();
  return datasetId === undefined ? <DatasetIndex /> : <SelectedDataset datasetId={datasetId} />;
}
