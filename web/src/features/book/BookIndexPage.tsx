// Replay chooser (`/book`): what an order book is in one line, then a card per dataset (market only)
// and per stored run (the run's simulated orders replayed on top). Full tables sit behind MoreInfo.

import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { api, type Collected } from '../../api/client';
import type { DatasetSummary, Run } from '../../api/model';
import { DataTable } from '../../components/DataTable';
import type { Column } from '../../components/DataTable';
import { strategyName } from '../../components/describe';
import { DASH, fmtDuration, fmtInt } from '../../components/fmt';
import { ErrorBox, HashText, MoreInfo, Notice, Spinner, useAsync } from '../../components/ui';
import type { AsyncResult } from '../../components/ui';
import { paths } from '../../shell/paths';
import { runLabelText, useDemoTitles } from '../../components/labels';
import { Workspace } from '../../shell/Workspace';
import { strategyPhrase } from './strategyTitle';
import './book.css';

function Listing<T>({
  result,
  loadingLabel,
  noun,
  children,
}: {
  result: AsyncResult<Collected<T>>;
  loadingLabel: string;
  noun: string;
  children: (rows: T[]) => ReactNode;
}) {
  if (result.error) return <ErrorBox error={result.error} onRetry={result.reload} />;
  if (!result.data) return <Spinner label={loadingLabel} />;
  return (
    <>
      {result.data.incomplete ? (
        <Notice tag="List incomplete">
          First {fmtInt(result.data.items.length)} {noun} shown.
        </Notice>
      ) : null}
      {children(result.data.items)}
    </>
  );
}

/** Cards shown before the full list moves behind "All stored runs". */
const RUN_CARDS = 6;

function DatasetCard({ d }: { d: DatasetSummary }) {
  const v = d.current_version;
  return (
    <Link className="card card-link book-card" to={paths.bookDataset(d.id)}>
      <span className="book-card-kicker">{d.kind === 'synthetic' ? 'Synthetic market' : 'Recorded market'}</span>
      <span className="book-card-title">{d.title}</span>
      <span className="muted book-card-sub">
        {v ? `${fmtDuration(v.end_ns - v.start_ns)} of order-book activity · ${fmtInt(v.rows)} events` : 'No version loaded yet'}
      </span>
      <span className="book-card-go">Replay the market {'\u2192'}</span>
    </Link>
  );
}

function RunCard({ r, titles }: { r: Run; titles: ReadonlyMap<string, string> }) {
  return (
    <Link className="card card-link book-card" to={paths.bookRun(r.run_id)}>
      <span className="book-card-kicker">Watch a simulated strategy trade · {r.dataset.id}</span>
      <span className="book-card-title">
        {r.config === null && r.label ? runLabelText(r.label, titles) : `Watch ${strategyPhrase(r.config)} trade`}
      </span>
      {r.config !== null && r.label ? <span className="muted book-card-sub">{runLabelText(r.label, titles)}</span> : null}
      <span className="muted book-card-sub">
        {fmtInt(r.counts.orders)} orders · {fmtInt(r.counts.fills)} fills (orders that traded)
      </span>
      <span className="book-card-go">Watch it trade {'\u2192'}</span>
    </Link>
  );
}

