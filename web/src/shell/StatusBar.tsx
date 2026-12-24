// Status bar. Simple mode: one slim line, the connection in plain words ("Live demo", "Waking up
// the server…", "Offline") and "Simulated results — not real trading", with a Details popover
// holding the verbatim research banner, round trip, worker health and queue depth (from
// `GET /api/v1/status`), access mode, build and a UTC clock. Detailed mode shows all of it inline;
// below 960 px as one 40 px line with a disclosure (shell.css). Changes of API state are announced
// once, through the shell's polite live region.

import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import type { Status } from '../api/model';
import { Badge } from '../components/ui';
import { useAccess } from './access';
import { useHealth, type ApiPhase } from './health';
import { paths } from './paths';
import { useDetail } from './settings';

/** Shown on every view. The wording is fixed by the product's honesty rules. */
export const RESEARCH_BANNER =
  'Simulated on replayed market data \u2014 research only. Simulated orders do not affect the replayed prices.';

/** Wording for a build whose server reports no git commit (`git_sha: null`), on every page. */
export const COMMIT_NOT_REPORTED = 'commit not reported';

/** The build's git commit as every page shows it: the first 12 hex digits (full SHA as the title). */
export function commitText(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 12) : COMMIT_NOT_REPORTED;
}

const PHASE_TEXT: Record<ApiPhase, string> = {
  connecting: 'connecting',
  ok: 'ok',
  waking: 'waking',
  unreachable: 'unreachable',
};

const pad2 = (n: number) => String(n).padStart(2, '0');

export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export interface WorkerHealth {
  /** `worker busy 1/1`. */
  text: string;
  /** Plain-language state: `Idle — waiting for jobs (in-process worker)`, `Busy …`, `Not responding …`. */
  label: string;
  tone: 'ok' | 'info' | 'warn' | 'error' | 'neutral';
  /** Heartbeat age as reported at the last check, seconds; aged to now only once the worker is not responding. */
  heartbeatAgeS: number | null;
  /** Heartbeat older than 3x the declared interval (§10.4). */
  stale: boolean;
  queueDepth: number;
  running: number;
}

export const WORKER_MODE: Record<string, string> = { in_process: 'in-process worker', standalone: 'standalone worker' };

/** The worker facts of a status response, aged to `nowMs`. Nothing is inferred beyond them. */
export function workerHealth(status: Status, checkedAt: number | null, nowMs: number): WorkerHealth {
  const w = status.worker;
  const since = checkedAt === null ? 0 : Math.max(0, nowMs - checkedAt);
  const reported = w.last_heartbeat_age_ms;
  // Judged on the age the API reported: an idle worker keeps beating between our 30 s polls, so
  // extrapolating would flag (and age) a healthy worker. Only a missing heartbeat keeps aging.
  const stale = w.state !== 'stopped' && reported !== null && reported > 3 * w.heartbeat_interval_ms;
  const ageMs = reported === null ? null : stale ? reported + since : reported;
  const heartbeatAgeS = ageMs === null ? null : Math.floor(ageMs / 1000);
  const mode = WORKER_MODE[w.mode] ?? `${w.mode} worker`;
  let label: string;
  let tone: WorkerHealth['tone'];
  if (stale) {
    label = `Not responding (no heartbeat for ${heartbeatAgeS} s)`;
    tone = 'warn';
  } else if (w.state === 'idle') {
    label = `Idle \u2014 waiting for jobs (${mode})`;
    tone = 'ok';
  } else if (w.state === 'busy') {
    label = `Busy \u2014 ${w.busy} of ${w.slots} job slots in use (${mode})`;
    tone = 'info';
  } else if (w.state === 'starting') {
    label = `Starting (${mode})`;
    tone = 'neutral';
  } else if (w.state === 'draining') {
    label = `Draining \u2014 finishing current jobs, taking no new ones (${mode})`;
    tone = 'warn';
  } else {
    label = `Stopped (${mode})`;
    tone = 'error';
  }
  return {
    text: `worker ${w.state} ${w.busy}/${w.slots}`,
    label,
    tone,
    heartbeatAgeS,
    stale,
    queueDepth: status.queue.depth,
    running: status.queue.running,
  };
}

