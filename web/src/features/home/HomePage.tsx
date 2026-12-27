// The landing page (`/`): what BlackBox is, its headline result and where to go next. Links from
// before the move (`/?…`, the latency experiment's view state) still open the experiment.

import {
  ArrowRight,
  BookOpen,
  ChartCandlestick,
  FlaskConical,
  GitCompareArrows,
  History,
  Play,
  Search,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { Link, Navigate, useLocation } from 'react-router-dom';

import { fmtInt, fmtNum, fmtSigned } from '../../components/fmt';
import { describeError } from '../../api/client';
import { HashText, Spinner, useAsync } from '../../components/ui';
import { plainError } from '../explore/PlainError';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { Workspace } from '../../shell/Workspace';
import { loadHeadline, type Headline, type HeadlineSide } from './headline';
import './home.css';

const SIM_NOTE = 'Simulated results on synthetic market data \u2014 not real trading.';

export default function HomePage() {
  const { search, hash } = useLocation();
  if (search) return <Navigate replace to={`${paths.explore()}${search}${hash}`} />;
  return (
    <Workspace scroll ownHeading>
      <div className="home">
        <Hero />
        <div className="page home-body">
          <ResultSection />
          <HowItWorks />
          <WhatYouCanDo />
          <Faq />
          <footer className="home-footer">
            <span>Want the detail?</span>
            <Link to={paths.research()}>Research findings</Link>
            <span aria-hidden="true">·</span>
            <Link to={paths.system()}>System status</Link>
          </footer>
        </div>
      </div>
    </Workspace>
  );
}

function Hero() {
  return (
    <section className="home-hero" aria-labelledby="home-title">
      <div className="page home-hero-inner">
        <div className="hero home-hero-copy">
          <p className="hero-eyebrow">Trading strategy flight recorder</p>
          <h1 id="home-title" className="hero-title">
            See how speed changes a trading strategy&rsquo;s results
          </h1>
          <p className="hero-lede">
            BlackBox replays a market&rsquo;s order book event by event and simulates a trading strategy&rsquo;s orders inside it.
            Then it shows exactly what changed when the strategy is faster or slower, and why.
          </p>
          <div className="home-actions">
            <Link className="cta" to={paths.explore()}>
              Explore the latency experiment
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link className="cta-secondary" to={paths.book()}>
              Replay the market
            </Link>
          </div>
          <p className="note-sim">{SIM_NOTE}</p>
        </div>
        <BookArt />
      </div>
    </section>
  );
}

/** Decorative order book: asks above, bids below, the spread between. */
function BookArt() {
  const asks = [38, 62, 47, 80, 55];
  const bids = [70, 52, 88, 44, 60];
  return (
    <div className="home-art" aria-hidden="true">
      <div className="home-art-head">
        <span>Order book</span>
        <span className="home-art-live">replaying</span>
      </div>
      {asks.map((w, i) => (
        <div key={`a${i}`} className="home-art-row home-art-ask">
          <span className="home-art-bar" style={{ width: `${w}%` }} />
        </div>
      ))}
      <div className="home-art-spread">
        <span>spread</span>
      </div>
      {bids.map((w, i) => (
        <div key={`b${i}`} className="home-art-row home-art-bid">
          <span className="home-art-bar" style={{ width: `${w}%` }} />
        </div>
      ))}
      <div className="home-art-orders">
        <span className="home-art-chip home-art-chip-fast">1 ms</span>
        <span className="home-art-chip home-art-chip-slow">50 ms</span>
      </div>
    </div>
  );
}

// ----- headline result -----------------------------------------------------------------------

function ResultSection() {
  const res = useAsync((signal) => loadHeadline(signal), []);
  return (
    <section className="home-section" aria-labelledby="home-result-title">
      <div className="home-section-head">
        <p className="home-kicker">The headline result</p>
        <h2 id="home-result-title">Same strategy, same market — only the delay differs</h2>
      </div>
      <div className="card home-result" aria-busy={res.loading || undefined}>
        {res.data ? (
          <Result h={res.data} />
        ) : res.error ? (
          <ResultError error={res.error} onRetry={res.reload} />
        ) : (
          <div className="home-result-state">
            <Spinner label="Loading the stored result" />
          </div>
        )}
      </div>
    </section>
  );
}

function Result({ h }: { h: Headline }) {
  const detail = useDetail();
  return (
    <>
      <p className="home-takeaway">{h.takeaway}</p>
      <div className="home-vs">
        <ScenarioCard s={h.fast} tone="fast" caption="Fast" />
        <div className="home-vs-mark" aria-hidden="true">
          vs
        </div>
        <ScenarioCard s={h.slow} tone="slow" caption="Slow" />
      </div>
      <div className="home-result-foot">
        <Link className="home-more-link" to={paths.explore()}>
          See the full experiment, order by order
          <ArrowRight size={16} aria-hidden="true" />
        </Link>
        <p className="muted home-result-note">
          Net P&amp;L (profit and loss) is after fees, in the market&rsquo;s quote currency.
        </p>
      </div>
      {detail === 'detailed' ? (
        <p className="detail-only home-ids muted">
        Runs: <Link to={paths.run(h.fast.runId)}><HashText hash={h.fast.runId} /></Link> ({h.fast.name}) and{' '}
        <Link to={paths.run(h.slow.runId)}><HashText hash={h.slow.runId} /></Link> ({h.slow.name}), from the stored{' '}
        <code>cost_of_latency</code> demo.
        </p>
      ) : null}
    </>
  );
}

function ScenarioCard({ s, tone, caption }: { s: HeadlineSide; tone: 'fast' | 'slow'; caption: string }) {
  const feeLabel = s.fees < 0 ? 'Fee rebate earned' : 'Fees paid';
  return (
    <section className={`home-scn home-scn-${tone}`} aria-label={`${s.name} delay`}>
      <header className="home-scn-head">
        <Timer size={18} aria-hidden="true" />
        <span className="home-scn-name">{s.name} delay</span>
        <span className="home-scn-caption">{caption}</span>
      </header>
      <dl className="home-scn-figures">
        <div className="home-fig home-fig-main">
          <dt>Orders filled</dt>
          <dd data-testid={`home-filled-${tone}`}>{fmtInt(s.filled)}</dd>
        </div>
        <div className="home-fig">
          <dt>Net P&amp;L</dt>
          <dd data-testid={`home-net-${tone}`} className={s.net < 0 ? 'home-neg' : s.net > 0 ? 'home-pos' : undefined}>
            {fmtSigned(s.net, 2)}
          </dd>
        </div>
        <div className="home-fig">
          <dt>{feeLabel}</dt>
          <dd data-testid={`home-fees-${tone}`}>{fmtNum(Math.abs(s.fees), 2)}</dd>
        </div>
      </dl>
    </section>
  );
}

function ResultError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const p = plainError(error);
  // The server's words, verbatim, without a second alert role: the plain sentence above is the one alert.
  const tech = describeError(error);
  return (
    <div className="home-result-state home-error" role="alert">
      <p>
        <strong>{p.title}</strong> {p.body}
      </p>
      {p.retry ? (
        <button type="button" className="cta-secondary" onClick={onRetry}>
          Retry
        </button>
      ) : null}
      <details className="home-error-details">
        <summary>Technical details</summary>
        <ul className="home-error-facts mono">
          {[tech.head, tech.message, ...tech.facts].map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

// ----- how it works ----------------------------------------------------------------------------

const STEPS: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: History,
    title: 'Replay the market',
    text: 'Generated market data plays back one event at a time: every change in the amount waiting at each price, and every trade.',
  },
  {
    icon: Timer,
    title: 'Simulate a strategy',
    text: 'A trading strategy places its orders inside that replay, with realistic delays, a place in the queue at each price, and fees.',
  },
  {
    icon: GitCompareArrows,
    title: 'Compare what changed',
    text: 'Run it again with one thing changed — say, a slower connection — and see which orders traded differently, and what it cost.',
  },
];

function HowItWorks() {
  return (
    <section className="home-section" aria-labelledby="home-how-title">
      <div className="home-section-head">
        <p className="home-kicker">How it works</p>
        <h2 id="home-how-title">Three steps, every one recorded</h2>
      </div>
      <ol className="home-steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="card home-step">
            <div className="home-step-top">
              <span className="home-step-icon">
                <s.icon size={20} aria-hidden="true" />
              </span>
              <span className="home-step-num">Step {i + 1}</span>
            </div>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ----- what you can do -------------------------------------------------------------------------

const PLACES: { icon: LucideIcon; title: string; text: string; to: string; note?: string }[] = [
  {
    icon: FlaskConical,
    title: 'Latency experiment',
    text: 'Walk through the 1 ms vs 50 ms result and see the exact moment the two runs part ways.',
    to: paths.explore(),
  },
  {
    icon: ChartCandlestick,
    title: 'Replay the market',
    text: 'Watch the order book move: prices, queued orders and trades, at any speed.',
    to: paths.book(),
  },
  {
    icon: Play,
    title: 'Run a simulation',
    text: 'Pick a strategy, a delay and fees, then run it on the stored market data.',
    to: paths.strategy(),
    note: 'Browsing is free; running needs an API key.',
  },
  {
    icon: Search,
    title: 'Browse results',
    text: 'Open any stored run and follow each order from decision to fill (an order that traded).',
    to: paths.runs(),
  },
];

function WhatYouCanDo() {
  return (
    <section className="home-section" aria-labelledby="home-do-title">
      <div className="home-section-head">
        <p className="home-kicker">What you can do here</p>
        <h2 id="home-do-title">Start anywhere — nothing to install</h2>
      </div>
      <ul className="card-grid home-places">
        {PLACES.map((p) => (
          <li key={p.title}>
            <Link className="card card-link home-place" to={p.to}>
              <span className="home-step-icon">
                <p.icon size={20} aria-hidden="true" />
              </span>
              <span className="home-place-title">
                {p.title}
                <ArrowRight size={16} aria-hidden="true" className="home-place-arrow" />
              </span>
              <span className="home-place-text">{p.text}</span>
              {p.note ? <span className="home-place-note">{p.note}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ----- FAQ -------------------------------------------------------------------------------------

function Faq() {
  return (
    <section className="home-section home-faq" aria-labelledby="home-faq-title">
      <div className="home-section-head">
        <p className="home-kicker">Questions</p>
        <h2 id="home-faq-title">Good to know</h2>
      </div>
      <div className="home-faq-list">
        <details>
          <summary>Is this real trading?</summary>
          <p>
            No. Every result is a simulation on synthetic (generated) market data. No money is involved, nothing is sent to an
            exchange, and the simulated orders do not move the replayed market.
          </p>
        </details>
        <details>
          <summary>What is latency?</summary>
          <p>
            Latency is delay: the time between a strategy deciding to act and the exchange seeing its order, plus the time for the
            answer to come back. A few milliseconds can decide whether an order gets to trade.
          </p>
        </details>
        <details>
          <summary>What is an order book?</summary>
          <p>
            The list of all orders waiting to trade at each price: buyers (bids) on one side, sellers (asks) on the other. Orders
            at the same price wait in a queue, first come, first served.
          </p>
        </details>
        <details>
          <summary>Who is this for?</summary>
          <p>
            Anyone curious about how fast trading works, and researchers who want to test how delays, queue position and fees change
            a strategy&rsquo;s results — with every number traceable to the event that caused it.{' '}
            <Link to={paths.research()}>
              <BookOpen size={14} aria-hidden="true" /> Read the research findings
            </Link>
            .
          </p>
        </details>
      </div>
    </section>
  );
}
