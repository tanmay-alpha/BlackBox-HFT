// The public latency experiment (`/experiment`): "What happens when a trading strategy reacts 50×
// slower?" The plain question and a one-sentence answer, the two runs as side-by-side cards, a
// three-step guide (result, first difference, follow one order), then the synchronized replay
// (chart and book at one shared time), the order lifecycle in both runs and the window's orders;
// method and caveats sit behind "More" disclosures. All view state (step,
// scenario filter, order, replay time, chart/book tab) lives in the URL query, so leaving for the
// forensics page and coming back restores the same view; the page's scroll position is restored too.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

import { MoreInfo, Spinner, useAsync } from '../../components/ui';
import { useAnnounce } from '../../shell/announce';
import { paths } from '../../shell/paths';
import { useDetail, useSettings } from '../../shell/settings';
import { useDocumentTitle } from '../../shell/Workspace';
import { divergences, loadMoment, momentWindow, StoryUnavailable, type Moment, type MomentWindow } from './story';
import {
  answerSummary,
  fmtSec,
  loadExperiment,
  loadOrderById,
  pairClassText,
  PairIndex,
  plainAnswer,
  plainQuestion,
  scenarioName,
  shows,
  windowOrders,
  type Experiment,
  type Focus,
  type WindowOrder,
} from './data';
import { LifecyclePanel } from './LifecyclePanel';
import { PlainError } from './PlainError';
import { ReplayPanel } from './ReplayPanel';
import { ScenarioCards } from './Results';
import { Method, StepGuide, STEPS } from './StepGuide';
import { WindowOrders } from './WindowOrders';
import './explore.css';

/** Replay window around the shared time (≤ 1 s keeps one window's market and timelines small). */
const BEFORE_NS = 250_000_000;
const AFTER_NS = 600_000_000;
const SCROLL_KEY = 'bb.explore.scroll.v1';

