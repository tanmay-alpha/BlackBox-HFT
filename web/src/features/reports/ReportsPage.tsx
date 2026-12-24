// Research Reports (UI_DESIGN_SPEC.md §11.9). `/reports` lists saved report snapshots and the
// runs whose deterministic report can be generated; `/reports/:runId` renders a run's report
// (`GET /runs/{id}/report`, text/markdown) next to its reproducibility manifest; and
// `/reports/saved/:reportId` renders an immutable saved snapshot whose body is checked against
// its recorded SHA-256 in the browser. Markdown is rendered without raw HTML.

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { api, PAGE_LIMIT, saveDownload, saveText } from '../../api/client';
import { SimNote } from '../risk/SimNote';
import type { Report, Run, RunDetail } from '../../api/model';
import { DataTable, type Column } from '../../components/DataTable';
import { latencyLabel, strategyName } from '../../components/describe';
import { runLabelText, useDemoTitles, valueLabel } from '../../components/labels';
import { usePhone } from '../../components/PaneTabs';
import { RouteTabs } from '../../components/Tabs';
import { LIMITATIONS_HEADING, MarkdownBlocks, parseBlocks, renderInline, sectionOf, type Block } from '../../components/Markdown';
import { DASH, fmtBytes, fmtDuration, fmtInt, fmtNum, fmtPct, fmtPnl, words } from '../../components/fmt';
import { fmtNsUtc } from '../../components/ns';
import { Empty, ErrorBox, HashText, MoreInfo, Notice, Panel, Pill, Spinner, useAsync } from '../../components/ui';
import { GatedButton } from '../../shell/access';
import { useAnnounce } from '../../shell/announce';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { Workspace } from '../../shell/Workspace';
import { RunContextLinks } from '../runs/RunContextLinks';
import './reports.css';

function ReportsTabs() {
  return <RouteTabs label="Research Reports" items={[{ to: paths.reports(), label: 'Reports', end: true }]} />;
}

// ----- readable report -------------------------------------------------------------------------

/** Anchor id of a report heading (`report-identity-and-engine`). */
function headingId(text: string): string {
  return `report-${text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

/**
 * The report as a web page: headings carry anchors for the contents list, and machine-readable
 * blocks (JSON, manifests) are folded behind a disclosure so the prose reads first. Same Markdown
 * subset and sanitising as `Markdown`; nothing is dropped.
 */
function ReportDocument({ blocks }: { blocks: Block[] }) {
  const out: ReactNode[] = [];
  let run: Block[] = [];
  const flush = () => {
    if (run.length > 0) out.push(<MarkdownBlocks key={`p${out.length}`} blocks={run} />);
    run = [];
  };
  // The report's first top-level heading is the page's h1; any later top-level heading (e.g. the
  // appended limitations document) becomes h2, so the page has exactly one h1.
  let seenTitle = false;
  for (const b of blocks) {
    if (b.type === 'heading') {
      flush();
      let level = Math.min(Math.max(b.level, 1), 6);
      if (level === 1) {
        if (seenTitle) level = 2;
        seenTitle = true;
      }
      const Tag = `h${level}` as 'h1';
      out.push(
        <Tag key={`h${out.length}`} id={headingId(b.text)} className="report-heading">
          {renderInline(b.text)}
        </Tag>,
      );
    } else if (b.type === 'code' && b.text.split('\n').length > 12) {
      flush();
      out.push(
        <details key={`c${out.length}`} className="report-code">
          <summary>
            Show {b.lang || 'raw'} block ({fmtInt(b.text.split('\n').length)} lines)
          </summary>
          <MarkdownBlocks blocks={[b]} />
        </details>,
      );
    } else {
      run.push(b);
    }
  }
  flush();
  return <>{out}</>;
}

function Contents({ blocks }: { blocks: Block[] }) {
  const heads = blocks.filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading' && b.level === 2);
  if (heads.length === 0) return null;
  return (
    <Panel title="Contents">
      <nav aria-label="Report contents">
        <ol className="report-toc">
          {heads.map((h) => (
            <li key={h.text}>
              <a href={`#${headingId(h.text)}`}>{h.text}</a>
            </li>
          ))}
        </ol>
      </nav>
    </Panel>
  );
}

