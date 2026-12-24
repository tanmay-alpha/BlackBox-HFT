// Shared presentational primitives and the data-loading hook used by every workspace
// (UI_DESIGN_SPEC.md §6.3, §6.6, §6.9, §6.10).

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { describeError, isAbort } from '../api/client';
import type { Basis, Side } from '../api/types';
import { DASH, fmtClock, shortHash } from './fmt';
import { isWakingError, useApiPhase } from '../shell/health';
import { useDetail } from '../shell/settings';
import { relParts, type NsDigits, type NsInput } from './ns';

// ----- Panel ------------------------------------------------------------------------------

export interface PanelProps {
  title: ReactNode;
  /** Right-aligned header controls. */
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** One-line honesty caption under the header ("Observed L2. Downsampled 1:200 ms."). */
  caption?: ReactNode;
  /** Evidence basis of the panel's content, shown as a badge after the title. */
  basis?: Basis;
  /** Body without padding (tables, charts). */
  flush?: boolean;
  /** Body fills the remaining height and scrolls internally (docked panels). */
  fill?: boolean;
  /** Collapse to the header with a `^` toggle. */
  collapsible?: boolean;
}

/** A titled region with a quiet header, optional caption and body on `--bg-1`. */
export function Panel({ title, actions, children, className, caption, basis, flush, fill, collapsible }: PanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const bodyId = useId();
  const classes = ['panel', fill ? 'panel-fill' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <section className={classes}>
      <header className="panel-head">
        <h2 className="panel-title">{title}</h2>
        {basis ? <BasisBadge basis={basis} /> : null}
        <div className="panel-actions">
          {actions}
          {collapsible ? (
            <button
              type="button"
              className="btn-icon"
              aria-expanded={!collapsed}
              aria-controls={bodyId}
              aria-label={collapsed ? 'Expand panel' : 'Collapse panel'}
              title={collapsed ? 'Expand panel' : 'Collapse panel'}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? '\u02c5' : '\u02c4'}
            </button>
          ) : null}
        </div>
      </header>
      {caption && !collapsed ? <p className="panel-caption">{caption}</p> : null}
      <div id={bodyId} className={flush ? 'panel-body panel-body-flush' : 'panel-body'} hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

// ----- MoreInfo ---------------------------------------------------------------------------

/**
 * Secondary explanation (method, caveat, identifiers) behind a quiet disclosure. Closed in the
 * simple detail level, open in the detailed one; the reader can toggle it either way.
 */
export function MoreInfo({ summary = 'How this works', children, className }: { summary?: ReactNode; children: ReactNode; className?: string }) {
  const detail = useDetail();
  return (
    <details className={['more-info', className ?? ''].filter(Boolean).join(' ')} open={detail === 'detailed' || undefined}>
      <summary>{summary}</summary>
      <div className="more-info-body">{children}</div>
    </details>
  );
}

// ----- Badge ------------------------------------------------------------------------------

export type BadgeKind =
  | 'observed'
  | 'modeled'
  | 'derived'
  | 'unobservable'
  | 'engine'
  | 'strategy'
  | 'recorder'
  | 'buy'
  | 'sell'
  | 'ok'
  | 'warn'
  | 'error'
  | 'neutral';

export interface BadgeProps {
  kind: BadgeKind;
  children: ReactNode;
  /** Tooltip explaining the badge. */
  title?: string;
}

export function Badge({ kind, children, title }: BadgeProps) {
  return (
    <span className={`badge badge-${kind}`} title={title}>
      {children}
    </span>
  );
}

/**
 * Visible name of each evidence basis (docs/engineering/EVIDENCE_TERMINOLOGY.md). The `observed`
 * basis covers source events and state reconstructed from them; whether those events are recorded
 * or synthetic is the dataset's kind, so the badge never says "observed" on its own.
 */
export const BASIS_LABEL: Record<Basis, string> = {
  observed: 'source data',
  modeled: 'modeled',
  derived: 'derived',
  unobservable: 'unobservable',
};

/** What each evidence basis means. The single wording used by badges and the legend. */
export const BASIS_MEANING: Record<Basis, string> = {
  observed:
    'A source event of the dataset, or book state reconstructed from those events. Recorded market data or synthetic generated events, as the dataset kind declares.',
  modeled:
    'Output of the configured simulation model (estimated queue position, latency, modeled decisions, simulated fills). An estimate, not a fact.',
  derived: 'Arithmetic over source data and modeled values (a derived metric).',
  unobservable: 'An unobservable counterfactual: not knowable from the available data.',
};

const BASIS_ORDER: Basis[] = ['observed', 'modeled', 'derived', 'unobservable'];

/** Badge for one of the four evidence bases, with its meaning as the tooltip. */
export function BasisBadge({ basis }: { basis: Basis }) {
  return (
    <Badge kind={basis} title={BASIS_MEANING[basis]}>
      {BASIS_LABEL[basis]}
    </Badge>
  );
}

/** Legend explaining the four evidence bases. */
export function BasisLegend() {
  return (
    <ul className="basis-legend" aria-label="Evidence basis legend">
      {BASIS_ORDER.map((b) => (
        <li key={b}>
          <span>
            <Badge kind={b}>{BASIS_LABEL[b]}</Badge>
          </span>
          <span>{BASIS_MEANING[b]}</span>
        </li>
      ))}
    </ul>
  );
}

export function SideBadge({ side }: { side: Side | null }) {
  if (side === null) return <Badge kind="neutral">n/a</Badge>;
  return <Badge kind={side}>{side}</Badge>;
}

/** Status pill: uppercase text plus a shape, so state never depends on colour (§6.6). */
export function Pill({ tone, children, title }: { tone: 'ok' | 'warn' | 'error' | 'neutral' | 'info'; children: ReactNode; title?: string }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {children}
    </span>
  );
}