/** URL-backed view state. Invalid or missing values fall back to defaults. */
function useViewState() {
  const [params, setParams] = useSearchParams();
  const stepRaw = Number(params.get('step'));
  const step = Number.isInteger(stepRaw) && stepRaw >= 1 && stepRaw <= STEPS.length ? stepRaw : 1;
  const sc = params.get('scenario');
  const focus: Focus = sc === 'fast' || sc === 'slow' ? sc : 'both';
  const orderRaw = params.get('order');
  const order = orderRaw !== null && /^\d{1,9}$/.test(orderRaw) ? Number(orderRaw) : null;
  const tRaw = params.get('t');
  const t = tRaw !== null && /^\d{1,15}$/.test(tRaw) ? Number(tRaw) : null;
  /** Narrow layouts show the chart or the book (a tab); wide layouts show both side by side. */
  const pane: 'chart' | 'book' = params.get('pane') === 'book' ? 'book' : 'chart';
  const update = useCallback(
    (patch: Record<string, string | number | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) next.delete(k);
            else next.set(k, String(v));
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  return { step, focus, order, t, pane, update };
}

export default function ExplorePage() {
  useDocumentTitle('Latency experiment');
  const exp = useAsync((signal) => loadExperiment(signal), []);
  const scroller = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={scroller} className="ex">
      {exp.data ? (
        <Loaded exp={exp.data} scroller={scroller} />
      ) : (
        <>
          <Header question={plainQuestion(null)} />
          <div className="ex-state">
            {exp.error ? (
              exp.error instanceof StoryUnavailable ? (
                <div role="status">
                  <p>{exp.error.message}</p>
                  <button type="button" onClick={exp.reload}>
                    Check again
                  </button>
                </div>
              ) : (
                <PlainError error={exp.error} onRetry={exp.reload} what="The stored experiment" />
              )
            ) : (
              <Spinner label="Loading the stored experiment" />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Header({ question, answer }: { question: string; answer?: ReactNode }) {
  return (
    <header className="hero ex-head">
      <p className="hero-eyebrow ex-eyebrow">Latency experiment</p>
      <h1 className="hero-title ex-question">{question}</h1>
      {answer ? <p className="hero-lede ex-answer">{answer}</p> : null}
      <p className="note-sim ex-note-sim">Simulated results on synthetic market data — not real trading.</p>
    </header>
  );
}

interface Pending {
  dir: 'next' | 'prev';
  from: number;
}

function Loaded({ exp, scroller }: { exp: Experiment; scroller: RefObject<HTMLDivElement | null> }) {
  const { story } = exp;
  const inst = exp.dataset.instrument;
  const view = useViewState();
  const { update } = view;
  const announce = useAnnounce();
  const { settings } = useSettings();
  const detail = useDetail();
  const location = useLocation();

  const names = useMemo(() => ({ fast: scenarioName(story.fast), slow: scenarioName(story.slow) }), [story]);
  const summary = useMemo(() => answerSummary(story), [story]);
  const { first, firstOutcome } = useMemo(() => divergences(story), [story]);

  // ----- one shared time; the replay window follows it -----
  const t = view.t ?? first?.decision_ts ?? 0;
  const [win, setWin] = useState<MomentWindow>(() => momentWindow(t, BEFORE_NS, AFTER_NS));
  const activeWin = t >= win.t0 && t <= win.t1 ? win : momentWindow(t, BEFORE_NS, AFTER_NS);
  useEffect(() => {
    if (activeWin !== win) setWin(activeWin);
  }, [activeWin, win]);
  const momentRes = useAsync((signal) => loadMoment(story, activeWin, signal), [story, activeWin.t0, activeWin.t1]);
  const lastMoment = useRef<(Moment & { complete: boolean }) | null>(null);
  if (momentRes.data) lastMoment.current = momentRes.data;
  const moment = momentRes.data ?? lastMoment.current;
  const pick = useCallback((ts: number) => update({ t: Math.max(0, Math.round(ts)) }), [update]);

  // ----- selected order (loaded only on selection) -----
  const order = useAsync(
    (signal) => (view.order === null ? Promise.resolve(null) : loadOrderById(story, view.order, signal)),
    [story, view.order],
  );
  const orderData = order.data;
  const tMissing = view.t === null;
  useEffect(() => {
    // An order chosen without a time (typed id): start the replay at its decision.
    if (!tMissing || !orderData || view.order === null) return;
    const d = orderData.fast ?? orderData.slow;
    if (d) update({ t: d.order.decision_ts });
  }, [orderData, tMissing, update, view.order]);
  const orderDecision = orderData ? ((orderData.fast ?? orderData.slow)?.order.decision_ts ?? null) : null;

  // ----- stored comparison classes, read only as far as a view needs them -----
  const pairIndex = useMemo(
    () => (story.comparisonId && story.comparison?.alignment ? new PairIndex(story.comparisonId, story.comparison.alignment.pairs_truncated) : null),
    [story],
  );
  const [classesWanted, setClassesWanted] = useState(false);
  const rows = useMemo(() => (momentRes.data ? windowOrders(momentRes.data) : []), [momentRes.data]);
  const windowHorizon = classesWanted && rows.length > 0 ? rows[rows.length - 1].decisionTs : null;
  const need = windowHorizon ?? -1;
  const pairsRes = useAsync((signal) => (pairIndex && need >= 0 ? pairIndex.coverUpTo(need, signal) : Promise.resolve()), [pairIndex, need]);
  const pairsReady = !pairsRes.loading && !pairsRes.error;
  const classText = useCallback(
    (r: WindowOrder) => {
      const p = pairIndex?.lookup(r.orderId, r.decisionTs) ?? null;
      return p === 'identical' ? 'Identical in both scenarios' : p ? pairClassText(story, p.class) : null;
    },
    // A new function once more pages are read, so the table re-renders with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pairIndex, story, pairsReady],
  );
  // The verdict of the selected order: the divergence pairs are part of the stored comparison;
  // other orders' classes are known once the comparison's pages were read for the order list.
  const knownPair = [first, firstOutcome].find((p) => p !== null && p.order_id === view.order) ?? null;
  const selectedPair =
    knownPair ?? (view.order !== null && orderDecision !== null && pairIndex && pairsReady ? pairIndex.lookup(view.order, orderDecision) : null);

  // ----- focus and scroll after a jump -----
  const replayRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const lifeHeading = useRef<HTMLHeadingElement | null>(null);
  /** A pending scroll to the lifecycle of `order` (the URL may not carry it yet when requested). */
  const [revealReq, setRevealReq] = useState<{ n: number; order: number } | null>(null);
  const revealed = useRef(0);
  // The step-3 guide above the replay grows once the order loads; scrolling before that would
  // leave the lifecycle heading below the screen, so the scroll waits for that order.
  const loadedId = order.data ? ((order.data.fast ?? order.data.slow)?.order.order_id ?? view.order) : null;
  const orderSettled = revealReq !== null && view.order === revealReq.order && (loadedId === revealReq.order || order.error !== null);
  const requestReveal = useCallback((orderId: number) => setRevealReq((r) => ({ n: (r?.n ?? 0) + 1, order: orderId })), []);
  useEffect(() => {
    if (revealReq === null || revealReq.n === revealed.current || !orderSettled) return;
    revealed.current = revealReq.n;
    const s = scroller.current;
    const heading = lifeHeading.current;
    const replay = replayRef.current;
    if (!s || !heading || !replay) return;
    heading.focus({ preventScroll: true });
    // Scroll the page's own scroller only (never the document): keep the top of the replay chart
    // (and its Reset view control) clear of the sticky bar while the lifecycle heading and its
    // first line stay visible; on short screens the heading wins.
    const box = s.getBoundingClientRect();
    const top = (el: Element) => el.getBoundingClientRect().top - box.top + s.scrollTop;
    const bar = barRef.current && getComputedStyle(barRef.current).position === 'sticky' ? barRef.current.offsetHeight : 0;
    const want = Math.max(top(replay) - bar - 8, top(heading) - s.clientHeight + 120);
    s.scrollTo({ top: Math.max(0, Math.min(want, top(heading) - bar - 8)) });
  }, [revealReq, scroller, orderSettled]);

  const selectOrder = useCallback(
    (orderId: number, ts: number | null, how: 'jump' | 'quiet') => {
      update({ order: orderId, t: ts, step: 3 });
      announce(`Order ${orderId} selected${ts !== null ? `; the replay moved to ${fmtSec(ts, 3)}` : ''}. Its lifecycle in both scenarios is shown.`);
      if (how === 'jump') requestReveal(orderId);
    },
    [update, announce, requestReveal],
  );
  const selectRow = useCallback((r: WindowOrder) => selectOrder(r.orderId, r.decisionTs, 'jump'), [selectOrder]);
  const selectFromReplay = useCallback(
    (orderId: number) => {
      const r = rows.find((x) => x.orderId === orderId);
      selectOrder(orderId, r ? r.decisionTs : null, 'quiet');
    },
    [rows, selectOrder],
  );

  // ----- previous / next order across the window edges -----
  const navOrders = useMemo(() => rows.filter((o) => (shows(view.focus, 'fast') && o.fast) || (shows(view.focus, 'slow') && o.slow)), [rows, view.focus]);
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    if (!pending || !momentRes.data || momentRes.data.window.t0 !== activeWin.t0) return;
    const found = pending.dir === 'next' ? navOrders.find((o) => o.decisionTs > pending.from) : [...navOrders].reverse().find((o) => o.decisionTs < pending.from);
    setPending(null);
    if (found) selectOrder(found.orderId, found.decisionTs, 'quiet');
    else announce(`No ${pending.dir === 'next' ? 'later' : 'earlier'} order in this part of the run.`);
  }, [pending, momentRes.data, navOrders, activeWin.t0, selectOrder, announce]);
  const stepOrder = (dir: 'next' | 'prev') => {
    if (!momentRes.data) return;
    const idx = view.order === null ? -1 : navOrders.findIndex((o) => o.orderId === view.order);
    const candidate =
      idx < 0
        ? dir === 'next'
          ? navOrders.find((o) => o.decisionTs >= t)
          : [...navOrders].reverse().find((o) => o.decisionTs <= t)
        : navOrders[dir === 'next' ? idx + 1 : idx - 1];
    if (candidate) {
      selectOrder(candidate.orderId, candidate.decisionTs, 'quiet');
      return;
    }
    const from = idx >= 0 ? navOrders[idx].decisionTs : t;
    if (dir === 'prev' && activeWin.t0 <= 0) {
      announce('This is the first order of the run.');
      return;
    }
    setPending({ dir, from });
    pick(dir === 'next' ? activeWin.t1 + BEFORE_NS : Math.max(0, activeWin.t0 - AFTER_NS - 1));
  };

  // ----- steps -----
  const stepButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const goStep = useCallback(
    (n: number, focusButton = false) => {
      const s = Math.min(STEPS.length, Math.max(1, n));
      update({ step: s });
      announce(`Step ${s} of ${STEPS.length}: ${STEPS[s - 1].title}.`);
      if (focusButton) stepButtons.current[s - 1]?.focus();
    },
    [update, announce],
  );
  useEffect(() => {
    if (!settings.singleKeys) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      const inSteps = stepButtons.current.some((b) => b === el);
      if (e.key === '[') goStep(view.step - 1, inSteps);
      else if (e.key === ']') goStep(view.step + 1, inSteps);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goStep, view.step, settings.singleKeys]);
  const onStepsKey = (e: KeyboardEvent<HTMLOListElement>) => {
    const moves: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    if (e.key in moves) goStep(view.step + moves[e.key], true);
    else if (e.key === 'Home') goStep(1, true);
    else if (e.key === 'End') goStep(STEPS.length, true);
    else return;
    e.preventDefault();
  };

  // ----- scroll position survives a visit to the forensics page and back -----
  // The router's search, not window.location: a scroll event caused by clicking a link can be
  // handled after the URL already moved to the next page.
  const searchRef = useRef(location.search);
  searchRef.current = location.search;
  useEffect(() => {
    const s = scroller.current;
    if (!s) return;
    let frame = 0;
    const save = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ search: searchRef.current, top: s.scrollTop })));
    };
    s.addEventListener('scroll', save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      s.removeEventListener('scroll', save);
    };
  }, [scroller]);
  const restored = useRef(false);
  const contentReady = momentRes.data !== null && (view.order === null || order.data !== null);
  useEffect(() => {
    if (restored.current || !contentReady) return;
    restored.current = true;
    const s = scroller.current;
    let saved: { search: string; top: number } | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? 'null') as { search: string; top: number } | null;
    } catch {
      // A malformed saved position is ignored.
    }
    if (s && saved && saved.search === location.search && saved.top > 0) s.scrollTo({ top: saved.top });
    // A shared link naming an order opens on that order's lifecycle, not the top of the page.
    else if (view.order !== null) requestReveal(view.order);
  }, [contentReady, location.search, scroller, view.order, requestReveal]);

  const runs = [story.fast.runId, story.slow.runId];
  const end = exp.dataset.end;
  const marks = useMemo(() => {
    const m = new Map<number, string>();
    if (firstOutcome) m.set(firstOutcome.order_id, 'first fill difference');
    if (first) m.set(first.order_id, 'first difference');
    return m;
  }, [first, firstOutcome]);

  // Wide layouts put the book beside the chart; narrow ones show one of them under a tab. The
  // lifecycle always follows the replay directly. DOM order = visual order.
  const split = useSplit(scroller);
  // The whole-run time slider sits in the sticky bar when wide, in the chart/book tab row when narrow.
  const seek = <Seek t={t} end={end} stepNs={story.fast.run.config.strategy.interval_ns} onCommit={pick} />;
  const lifeSec = (
        <section className="ex-life-sec ex-panel" aria-labelledby="ex-life-title">
          <h2 id="ex-life-title" ref={lifeHeading} tabIndex={-1}>
            {view.order === null ? 'Order lifecycle' : `Order ${view.order} in both scenarios`}
          </h2>
          {view.order === null ? (
            <div className="ex-empty">
              <p>No order selected yet. Start with the first order that played out differently in the two runs, or pick any order in the replay.</p>
              {first ? (
                <button type="button" className="ex-cta" onClick={() => selectOrder(first.order_id, first.decision_ts, 'jump')}>
                  Follow the first difference (order {first.order_id})
                </button>
              ) : (
                <p>The stored comparison has no divergence.</p>
              )}
            </div>
          ) : order.error ? (
            <PlainError error={order.error} onRetry={order.reload} what={`Order ${view.order}`} />
          ) : !order.data ? (
            <Spinner label={`Loading order ${view.order} in both scenarios`} />
          ) : (
            <LifecyclePanel story={story} orderId={view.order} details={order.data} pair={selectedPair} inst={inst} names={names} focus={view.focus} onPick={pick} />
          )}
        </section>
  );

  return (
    <>
      <Header question={plainQuestion(story)} answer={plainAnswer(summary, names)} />

      <div className="ex-section ex-results-sec">
        <ScenarioCards story={story} names={names} />
        <p className="ex-same muted">
          Same strategy, same market ({exp.dataset.title}); only the delay (latency) between the strategy and the exchange differs.
        </p>
        <MoreInfo summary={summary.fast.net < 0 && summary.slow.net < 0 ? 'Why do both lose money?' : 'Where does the difference come from?'}>
          <p>
            {summary.gap ?? ''} A smaller loss is still a loss. This is one strategy on one synthetic dataset, replayed without market impact (the
            simulated orders never move the market); it does not show that slower (or faster) execution is better in general.
          </p>
        </MoreInfo>
      </div>

      <section className="ex-section ex-guide" aria-labelledby="ex-guide-title">
        <h2 id="ex-guide-title" className="ex-sec-title">
          Explore it in three steps
        </h2>
        <nav aria-label="Guided steps">
          <ol className="ex-steps" onKeyDown={onStepsKey}>
            {STEPS.map((s, i) => (
              <li key={s.n}>
                <button
                  ref={(el) => {
                    stepButtons.current[i] = el;
                  }}
                  type="button"
                  className="ex-step"
                  aria-current={view.step === s.n ? 'step' : undefined}
                  tabIndex={view.step === s.n ? 0 : -1}
                  onClick={() => goStep(s.n)}
                >
                  <span className="ex-step-n" aria-hidden="true">
                    {s.n}
                  </span>
                  <span>
                    <span className="ex-step-title">{s.title}</span>
                    <span className="ex-step-hint">{s.hint}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {settings.singleKeys ? (
            <p className="ex-kbd-hint">
              Arrow keys move between steps; <kbd>[</kbd> and <kbd>]</kbd> work anywhere on the page.
            </p>
          ) : null}
        </nav>
        <div className="card ex-guide-body">
          <h3 className="ex-guide-title">
            <span className="ex-muted">Step {view.step} of {STEPS.length}</span> {STEPS[view.step - 1].title}
          </h3>
          <StepGuide
            exp={exp}
            step={view.step}
            summary={summary}
            names={names}
            focus={view.focus}
            t={t}
            orderId={view.order}
            order={order}
            onSelectOrder={(id, ts) => selectOrder(id, ts, 'jump')}
            onPick={pick}
          />
          <div className="ex-guide-nav">
            {view.step > 1 ? (
              <button type="button" onClick={() => goStep(view.step - 1)}>
                &larr; {STEPS[view.step - 2].title}
              </button>
            ) : null}
            {view.step < STEPS.length ? (
              <button type="button" className="ex-guide-next" onClick={() => goStep(view.step + 1)}>
                Next: {STEPS[view.step].title} &rarr;
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <div className="ex-section ex-replay-intro">
        <h2 className="ex-sec-title">Watch the market replay</h2>
        <p className="muted">
          The price chart and the order book move together. Click any point in the chart to jump there, or a marker to follow that order.
        </p>
      </div>

      <nav ref={barRef} className="ex-bar" aria-label="Replay controls">
        <div className="ex-segs" role="group" aria-label="Scenarios shown">
          {(['both', 'fast', 'slow'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className="ex-seg"
              aria-pressed={view.focus === k}
              onClick={() => {
                update({ scenario: k === 'both' ? null : k });
                announce(k === 'both' ? 'Showing both scenarios.' : `Showing only the ${names[k]} scenario.`);
              }}
            >
              {k === 'both' ? (
                'Both'
              ) : (
                <>
                  <span className={`ex-swatch ex-swatch-${k}`} aria-hidden="true" /> {names[k]}
                </>
              )}
            </button>
          ))}
        </div>
        <div className="ex-group" role="group" aria-label="Jump to an order">
          <button
            type="button"
            className="ex-first"
            disabled={!first}
            onClick={() => first && selectOrder(first.order_id, first.decision_ts, 'jump')}
            title="The earliest order whose timing or outcome differs between the two runs"
          >
            First difference{first ? ` · ${fmtSec(first.decision_ts, 3)}` : ''}
          </button>
          {detail === 'detailed' ? (
            <button
              type="button"
              disabled={!firstOutcome}
              onClick={() => firstOutcome && selectOrder(firstOutcome.order_id, firstOutcome.decision_ts, 'jump')}
              title="The earliest order whose decision or fills differ"
            >
              First different fill{firstOutcome ? ` · ${fmtSec(firstOutcome.decision_ts, 3)}` : ''}
            </button>
          ) : null}
          <button type="button" onClick={() => stepOrder('prev')} disabled={!momentRes.data} aria-label="Previous order">
            ← Previous
          </button>
          <button type="button" onClick={() => stepOrder('next')} disabled={!momentRes.data} aria-label="Next order">
            Next →
          </button>
        </div>
        {split ? seek : null}
      </nav>

      <div className="ex-stage" data-split={split ? '' : undefined}>
        <ReplayPanel
          inst={inst}
          names={names}
          moment={moment}
          loading={momentRes.loading}
          error={momentRes.error}
          onRetry={momentRes.reload}
          t={t}
          focus={view.focus}
          selected={view.order}
          onSelectOrder={selectFromReplay}
          onPick={pick}
          chartRef={replayRef}
          split={split}
          pane={view.pane}
          onPane={(p) => update({ pane: p === 'chart' ? null : p })}
          seek={split ? null : seek}
        />
        {lifeSec}

        <section className="ex-orders-sec ex-panel" aria-labelledby="ex-orders-title">
          <div className="ex-panel-head">
            <h2 id="ex-orders-title">Orders in this part of the replay</h2>
            {pairIndex && !classesWanted ? (
              <button type="button" className="btn-link" onClick={() => setClassesWanted(true)}>
                Show how each order compares
              </button>
            ) : null}
            {classesWanted && pairsRes.loading ? <Spinner label="Reading the stored comparison" /> : null}
          </div>
          {pairsRes.error ? <PlainError error={pairsRes.error} onRetry={pairsRes.reload} what="Comparison classes" /> : null}
          {momentRes.data ? (
            <WindowOrders
              rows={rows}
              focus={view.focus}
              names={names}
              inst={inst}
              classText={classesWanted ? classText : null}
              marks={marks}
              selected={view.order}
              onSelectOrder={selectRow}
            />
          ) : (
            <p className="ex-muted">Waiting for the replay window.</p>
          )}
        </section>
      </div>

      <div className="ex-section ex-method">
        <MoreInfo summary="Method, assumptions and limits">
          <Method exp={exp} names={names} />
        </MoreInfo>
        <p className="ex-deeper">
          Go deeper: <Link to={paths.comparePair(story.fast.runId, story.slow.runId)}>the stored comparison</Link> ·{' '}
          <Link to={paths.compareSet({ runs, demo: story.demo.id })}>detailed research view</Link> ·{' '}
          <Link to={paths.research()}>research findings</Link> · <Link to={paths.overview()}>all experiments</Link>
        </p>
      </div>
    </>
  );
}

/** Page width (CSS px) from which the book sits beside the chart instead of under a tab. */
const SPLIT_PX = 860;
/** Whether the page itself (not the window: the rail and inspector take room) is wide enough. */
function useSplit(scroller: RefObject<HTMLDivElement | null>): boolean {
  const [split, setSplit] = useState(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setSplit(el.clientWidth >= SPLIT_PX);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scroller]);
  return split;
}

/** Whole-run time slider; commits after the thumb rests so dragging does not load every window. */
function Seek({ t, end, stepNs, onCommit }: { t: number; end: number; stepNs: number; onCommit: (t: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  useEffect(() => {
    if (draft === null) return;
    const id = window.setTimeout(() => {
      onCommit(draft);
      setDraft(null);
    }, 350);
    return () => window.clearTimeout(id);
  }, [draft, onCommit]);
  const shown = draft ?? t;
  return (
    <div className="ex-group ex-seek">
      <label htmlFor="ex-seek">Replay time</label>
      <input
        id="ex-seek"
        type="range"
        min={0}
        max={end}
        step={stepNs}
        value={Math.min(end, Math.max(0, shown))}
        aria-valuetext={`${(shown / 1e9).toFixed(3)} seconds of ${(end / 1e9).toFixed(3)}`}
        onChange={(e) => setDraft(Number(e.target.value))}
      />
      <output htmlFor="ex-seek" className="ex-num" title={`${Math.round(shown)} ns`}>
        {(shown / 1e9).toFixed(3)} / {(end / 1e9).toFixed(3)} s
      </output>
    </div>
  );
}
