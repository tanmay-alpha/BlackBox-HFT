import { describe, expect, it } from 'vitest';

import type { RunDetail } from '../../api/model';
import type { Scenario } from '../explore/story';
import { headline } from './headline';

function scenario(ms: number, m: { filled: number; realized: number; unrealized: number; fees: number }): Scenario {
  const metrics = { orders_filled: m.filled, realized_pnl: m.realized, unrealized_pnl: m.unrealized, fees: m.fees, net_pnl: m.realized + m.unrealized - m.fees };
  return { runId: `run-${ms}`, label: `${ms} ms`, entryNs: ms * 1e6, responseNs: ms * 1e6, run: { metrics } as unknown as RunDetail };
}

describe('headline', () => {
  it('computes the fill change from the data and credits fees only when they explain most of the gap', () => {
    // Slow loses 29.87 less; 25 of that is lower fees.
    const fast = scenario(1, { filled: 1241, realized: 10, unrealized: -4.71, fees: 80 });
    const slow = scenario(50, { filled: 745, realized: 15.16, unrealized: -5, fees: 55 });
    const h = headline(fast, slow);
    expect(h.filledChange).toBeCloseTo(745 / 1241 - 1);
    expect(h.fast.name).toBe('1 ms');
    expect(h.slow.net).toBeCloseTo(-44.84);
    expect(h.takeaway).toBe(
      'With a 50 ms delay the strategy got 40% fewer orders filled than at 1 ms; it also paid less in fees, so it lost less \u2014 being slower was not \u201cbetter\u201d, the strategy simply traded less.',
    );
  });

  it('does not attribute the result to fees when they are not the main difference', () => {
    const fast = scenario(1, { filled: 100, realized: -50, unrealized: 0, fees: 10 });
    const slow = scenario(50, { filled: 120, realized: -20, unrealized: 0, fees: 12 });
    expect(headline(fast, slow).takeaway).toBe('With a 50 ms delay the strategy got 20% more orders filled than at 1 ms, and it lost less.');
  });

  it('describes a worse slow result without the "traded less" aside', () => {
    const fast = scenario(1, { filled: 200, realized: 30, unrealized: 0, fees: 5 });
    const slow = scenario(50, { filled: 150, realized: 10, unrealized: 0, fees: 4 });
    expect(headline(fast, slow).takeaway).toBe('With a 50 ms delay the strategy got 25% fewer orders filled than at 1 ms, and it ended worse off.');
  });
});
