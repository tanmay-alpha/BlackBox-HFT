// The equity series as the overlay draws and reads it. Nothing here knows about React or the DOM.

import { isBucketed, type EquityBucket, type EquityPage } from "../../api/model";
import { fmtNum } from "../../components/fmt";
import { lastAtOrBefore } from "../forensics/axis";

export interface Trace {
  ts: number[];
  equity: number[];
  /** Set when the server downsampled the series: the buckets behind the drawn points. */
  buckets: EquityBucket[] | null;
  /** `t0_ns` of each bucket, built once: the hover reading searches it on every pointer move. */
  starts: number[];
}

/**
 * Raw samples are drawn as they are. A downsampled bucket is drawn as its first value at `t0`, a
 * vertical stroke over its served `[min_equity, max_equity]` range at its midpoint, and its last
 * value at `t1`: the envelope the server reported, with no point invented inside the bucket.
 */
export function toTrace(page: EquityPage): Trace {
  if (isBucketed(page)) {
    const ts: number[] = [];
    const equity: number[] = [];
    for (const b of page.items) {
      const mid = b.t0_ns + Math.floor((b.t1_ns - b.t0_ns) / 2);
      ts.push(b.t0_ns, mid, mid, b.t1_ns);
      equity.push(b.first, b.min_equity, b.max_equity, b.last);
    }
    return { ts, equity, buckets: page.items, starts: page.items.map((b) => b.t0_ns) };
  }
  return { ts: page.items.map((s) => s.ts), equity: page.items.map((s) => s.equity), buckets: null, starts: [] };
}

/** What the curve says at `ts`: the last sample at or before it, or the bucket's served range. */
export function readAt(trace: Trace, ts: number, qd: 2 | 4): { value: number | null; text: string } {
  if (trace.buckets !== null) {
    const i = lastAtOrBefore(trace.starts, ts);
    const b = i < 0 ? undefined : trace.buckets[i];
    if (b === undefined || ts > b.t1_ns) return { value: null, text: "\u2014" };
    return { value: null, text: `${fmtNum(b.min_equity, qd)}..${fmtNum(b.max_equity, qd)} (${b.n} samples)` };
  }
  const i = lastAtOrBefore(trace.ts, ts);
  const value = i < 0 ? null : (trace.equity[i] as number);
  return { value, text: fmtNum(value, qd) };
}