/** `Idle — waiting for jobs (…)` → `idle`: the state word(s) for the one-line status bar. */
export function workerStateWord(label: string): string {
  return label.split(/ [\u2014(]/)[0].toLowerCase();
}

/** The plain one-line state of the connection, for the simple status bar. */
function plainPhase(phase: ApiPhase, research: boolean): string {
  const server = research ? 'Server' : 'Demo server';
  if (phase === 'ok') return `${server} online`;
  if (phase === 'waking') return `Waking up the ${server.toLowerCase()}\u2026`;
  if (phase === 'unreachable') return `${server} offline`;
  return 'Connecting\u2026';
}

export function StatusBar({ announce }: { announce: (message: string) => void }) {
  const h = useHealth();
  const access = useAccess();
  const detail = useDetail();
  const now = useNow();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const lastPhase = useRef<ApiPhase | null>(null);
  const lastMismatch = useRef(false);
  const footer = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const simple = detail === 'simple';

  useEffect(() => {
    if (lastPhase.current !== null && lastPhase.current !== h.phase) {
      announce(`API ${PHASE_TEXT[h.phase]}${h.phase === 'unreachable' && h.lastError ? `: ${h.lastError}` : ''}`);
    }
    lastPhase.current = h.phase;
  }, [h.phase, h.lastError, announce]);

  useEffect(() => {
    if (h.contractMismatch && !lastMismatch.current) announce('API contract mismatch');
    lastMismatch.current = h.contractMismatch;
  }, [h.contractMismatch, announce]);

  // The simple bar's details popover closes on Escape (focus back to its button) and on a click
  // outside the status bar.
  useEffect(() => {
    if (!open || !simple) return;
    const onDown = (e: PointerEvent) => {
      if (!footer.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, simple]);

  const elapsed = Math.max(0, Math.floor((now.getTime() - h.since) / 1000));
  const tone = h.phase === 'ok' ? 'ok' : h.phase === 'unreachable' ? 'error' : h.phase === 'waking' ? 'warn' : 'neutral';
  const apiTitle =
    h.phase === 'unreachable'
      ? `The server did not answer (${h.lastError ?? 'no response'}). Activate to try again now.`
      : h.phase === 'waking'
        ? 'The demo server sleeps when idle (free hosting) and can take up to a minute to wake. Activate to retry now.'
        : 'GET /api/v1/status, checked every 30 s while this tab is visible. Activate to check now.';
  const s = h.status;
  const build = s
    ? `v${s.blackbox_version} \u00b7 ${s.git_sha ? `commit ${commitText(s.git_sha)}` : COMMIT_NOT_REPORTED} \u00b7 contract v${s.contract_version} \u00b7 ${s.engine.name} ${s.engine.version}`
    : null;
  const worker = s ? workerHealth(s, h.checkedAt, now.getTime()) : null;
  const utc = `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())} UTC`;
  const w = access.whoami;
  const research = access.mode === 'research';
  // Simple mode uses the header chip's words; detailed keeps the compact technical form.
  const mode = simple
    ? research && w
      ? `Signed in \u00b7 ${w.workspace.name}`
      : access.mode === 'demo'
        ? 'Demo mode (read-only)'
        : access.loading
          ? 'Checking access\u2026'
          : 'Access unknown'
    : research && w
      ? `RESEARCH \u00b7 ${w.key?.display_prefix ?? ''} \u00b7 ${w.workspace.slug}`
      : access.mode === 'demo'
        ? 'DEMO read-only'
        : access.loading
          ? 'ACCESS checking'
          : 'ACCESS unknown';

  const workerSeg = worker ? (
    <span
      className={`sb-seg sb-worker sb-${worker.tone === 'info' ? 'neutral' : worker.tone}`}
      tabIndex={0}
      data-testid="sb-worker"
      title={`Worker: ${worker.label}; queued ${worker.queueDepth}; running ${worker.running}. Reported by GET /api/v1/status: ${worker.text}, heartbeat ${worker.heartbeatAgeS === null ? 'not reported yet' : `${worker.heartbeatAgeS} s ago`} (expected every ${Math.round((s?.worker.heartbeat_interval_ms ?? 0) / 1000)} s; flagged as not responding after 3 missed).`}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span className="sb-worker-text" aria-hidden="true">
        Worker {workerStateWord(worker.label)}
        <span className="sb-worker-queue">
          {' \u00b7 '}queued <span className="num">{worker.queueDepth}</span>
          {' \u00b7 '}running <span className="num">{worker.running}</span>
        </span>
      </span>
      <span className="visually-hidden">
        Worker: {worker.label} {'\u00b7'} queued {worker.queueDepth} {'\u00b7'} running {worker.running}
      </span>
    </span>
  ) : (
    // Worker and build always hold their place (fixed width on desktop), so nothing to their
    // right moves when /status first answers (layout shift).
    <span className="sb-seg sb-worker sb-neutral" aria-hidden="true">
      <span className="sb-dot" />
      <span className="sb-worker-text">Worker {'\u2014'}</span>
    </span>
  );
  const buildSeg = build ? (
    <button
      type="button"
      className="sb-seg sb-build sb-detail"
      title={`Build: ${build}${s?.git_sha ? ` (full commit ${s.git_sha})` : ''}. Activate to copy.`}
      onClick={() => void navigator.clipboard?.writeText(build).then(() => setCopied(true))}
    >
      <span className="sb-build-text mono">{copied ? 'copied' : build}</span>
    </button>
  ) : (
    <span className="sb-seg sb-build sb-detail" aria-hidden="true">
      <span className="sb-build-text mono">{'\u2014'}</span>
    </span>
  );
  const modeSeg = (
    <button
      type="button"
      className="sb-seg sb-mode sb-detail"
      data-testid="sb-mode"
      data-access={access.mode}
      title={access.mode === 'research' ? 'Research access. Activate to change the key.' : 'Public demo workspace, read-only. Activate to enter an API key.'}
      onClick={access.openKeyDialog}
    >
      {mode}
    </button>
  );
  const mismatchSeg = h.contractMismatch ? (
    <span className="sb-seg sb-warn" tabIndex={0} title="This console was built for another API contract version. Fields may be missing or misread.">
      WARN contract mismatch
    </span>
  ) : null;
  const clockSeg = (
    <span className="sb-seg sb-clock sb-detail mono" tabIndex={0} title={`Local time ${now.toString()}`}>
      {utc}
    </span>
  );

  if (simple) {
    return (
      <footer ref={footer} className="statusbar sb-simple" aria-label="Status">
        <button type="button" className={`sb-seg sb-api sb-${tone}`} title={apiTitle} onClick={h.retry}>
          <span className="sb-dot" aria-hidden="true" />
          {plainPhase(h.phase, research)}
          {h.phase === 'waking' ? <span className="num sb-elapsed">{` ${elapsed} s`}</span> : null}
        </button>
        <span className="sb-note" role="note" title={RESEARCH_BANNER}>
          Simulated results {'\u2014'} not real trading
        </span>
        <button
          ref={toggle}
          type="button"
          className="sb-toggle sb-more"
          aria-expanded={open}
          aria-controls="sb-details"
          aria-label="Status details"
          title="Server, worker, build and access details"
          onClick={() => setOpen((o) => !o)}
        >
          <span className="sb-more-text">Details</span>
          {open ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden /> : <ChevronUp size={16} strokeWidth={1.5} aria-hidden />}
        </button>
        <div id="sb-details" className="sb-popover" role="region" aria-label="Status details" hidden={!open}>
          <p className="sb-popover-banner">{RESEARCH_BANNER}</p>
          <dl className="kv sb-popover-list">
            <dt>Server</dt>
            <dd>
              {plainPhase(h.phase, research)}
              {h.phase === 'ok' && h.rttMs !== null ? ` \u00b7 ${h.rttMs} ms round trip` : null}
              {h.phase === 'unreachable' && h.lastError ? ` (${h.lastError})` : null}
              {s?.status === 'draining' ? ' \u00b7 draining' : null}
            </dd>
            <dt>Simulation worker</dt>
            <dd>{workerSeg}</dd>
            <dt>Access</dt>
            <dd>{modeSeg}</dd>
            <dt>Build</dt>
            <dd>{buildSeg}</dd>
            <dt>Time</dt>
            <dd>{clockSeg}</dd>
          </dl>
          {mismatchSeg}
          <div className="row">
            <button type="button" className="btn-sm" onClick={h.retry}>
              Check again
            </button>
            <Link to={paths.system()} className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>
              Open system status
            </Link>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className={open ? 'statusbar sb-open' : 'statusbar'} aria-label="Status">
      <button type="button" className={`sb-seg sb-api sb-${tone}`} title={apiTitle} onClick={h.retry}>
        <span className="sb-dot" aria-hidden="true" />
        API {h.phase === 'unreachable' ? 'ERROR ' : ''}
        {PHASE_TEXT[h.phase]}
        {h.phase === 'ok' && h.rttMs !== null ? <span className="num">{` ${h.rttMs} ms`}</span> : null}
        {h.phase === 'waking' ? <span className="num">{` ${elapsed} s`}</span> : null}
        {s?.status === 'draining' ? ' \u00b7 draining' : null}
      </button>
      {mismatchSeg}
      {workerSeg}
      {buildSeg}
      {modeSeg}
      <span className="sb-seg sb-banner" tabIndex={0} title={RESEARCH_BANNER} role="note">
        <Badge kind="modeled">simulated</Badge>
        <span className="sb-banner-short" aria-hidden="true">
          Research only
        </span>
        <span className="sb-banner-text">{RESEARCH_BANNER}</span>
      </span>
      {clockSeg}
      <button
        type="button"
        className="sb-toggle"
        aria-expanded={open}
        aria-label="Status details"
        title={open ? 'Hide status details' : 'Show status details: worker, full research notice, build, access and clock'}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? <ChevronDown size={16} strokeWidth={1.5} aria-hidden /> : <ChevronUp size={16} strokeWidth={1.5} aria-hidden />}
      </button>
    </footer>
  );
}