// ----- Stat (KPI strip cell) --------------------------------------------------------------

export interface StatProps {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
}

export function Stat({ label, value, hint }: StatProps) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint !== undefined && hint !== null ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}

// ----- Loading / ErrorBox / Empty / Notice ------------------------------------------------

/** Seconds since mount, updated once a second (for "Loading… 3 s"). */
export function useElapsedSeconds(): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return elapsed;
}

/** What a sleeping free-tier host needs, in plain words. */
export const WAKING_TEXT = 'Waking the demo server (free hosting) \u2014 this can take up to a minute.';

/**
 * Loading line: a small turning ring (static under reduced motion), the label and an elapsed-time
 * counter. While the API is waking it says so, on its own line. The counter is visual only:
 * inside the status region it would be re-announced every second.
 */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  const elapsed = useElapsedSeconds();
  const waking = useApiPhase() === 'waking';
  return (
    <span className="spinner" role="status">
      <span className="spinner-ring" aria-hidden="true" />
      <span>
        {label}
        {'\u2026'}
        {elapsed > 0 ? <span className="spinner-elapsed" aria-hidden="true">{` ${elapsed} s`}</span> : null}
      </span>
      {waking ? <span className="spinner-waking">{WAKING_TEXT}</span> : null}
    </span>
  );
}

/** A plain-language title for each failure state; the server's own words follow it. */
const ERROR_TITLE: Partial<Record<string, string>> = {
  waking: 'The demo server is waking up',
  network: 'Can\u2019t reach the server',
  unauthorized: 'Your API key was not accepted',
  forbidden: 'Your API key can\u2019t do this',
  not_found: 'We couldn\u2019t find that',
  conflict: 'This changed since it was loaded',
  invalid: 'Some settings need fixing',
  budget_exceeded: 'That is too large for the demo server',
  rate_limited: 'Too many requests \u2014 please wait a moment',
  quota_exceeded: 'You\u2019ve reached your usage limit',
  response_too_large: 'That answer is too large to load at once',
  unavailable: 'The server is busy right now',
};