/** The run's identity and headline figures, as served with the run, above the full report. */
function AtAGlance({ run }: { run: RunDetail }) {
  const m = run.metrics;
  const titles = useDemoTitles();
  const gross = m.net_pnl + m.fees;
  const rows: [string, ReactNode][] = [
    ['Strategy', `${strategyName(run.strategy_kind)}, every ${fmtDuration(run.interval_ns)}`],
    ['Dataset', <span className="mono">{`${run.dataset.id} v${run.dataset.version}`}</span>],
    ['Order latency', <span className="mono">{`${latencyLabel(run.config.execution.order_latency)} (entry / response)`}</span>],
    ['Net P&L', <span className="mono">{`${fmtPnl(m.net_pnl)} quote (${m.net_pnl < 0 ? 'loss' : m.net_pnl > 0 ? 'gain' : 'no change'})`}</span>],
    ['Gross trading P&L', <span className="mono">{`${fmtPnl(gross)} quote, before fees`}</span>],
    ['Fees', <span className="mono">{`${fmtNum(m.fees, 4)} quote`}</span>],
    ['Max drawdown', <span className="mono">{`${fmtNum(m.max_drawdown, 4)} quote`}</span>],
    ['Order fill ratio', <span className="mono">{`${fmtPct(m.fill_ratio_orders)} of ${fmtInt(m.orders_submitted)} orders`}</span>],
  ];
  return (
    <section className="report-glance" aria-labelledby="report-glance-title">
      <h2 id="report-glance-title" className="report-glance-title" title={run.label ?? undefined}>
        {run.label ? runLabelText(run.label, titles) : 'Unlabelled run'}
      </h2>
      <p className="lede report-answer">
        {strategyName(run.strategy_kind)} {m.net_pnl < 0 ? 'lost' : m.net_pnl > 0 ? 'made' : 'broke even, at'} <span className="tnum">{fmtNum(Math.abs(m.net_pnl), 2)}</span> after fees; the worst
        drop from a peak was <span className="tnum">{fmtNum(m.max_drawdown, 2)}</span>, and {fmtPct(m.fill_ratio_orders)} of its {fmtInt(m.orders_submitted)} orders got a fill (traded).
      </p>
      <SimNote datasetId={run.dataset.id} />
      <MoreInfo summary="Run settings and headline numbers">
      <dl className="kv">
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
      </dl>
      </MoreInfo>
      <p className="note">
        Simulated on a replay of the run&apos;s dataset without market impact; simulated fills and estimated queue position are modeled. The full report follows; Download .md saves the same
        text. <Link to={paths.riskRun(run.run_id)}>Charts in Risk &amp; P&amp;L</Link>
      </p>
    </section>
  );
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ----- index -----------------------------------------------------------------------------------

function ReportsIndex() {
  const navigate = useNavigate();
  const saved = useAsync((signal) => api.reportsPage({ limit: PAGE_LIMIT }, { signal }), []);
  const runs = useAsync((signal) => api.runs({}, { signal }), []);
  const titles = useDemoTitles();
  // Simple mode lists what a reader picks a report by; identifiers and hashes are Detailed only.
  const detailed = useDetail() === 'detailed';

  const savedColumns = useMemo<Column<Report>[]>(
    () => [
      { id: 'title', header: 'Title', rowHeader: true, cell: (r) => <Link to={paths.savedReport(r.id)}>{r.title}</Link>, raw: (r) => r.title },
      { id: 'kind', header: 'Kind', cell: (r) => words(r.kind) },
      ...(detailed
        ? ([
            { id: 'subject', header: 'Subject', cell: (r) => <span className="mono">{r.subject_id}</span> },
            { id: 'created', header: 'Created (UTC)', cell: (r) => <span className="mono">{fmtNsUtc(r.created_at_ns, 0)}</span>, sortValue: (r) => BigInt(r.created_at_ns) },
            { id: 'size', header: 'Size', numeric: true, cell: (r) => fmtBytes(r.size_bytes), sortValue: (r) => r.size_bytes },
            { id: 'sha', header: 'Body SHA-256', cell: (r) => <HashText hash={r.body_sha256} /> },
          ] satisfies Column<Report>[])
        : []),
    ],
    [detailed],
  );
  const runColumns = useMemo<Column<Run>[]>(
    () => [
      ...(detailed
        ? ([{ id: 'run', header: 'Run', rowHeader: true, cell: (r) => <Link className="mono" to={paths.report(r.run_id)}>{r.run_id}</Link>, raw: (r) => r.run_id }] satisfies Column<Run>[])
        : []),
      {
        id: 'label',
        header: detailed ? 'Label' : 'Run',
        rowHeader: !detailed,
        cell: (r) => {
          const text = r.label ? runLabelText(r.label, titles) : 'Unlabelled run';
          return detailed ? (
            <span title={r.label ?? undefined}>{text}</span>
          ) : (
            <Link to={paths.report(r.run_id)} title={r.label ?? undefined}>
              {text}
            </Link>
          );
        },
        raw: (r) => r.label ?? '',
        sortValue: (r) => r.label ?? '',
      },
      { id: 'strategy', header: 'Strategy', cell: (r) => <span>{strategyName(r.strategy_kind)} every {fmtDuration(r.interval_ns)}</span> },
      ...(detailed
        ? ([
            { id: 'dataset', header: 'Dataset', cell: (r) => <span className="mono">{r.dataset.id} v{r.dataset.version}</span> },
            { id: 'created', header: 'Created (UTC)', cell: (r) => <span className="mono">{fmtNsUtc(r.created_at_ns, 0)}</span>, sortValue: (r) => BigInt(r.created_at_ns) },
          ] satisfies Column<Run>[])
        : []),
      {
        id: 'net',
        header: detailed ? 'Net P&L' : 'Profit after fees',
        unit: 'quote',
        numeric: true,
        cell: (r) => fmtPnl(r.metrics.net_pnl, detailed ? undefined : 2),
        sortValue: (r) => r.metrics.net_pnl,
      },
    ],
    [titles, detailed],
  );

  return (
    <Workspace toolbar={<ReportsTabs />} scroll>
      <div className="col reports-index">
        <Panel
          title="Saved reports"
          flush
          caption={saved.data?.next_cursor ? `First ${PAGE_LIMIT} saved reports shown.` : detailed ? 'Immutable snapshots; each body is stored with its SHA-256.' : 'Reports saved as fixed snapshots.'}
        >
          {saved.loading ? <Spinner label="Loading saved reports" /> : null}
          <ErrorBox error={saved.error} onRetry={saved.reload} />
          {saved.data ? (
            <DataTable
              label="Saved reports"
              columns={savedColumns}
              rows={saved.data.items}
              rowKey={(r) => r.id}
              onActivate={(r) => navigate(paths.savedReport(r.id))}
              empty={<Empty>No saved reports in this workspace. Open a run report and use "Save snapshot".</Empty>}
            />
          ) : null}
        </Panel>
        <Panel title="Run reports" flush caption={runs.data?.incomplete ? `List incomplete: first ${runs.data.items.length} runs shown.` : 'Generated on demand; deterministic for a run.'}>
          {runs.loading ? <Spinner label="Loading runs" /> : null}
          <ErrorBox error={runs.error} onRetry={runs.reload} />
          {runs.data ? (
            <DataTable
              label="Runs"
              columns={runColumns}
              rows={runs.data.items}
              rowKey={(r) => r.run_id}
              onActivate={(r) => navigate(paths.report(r.run_id))}
              empty={<Empty>No completed runs are visible in this workspace.</Empty>}
            />
          ) : null}
        </Panel>
      </div>
    </Workspace>
  );
}

// ----- run report ------------------------------------------------------------------------------

function ManifestPanel({ run }: { run: RunDetail }) {
  return (
    <Panel title="Reproducibility manifest" basis="observed">
      <dl className="kv" data-testid="report-manifest">
        <dt>Run</dt>
        <dd className="mono">{run.run_id}</dd>
        <dt>Config fingerprint</dt>
        <dd className="mono wrap-anywhere">{run.fingerprint}</dd>
        <dt>Dataset</dt>
        <dd className="mono">
          {run.dataset.id} version {run.dataset.version}
        </dd>
        <dt>Dataset content hash</dt>
        <dd className="mono wrap-anywhere">{run.dataset.events_sha256}</dd>
        <dt>Dataset origin</dt>
        <dd className="mono">{fmtNsUtc(run.dataset.origin_ns, 3)}</dd>
        <dt>Platform class</dt>
        <dd>
          <span className="mono">{run.platform}</span>{' '}
          {run.canonical ? <Pill tone="ok">canonical</Pill> : <Pill tone="warn" title="Computed on a platform other than the deployment's canonical result platform.">non-canonical</Pill>}
        </dd>
        <dt>Result hash</dt>
        <dd className="mono wrap-anywhere">{run.result_sha256}</dd>
        <dt>Summary hash</dt>
        <dd className="mono wrap-anywhere">{run.summary_sha256}</dd>
        <dt>Bundle</dt>
        <dd className="mono wrap-anywhere">
          {run.bundle ? `format v${run.bundle.format_version} \u00b7 ${fmtBytes(run.bundle.size_bytes)} \u00b7 ${run.bundle.sha256}` : 'no bundle recorded'}
        </dd>
        <dt>Engine</dt>
        <dd className="mono">
          {run.engine.name} {run.engine.version}
        </dd>
        <dt>BlackBox</dt>
        <dd className="mono">
          {run.blackbox_version} ({run.build_profile}) {'\u00b7'} contract v{run.contract_version} {'\u00b7'} simulation revision {run.simulation_revision}
        </dd>
        <dt>Seed</dt>
        <dd className="mono">{run.config.seed}</dd>
        <dt>Wall time</dt>
        <dd className="mono">{fmtNum(run.wall_time_ms, 0)} ms (informational; not hashed)</dd>
        <dt>Created</dt>
        <dd className="mono">{fmtNsUtc(run.created_at_ns, 3)}</dd>
      </dl>
    </Panel>
  );
}

function RunReport({ runId }: { runId: string }) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const run = useAsync((signal) => api.run(runId, { signal }), [runId]);
  const report = useAsync((signal) => api.runReport(runId, { signal }), [runId]);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const phone = usePhone();
  const limitations = useMemo(() => (report.data ? sectionOf(report.data, LIMITATIONS_HEADING) : null), [report.data]);
  const blocks = useMemo(() => (report.data ? parseBlocks(report.data) : null), [report.data]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(e);
    } finally {
      setBusy(false);
    }
  };

  const secondary = (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void act(async () => saveDownload(await api.runExport(runId)))}
        title="The verified run bundle (gzip NDJSON, format v1); `blackbox verify-bundle` checks it offline."
        data-testid="download-bundle"
      >
        Download bundle (.bbz)
      </button>
      <GatedButton
        blockedReason={busy ? 'Working\u2026' : null}
        data-testid="save-report"
        onClick={() =>
          void act(async () => {
            const title = `Run ${runId}${run.data?.label ? `: ${run.data.label}` : ''}`;
            const saved = await api.createReport('run', runId, title);
            announce(`Report snapshot saved (${saved.id}).`);
            navigate(paths.savedReport(saved.id));
          })
        }
      >
        Save snapshot
      </GatedButton>
      <RunContextLinks runId={runId} omit={['report']} />
    </>
  );
  // Phones: the bundle, snapshot and run views sit behind one disclosure so the toolbar is one row.
  const toolbar = (
    <>
      <ReportsTabs />
      <button type="button" disabled={!report.data} onClick={() => report.data && saveText(report.data, `run-${runId}-report.md`)} data-testid="download-report">
        Download .md
      </button>
      {phone ? (
        <details className="ws-more">
          <summary>More</summary>
          <div className="ws-more-body">{secondary}</div>
        </details>
      ) : (
        secondary
      )}
    </>
  );

  // The report renders only once the run has settled: the summary (or the run's error) takes the
  // top of the page first, so neither it nor an error arriving later pushes the report, the report
  // spinner or the side column down after they have been painted (layout shift).
  const shown = run.loading ? null : blocks;

  return (
    <Workspace context={`report ${runId}`} toolbar={toolbar} scroll ownHeading={shown?.some((b) => b.type === 'heading' && b.level === 1) ?? false}>
      <div className="reports-run">
        <div className="col reports-main">
          <ErrorBox error={actionError} />
          {run.loading ? <Spinner label="Loading run" /> : null}
          {run.data ? <AtAGlance run={run.data} /> : null}
          <ErrorBox error={run.error} onRetry={run.reload} />
          {/* Below the summary: removing it when the report arrives moves nothing above it. */}
          {!run.loading && report.loading ? <Spinner label="Generating report" /> : null}
          {run.loading ? null : <ErrorBox error={report.error} onRetry={report.reload} />}
          {shown ? (
            <article className="report-doc" aria-label={`Research report of run ${runId}`}>
              <ReportDocument blocks={shown} />
            </article>
          ) : null}
        </div>
        {/* The side column fills in with the report, so Contents never pushes the panels below it
            down after they have been painted (layout shift). */}
        <aside className="col reports-side">
          {shown ? (
            <>
              <Contents blocks={shown} />
              <Panel title="Limitations" caption="Verbatim from the report.">
                {limitations && limitations.length > 0 ? (
                  <MarkdownBlocks blocks={limitations} />
                ) : limitations ? (
                  <p className="note">
                    The report states its limitations as separate sections, starting at{' '}
                    {shown
                      .filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading' && LIMITATIONS_HEADING.test(b.text))
                      .slice(0, 1)
                      .map((h) => (
                        <a key={h.text} href={`#${headingId(h.text)}`}>
                          {h.text}
                        </a>
                      ))}{' '}
                    in Contents.
                  </p>
                ) : (
                  <Empty>The report has no limitations section.</Empty>
                )}
              </Panel>
              {run.data ? (
                <MoreInfo summary="Reproducibility details">
                  <ManifestPanel run={run.data} />
                </MoreInfo>
              ) : null}
            </>
          ) : null}
        </aside>
      </div>
    </Workspace>
  );
}

