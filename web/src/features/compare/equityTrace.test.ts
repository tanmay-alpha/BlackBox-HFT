import { describe, expect, it } from "vitest";

import type { EquityPage } from "../../api/model";
import { readAt, toTrace } from "./equityTrace";

const bucket = (t0_ns: number, t1_ns: number, min_equity: number, max_equity: number, n: number) => ({
  t0_ns, t1_ns, n, first: min_equity, last: max_equity, min_equity, max_equity,
});
// Two touching buckets, a gap, then a bucket holding a single sample.
const bucketed = {
  downsampled: true,
  items: [bucket(10, 20, -1, 1, 5), bucket(20, 30, 2, 3, 6), bucket(40, 40, 4, 4, 1)],
  bucket_ns: 10,
  next_cursor: null,
  truncated_by: null,
} as unknown as EquityPage;
const raw = {
  downsampled: false,
  items: [{ ts: 10, equity: 1 }, { ts: 20, equity: -2 }],
  bucket_ns: null,
  next_cursor: null,
  truncated_by: null,
} as unknown as EquityPage;

describe("readAt", () => {
  it("reads the served range of the bucket holding the time, at every bucket boundary", () => {
    const trace = toTrace(bucketed);
    const text = (ts: number) => readAt(trace, ts, 2).text;
    expect([9, 31, 39, 41].map(text)).toEqual(["\u2014", "\u2014", "\u2014", "\u2014"]);
    expect([10, 19].map(text)).toEqual(Array(2).fill("\u22121.00..1.00 (5 samples)"));
    // The end of one bucket is the start of the next: the later bucket is read.
    expect([20, 30].map(text)).toEqual(Array(2).fill("2.00..3.00 (6 samples)"));
    expect(text(40)).toBe("4.00..4.00 (1 samples)");
    // A bucket never claims one value.
    expect(readAt(trace, 15, 2).value).toBeNull();
  });

  it("reads the last raw sample at or before the time", () => {
    const trace = toTrace(raw);
    expect([9, 10, 19, 20, 99].map((ts) => readAt(trace, ts, 2).value)).toEqual([null, 1, 1, -2, -2]);
  });
});