export default function BookIndexPage() {
  const navigate = useNavigate();
  const demoTitles = useDemoTitles();
  const datasets = useAsync((signal) => api.datasets({ signal }), []);
  const runs = useAsync((signal) => api.runs({}, { signal }), []);

  const datasetColumns: Column<DatasetSummary>[] = [
    {
      id: 'id',
      header: 'Dataset',
      rowHeader: true,
      cell: (d) => (
        <Link className="mono" to={paths.bookDataset(d.id)}>
          {d.id}
        </Link>
      ),
      sortValue: (d) => d.id,
      raw: (d) => d.id,
    },
    { id: 'title', header: 'Title', cell: (d) => d.title, sortValue: (d) => d.title },
    { id: 'kind', header: 'Kind', width: 100, cell: (d) => (d.kind === 'synthetic' ? 'synthetic' : 'recorded'), sortValue: (d) => d.kind },
    {
      id: 'version',
      header: 'Version',
      cell: (d) =>
        d.current_version ? (
          <span className="mono">
            v{d.current_version.version} <HashText hash={d.current_version.events_sha256} chars={10} />
          </span>
        ) : (
          DASH
        ),
      sortValue: (d) => d.current_version?.version ?? null,
      raw: (d) => (d.current_version ? `v${d.current_version.version} ${d.current_version.events_sha256}` : ''),
    },
    {
      id: 'events',
      header: 'Events',
      unit: 'count',
      numeric: true,
      cell: (d) => fmtInt(d.current_version?.rows ?? null),
      sortValue: (d) => d.current_version?.rows ?? null,
      raw: (d) => (d.current_version ? String(d.current_version.rows) : ''),
    },
  ];

  const runColumns: Column<Run>[] = [
    {
      id: 'run',
      header: 'Run',
      rowHeader: true,
      cell: (r) => (
        <Link className="mono" to={paths.bookRun(r.run_id)}>
          {r.run_id}
        </Link>
      ),
      sortValue: (r) => r.run_id,
      raw: (r) => r.run_id,
    },
    {
      id: 'label',
      header: 'Label',
      cell: (r) => (r.label ? <span title={r.label}>{runLabelText(r.label, demoTitles)}</span> : <span className="dim">unlabelled</span>),
      sortValue: (r) => r.label,
      raw: (r) => r.label ?? '',
    },
    {
      id: 'strategy',
      header: 'Strategy',
      cell: (r) => (
        <span>
          {strategyName(r.strategy_kind)} every {fmtDuration(r.interval_ns)}
        </span>
      ),
      sortValue: (r) => r.strategy_kind,
    },
    { id: 'orders', header: 'Orders', unit: 'count', numeric: true, cell: (r) => fmtInt(r.counts.orders), sortValue: (r) => r.counts.orders },
    { id: 'fills', header: 'Fills', unit: 'count', numeric: true, cell: (r) => fmtInt(r.counts.fills), sortValue: (r) => r.counts.fills },
  ];

  return (
    <Workspace ownHeading>
      <div className="page book-index">
        <header className="hero">
          <p className="hero-eyebrow">Replay</p>
          <h1 className="hero-title">Replay the market</h1>
          <p className="hero-lede">
            An order book is the live list of buy and sell orders waiting at each price. Pick a market to watch its book
            move, or a strategy to watch it trade inside that market.
          </p>
          <p className="note-sim">Simulated results on synthetic market data {'\u2014'} not real trading.</p>
        </header>

        <section className="book-section" aria-labelledby="book-runs">
          <h2 id="book-runs">Watch a strategy trade</h2>
          <Listing result={runs} loadingLabel="Loading strategies" noun="runs">
            {(rows) =>
              rows.length === 0 ? (
                <p className="muted">No stored runs yet. Run a simulation first.</p>
              ) : (
                <>
                  <div className="card-grid">
                    {rows.slice(0, RUN_CARDS).map((r) => (
                      <RunCard key={r.run_id} r={r} titles={demoTitles} />
                    ))}
                  </div>
                  <MoreInfo summary={`All stored runs (${fmtInt(rows.length)})`}>
                    <div className="book-table">
                      <DataTable
                        label="Stored runs"
                        rows={rows}
                        rowKey={(r) => r.run_id}
                        columns={runColumns}
                        onActivate={(r) => navigate(paths.bookRun(r.run_id))}
                        empty="No stored runs."
                      />
                    </div>
                  </MoreInfo>
                </>
              )
            }
          </Listing>
        </section>

        <section className="book-section" aria-labelledby="book-data">
          <h2 id="book-data">Watch a market</h2>
          <Listing result={datasets} loadingLabel="Loading markets" noun="datasets">
            {(rows) =>
              rows.length === 0 ? (
                <p className="muted">No datasets on this server.</p>
              ) : (
                <>
                  <div className="card-grid">
                    {rows.map((d) => (
                      <DatasetCard key={d.id} d={d} />
                    ))}
                  </div>
                  <div className="detail-only book-table">
                    <DataTable
                      label="Datasets"
                      rows={rows}
                      rowKey={(d) => d.id}
                      columns={datasetColumns}
                      onActivate={(d) => navigate(paths.bookDataset(d.id))}
                      empty="No datasets on this server."
                    />
                  </div>
                </>
              )
            }
          </Listing>
        </section>
      </div>
    </Workspace>
  );
}