/**
 * A failure in plain language: a title for its kind, the server's message and what to do, then a
 * Retry button. The technical record (code, status, request id and the envelope's `details`:
 * limits, quotas, every `invalid_config` problem, API_CONTRACT §2) is kept verbatim behind
 * "Technical details", open in the detailed view.
 */
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const [copied, setCopied] = useState(false);
  const detail = useDetail();
  if (error === null || error === undefined) return null;
  const view = describeError(error);
  const copy = () => {
    void navigator.clipboard?.writeText([view.head, view.message, ...view.facts].join('\n')).then(() => setCopied(true));
  };
  return (
    <div className="error-box" role="alert" data-error-state={view.state}>
      <div className="error-box-head">{ERROR_TITLE[view.state] ?? 'Something went wrong'}</div>
      <div className="error-box-message">{view.message}</div>
      {view.action ? <div className="error-box-action">{view.action}</div> : null}
      {onRetry && view.state !== 'not_found' ? (
        <div className="error-box-actions">
          <button type="button" className="btn-primary" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      <details className="error-box-tech" open={detail === 'detailed' || undefined}>
        <summary>Technical details</summary>
        <p className="mono error-box-code">{view.head}</p>
        {view.facts.length > 0 ? (
          <ul className="error-box-facts mono">
            {view.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : null}
        <button type="button" className="btn-sm" onClick={copy}>
          {copied ? 'Copied' : 'Copy details'}
        </button>
      </details>
    </div>
  );
}

export function Empty({ children }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export type NoticeTone = 'warn' | 'info' | 'modeled' | 'error';

/** Inline notice: a 2 px left rule, an uppercase tag and one sentence (§6.10). Not dismissible. */
export function Notice({ tag, tone = 'warn', children }: { tag: string; tone?: NoticeTone; children: ReactNode }) {
  return (
    <div className={tone === 'warn' ? 'notice' : `notice notice-${tone}`} role="note">
      <span className="notice-tag">{tag}</span>
      <span>{children}</span>
    </div>
  );
}

// ----- time and hash text -----------------------------------------------------------------

/**
 * Fraction digits of the dataset in view, from its declared timestamp resolution
 * (`digitsForUnit(manifest.timestamps.input_unit)`). Unknown resolution shows all nine digits
 * with the sub-microsecond group dimmed (§7.3, §16).
 */
export const TimeDigitsContext = createContext<NsDigits>(9);

/**
 * Dataset-relative time, `+mm:ss.mmm uuu`: the sub-millisecond groups are dimmed and the
 * exact nanosecond value is in the tooltip. `null` renders an em dash.
 */
export function ClockText({ ns, digits }: { ns: NsInput | null; digits?: NsDigits }) {
  const contextDigits = useContext(TimeDigitsContext);
  if (ns === null) return <span className="mono dim">{DASH}</span>;
  const d = digits ?? contextDigits;
  let parts;
  try {
    parts = relParts(ns, d);
  } catch {
    return <span className="mono dim">{fmtClock(ns, d)}</span>;
  }
  const [ms, ...sub] = parts.groups;
  return (
    <span className="mono nowrap" title={`${String(ns)} ns after dataset origin`}>
      {parts.sign}
      {parts.clock}
      {ms !== undefined ? `.${ms}` : null}
      {sub.length > 0 ? <span className="dim">{sub.map((g) => `\u2009${g}`).join('')}</span> : null}
    </span>
  );
}

/**
 * Long identifier (digest, run or comparison id) shortened in the middle: the first `chars`
 * characters, an ellipsis and the last four, so ids sharing a prefix stay distinguishable. The full
 * value is the title, is read by assistive technology, and is copied on double-click.
 */
export function HashText({ hash, chars = 12 }: { hash: string; chars?: number }) {
  const tail = hash.length > chars + 8 ? 4 : 0;
  const truncated = hash.length > chars;
  return (
    <span
      className="mono"
      title={hash}
      onDoubleClick={truncated ? () => void navigator.clipboard?.writeText(hash).catch(() => undefined) : undefined}
    >
      {shortHash(hash, chars)}
      {truncated ? <span className="visually-hidden">{hash.slice(chars, hash.length - tail)}</span> : null}
      {truncated ? <span className="dim" aria-hidden="true">{'\u2026'}</span> : null}
      {tail > 0 ? hash.slice(-tail) : null}
    </span>
  );
}

// ----- useAsync ---------------------------------------------------------------------------

export interface AsyncResult<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** Runs `fn` again with the same dependencies, keeping the current data until it settles. */
  reload: () => void;
}

interface AsyncState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** The dependency values this state belongs to. */
  deps: unknown[];
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Runs `fn` whenever `deps` change and exposes its result. A call that has been superseded
 * (newer deps, a reload, or unmount) is aborted through `signal` and never writes its result,
 * and data loaded for old deps is never returned for new ones. A call that failed because the
 * API was asleep (cold start) is retried once when the health poll next reports the API up, so
 * a page opened during a cold start fills in without a click; nothing else is retried.
 */
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[]): AsyncResult<T> {
  const [state, setState] = useState<AsyncState<T>>({
    data: null,
    error: null,
    loading: true,
    deps,
  });
  const [nonce, setNonce] = useState(0);
  const lastNonce = useRef(0);

  useEffect(() => {
    const ctl = new AbortController();
    const isReload = lastNonce.current !== nonce;
    lastNonce.current = nonce;
    setState((prev) => ({
      data: isReload && sameDeps(prev.deps, deps) ? prev.data : null,
      error: null,
      loading: true,
      deps,
    }));

    let pending: Promise<T>;
    try {
      pending = fn(ctl.signal);
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending.then(
      (data) => {
        if (!ctl.signal.aborted) setState({ data, error: null, loading: false, deps });
      },
      (e: unknown) => {
        if (ctl.signal.aborted || isAbort(e)) return;
        const error = e instanceof Error ? e : new Error(String(e));
        setState({ data: null, error, loading: false, deps });
      },
    );
    return () => ctl.abort();
    // `fn` is intentionally not a dependency: callers pass an inline closure and list what it
    // reads in `deps`, exactly like `useEffect`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const phase = useApiPhase();
  const prevPhase = useRef(phase);
  const failedAsleep = state.error !== null && isWakingError(state.error);
  useEffect(() => {
    const was = prevPhase.current;
    prevPhase.current = phase;
    if (phase === 'ok' && was !== null && was !== 'ok' && failedAsleep) reload();
  }, [phase, failedAsleep, reload]);

  // Between a deps change and the effect that follows it, the stored state still belongs to the
  // previous deps; report "loading" rather than another key's data.
  if (!sameDeps(state.deps, deps)) {
    return { data: null, error: null, loading: true, reload };
  }
  return { data: state.data, error: state.error, loading: state.loading, reload };
}
