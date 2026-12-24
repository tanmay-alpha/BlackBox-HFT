// The headline result on the landing page: the stored 1 ms vs 50 ms latency demo, read from the
// public demo's two runs. Only `/demos` and the two runs are requested (the landing page is the
// most visited page and the free API is fragile); the full experiment, with the stored
// comparison, lives at `/experiment`. Every number comes from the stored run metrics; the only
// arithmetic is the relative change in orders filled and the P&L split (`pnlBreakdown`).

import { api } from '../../api/client';
import { baseEntryNs, baseResponseNs } from '../../api/types';
import { fmtDurationExact, fmtNum } from '../../components/fmt';
import { LATENCY_DEMO_ID, pnlBreakdown, PNL_IDENTITY_TOLERANCE, StoryUnavailable, type Scenario } from '../explore/story';

export interface HeadlineSide {
  runId: string;
  /** Short delay name, e.g. "1 ms". */
  name: string;
  /** Orders that traded in full. */
  filled: number;
  /** Net P&L after fees, quote currency. */
  net: number;
  /** Fee balance, quote currency; negative is a net rebate. */
  fees: number;
}

export interface Headline {
  fast: HeadlineSide;
  slow: HeadlineSide;
  /** Relative change in orders filled, slow vs fast (`-0.4` = 40% fewer); null when fast filled none. */
  filledChange: number | null;
  /** One plain sentence: what the slower strategy did differently, from the numbers above. */
  takeaway: string;
}

export async function loadHeadline(signal: AbortSignal): Promise<Headline> {
  const demos = await api.demos(undefined, { signal });
  const demo = demos.find((d) => d.id === LATENCY_DEMO_ID);
  if (!demo) throw new StoryUnavailable('The latency experiment is not published by this API.');
  const ids = demo.runs.map((r) => r.run_id);
  if (demo.runs.length !== 2 || ids.some((id) => !id)) throw new StoryUnavailable('The latency experiment has no stored runs yet.');
  const runs = await Promise.all(ids.map((id) => api.run(id as string, { signal })));
  const scenarios: Scenario[] = demo.runs.map((r, i) => ({
    runId: ids[i] as string,
    label: r.label,
    entryNs: baseEntryNs(r.config.execution.order_latency),
    responseNs: baseResponseNs(r.config.execution.order_latency),
    run: runs[i],
  }));
  scenarios.sort((x, y) => x.entryNs + x.responseNs - (y.entryNs + y.responseNs));
  return headline(scenarios[0], scenarios[1]);
}

function side(s: Scenario): HeadlineSide {
  const m = s.run.metrics;
  const name = s.entryNs === s.responseNs ? fmtDurationExact(s.entryNs) : `${fmtDurationExact(s.entryNs)} / ${fmtDurationExact(s.responseNs)}`;
  return { runId: s.runId, name, filled: m.orders_filled, net: m.net_pnl, fees: m.fees };
}

/** Whole percent, never rounded to 0 or 100 when the value is strictly between them. */
function pct(x: number): string {
  const p = Math.round(Math.abs(x) * 100);
  return `${p === 0 && x !== 0 ? '<1' : p}%`;
}

export function headline(fastScenario: Scenario, slowScenario: Scenario): Headline {
  const fast = side(fastScenario);
  const slow = side(slowScenario);
  const filledChange = fast.filled > 0 ? (slow.filled - fast.filled) / fast.filled : null;

  const parts: string[] = [];
  const fills =
    filledChange === null || filledChange === 0
      ? `With a ${slow.name} delay the strategy got ${filledChange === 0 ? 'the same number of' : fmtNum(slow.filled, 0)} orders filled`
      : `With a ${slow.name} delay the strategy got ${pct(filledChange)} ${filledChange < 0 ? 'fewer' : 'more'} orders filled than at ${fast.name}`;
  parts.push(fills);

  const f = pnlBreakdown(fastScenario.run);
  const s = pnlBreakdown(slowScenario.run);
  const identity = Math.abs(f.residual) <= PNL_IDENTITY_TOLERANCE && Math.abs(s.residual) <= PNL_IDENTITY_TOLERANCE;
  const gap = slow.net - fast.net;
  // net = realized + unrealized − fees: lower fees raise net by exactly the fee difference.
  const feeShare = identity && gap !== 0 ? -(slow.fees - fast.fees) / gap : 0;
  const feesDrive = feeShare >= 0.5;
  const feeWord = slow.fees < fast.fees ? 'less' : 'more';
  const outcome =
    gap === 0
      ? 'ended with the same result'
      : slow.net < 0 && fast.net < 0
        ? gap > 0
          ? 'lost less'
          : 'lost more'
        : gap > 0
          ? 'ended better off'
          : 'ended worse off';

  if (slow.fees !== fast.fees && feesDrive) {
    parts.push(`; it also paid ${feeWord} in fees, so it ${outcome}`);
  } else {
    parts.push(`, and it ${outcome}`);
  }
  let takeaway = parts.join('');
  if (gap > 0 && filledChange !== null && filledChange < 0) {
    takeaway += ' \u2014 being slower was not \u201cbetter\u201d, the strategy simply traded less.';
  } else {
    takeaway += '.';
  }
  return { fast, slow, filledChange, takeaway };
}