// ----- saved report ----------------------------------------------------------------------------

function SavedReport({ reportId }: { reportId: string }) {
  const meta = useAsync((signal) => api.report(reportId, { signal }), [reportId]);
  const body = useAsync(async (signal) => {
    const text = await api.reportContent(reportId, { signal });
    return { text, sha: await sha256Hex(text) };
  }, [reportId]);
  const m = meta.data;
  const verified = m && body.data ? body.data.sha === m.body_sha256 : null;

  const toolbar = (
    <>
      <ReportsTabs />
      <button type="button" disabled={!body.data} onClick={() => body.data && saveText(body.data.text, `report-${reportId}.md`)}>
        Download .md
      </button>
      {m?.kind === 'run' && m.subject_id ? <Link to={paths.report(m.subject_id)}>Live run report</Link> : null}
    </>
  );

  return (
    <Workspace context={`saved report ${reportId.slice(0, 12)}`} toolbar={toolbar} scroll ownHeading={Boolean(body.data && /^# /m.test(body.data.text))}>
      <div className="reports-run">
        <div className="col reports-main">
          {verified === false ? (
            <Notice tag="INTEGRITY" tone="error">
              The body's SHA-256 ({body.data?.sha}) does not match the recorded {m?.body_sha256}. The content is shown but must not be trusted.
            </Notice>
          ) : null}
          {body.loading ? <Spinner label="Loading report" /> : null}
          <ErrorBox error={body.error} onRetry={body.reload} />
          {body.data ? (
            <article className="report-doc" aria-label="Saved research report">
              <ReportDocument blocks={parseBlocks(body.data.text)} />
            </article>
          ) : null}
        </div>
        <aside className="col reports-side">
          <ErrorBox error={meta.error} onRetry={meta.reload} />
          {m ? (
            <Panel title="Snapshot">
              <dl className="kv">
                <dt>Title</dt>
                <dd>{m.title}</dd>
                <dt>Kind</dt>
                <dd title={m.kind}>{valueLabel(m.kind)}</dd>
                <dt>Subject</dt>
                <dd className="mono">{m.subject_id}</dd>
                <dt>Generator</dt>
                <dd className="mono">v{m.generator_version} ({m.format})</dd>
                <dt>Created</dt>
                <dd className="mono">{fmtNsUtc(m.created_at_ns, 3)}</dd>
                <dt>Body SHA-256</dt>
                <dd className="mono wrap-anywhere">{m.body_sha256}</dd>
                <dt>Checked here</dt>
                <dd>{verified === null ? DASH : verified ? <Pill tone="ok">matches</Pill> : <Pill tone="error">mismatch</Pill>}</dd>
              </dl>
            </Panel>
          ) : null}
        </aside>
      </div>
    </Workspace>
  );
}

export default function ReportsPage() {
  const { runId, reportId } = useParams();
  if (reportId) return <SavedReport reportId={reportId} />;
  if (runId) return <RunReport runId={runId} />;
  return <ReportsIndex />;
}
