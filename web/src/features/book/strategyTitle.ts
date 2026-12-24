// Plain titles for a run: named by its order-entry latency (the delay under study), never by
// its decision interval.

import type { RunConfig } from '../../api/types';
import { fmtDuration } from '../../components/fmt';

/** Typical order-entry latency of a run in ns, or `null` when it has no single typical value. */
export function entryLatencyNs(config: RunConfig | null): number | null {
  const l = config?.execution.order_latency;
  if (!l) return null;
  switch (l.type) {
    case 'constant':
    case 'jitter':
      return l.entry_ns;
    case 'log_normal':
      return l.entry.median_ns;
    default:
      return null;
  }
}

/** "the 1 ms strategy" or "the strategy" when the latency is unknown. */
export function strategyPhrase(config: RunConfig | null): string {
  const ns = entryLatencyNs(config);
  return ns === null ? 'the strategy' : `the ${fmtDuration(ns).replace(/\.0+ /, ' ')} strategy`;
}
