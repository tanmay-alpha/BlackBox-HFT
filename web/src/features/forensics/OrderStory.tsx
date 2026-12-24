// The order's life as a short vertical timeline of plain sentences, built from the order record
// and its tape. The evidence views (ledger, two-clock timeline, queue chart) hold the detail.

import type { ReactNode } from "react";

import type { OrderDetail } from "../../api/types";
import { fmtDuration, fmtInt, fmtPrice, fmtQty } from "../../components/fmt";
import { reasonText } from "../../components/labels";
import { useDetail } from "../../shell/settings";
import { OUTCOME_MEANING, outcomeTone, words } from "./labels";

interface Step {
  key: string;
  tone: "neutral" | "ok" | "warn" | "error";
  /** Time after the decision, when the step has one. */
  after: number | null;
  text: ReactNode;
  note?: ReactNode;
}

function storySteps(detail: OrderDetail, detailed: boolean): Step[] {
  const { order: o, events, instrument: inst } = detail;
  const since = (ts: number | null) => (ts === null ? null : ts - o.decision_ts);
  const steps: Step[] = [
    {
      key: "placed",
      tone: "neutral",
      after: 0,
      text: (
        <>
          The strategy placed a <strong>{o.side}</strong> order for {fmtQty(o.qty, inst)} at{" "}
          <strong>{fmtPrice(o.price_tick, inst)}</strong>.
        </>
      ),
      note: detailed && o.reason ? `Why: ${reasonText(o.reason)}.` : undefined,
    },
  ];
  const blocked = events.find((e) => e.body.type === "risk_blocked");
  if (o.outcome === "risk_blocked") {
    steps.push({
      key: "blocked",
      tone: "error",
      after: null,
      text: "A risk rule stopped it before it was sent.",
      note: blocked && blocked.body.type === "risk_blocked" ? blocked.body.detail : undefined,
    });
  } else if (o.outcome === "refused") {
    steps.push({ key: "refused", tone: "error", after: null, text: "The simulated engine refused it, so it was never sent." });
  }
  if (o.exch_arrival_ts !== null) {
    const d = since(o.exch_arrival_ts) as number;
    steps.push({
      key: "arrived",
      tone: "neutral",
      after: d,
      text: <>It reached the exchange {fmtDuration(d)} later (the modeled latency, or delay).</>,
    });
  } else if (o.outcome === "in_flight_at_end") {
    steps.push({ key: "flight", tone: "warn", after: null, text: "The data ended before it reached the exchange." });
  }
  if (o.queue_ahead_at_entry !== null) {
    steps.push({
      key: "queue",
      tone: "neutral",
      after: since(o.exch_arrival_ts),
      text:
        o.queue_ahead_at_entry > 0 ? (
          <>It waited in the queue behind about {fmtQty(o.queue_ahead_at_entry, inst)} (an estimate: other orders at the same price that trade first).</>
        ) : (
          <>It joined the front of the queue at its price.</>
        ),
      note:
        o.min_queue_ahead !== null && o.min_queue_ahead < 0 ? (
          <>
            The estimate later went below zero ({fmtQty(o.min_queue_ahead, inst)}). That means more traded at this price
            than the model thought was ahead — not negative displayed depth. Fill events establish executions.
          </>
        ) : o.traded_at_price_qty > 0 ? (
          <>While it rested, {fmtQty(o.traded_at_price_qty, inst)} traded at its price in the market data.</>
        ) : undefined,
    });
  }
  if (o.first_fill_ts !== null && o.filled_qty > 0) {
    const full = o.filled_qty >= o.qty;
    steps.push({
      key: "filled",
      tone: full ? "ok" : "warn",
      after: since(o.first_fill_ts),
      text: (
        <>
          {full ? "It filled" : "It partly filled"}: {fmtQty(o.filled_qty, inst)} of {fmtQty(o.qty, inst)} traded at{" "}
          {fmtPrice(o.avg_fill_tick, inst)}
          {o.fill_count > 1 ? ` over ${fmtInt(o.fill_count)} fills` : ""}, {fmtDuration(since(o.first_fill_ts))} after it was placed.
        </>
      ),
      note:
        o.maker_qty > 0 && o.taker_qty > 0
          ? "Partly as a maker (resting in the book), partly as a taker (crossing the spread)."
          : o.taker_qty > 0
            ? "As a taker: it traded immediately against resting orders."
            : "As a maker: it rested in the book until someone traded against it.",
    });
  }
  if (o.cancel_sent_ts !== null) {
    steps.push({
      key: "cancel",
      tone: "neutral",
      after: since(o.cancel_sent_ts),
      text: (
        <>
          The strategy asked to cancel it {fmtDuration(since(o.cancel_sent_ts))} after placing
          {o.cancel_reason ? ` (${reasonText(o.cancel_reason)})` : ""}
          {o.cancel_rejected ? ", but it was already gone." : "."}
        </>
      ),
    });
  }
  steps.push({
    key: "end",
    tone: outcomeTone(o.outcome),
    after: since(o.terminal_ts),
    text: (
      <>
        Outcome: <strong>{words(o.outcome)}</strong>. {OUTCOME_MEANING[o.outcome]}
      </>
    ),
  });
  return steps;
}

export function OrderStory({ detail }: { detail: OrderDetail }) {
  return (
    <ol className="fx-story" aria-label="What happened to this order">
      {storySteps(detail, useDetail() === "detailed").map((s) => (
        <li key={s.key} className="fx-story-step" data-tone={s.tone}>
          <span className="fx-story-dot" aria-hidden="true" />
          <div className="fx-story-body">
            <p className="fx-story-text">{s.text}</p>
            {s.note ? <p className="fx-story-note muted">{s.note}</p> : null}
          </div>
          <span className="fx-story-time muted">{s.after === null ? "" : s.after === 0 ? "start" : `+${fmtDuration(s.after)}`}</span>
        </li>
      ))}
    </ol>
  );
}

/** The order's outcome in one plain sentence, from the same record as the steps. */
export function storySummary(detail: OrderDetail): string {
  const { order: o, instrument: inst } = detail;
  if (o.first_fill_ts !== null && o.filled_qty > 0) {
    const waited =
      o.queue_ahead_at_entry === null
        ? ""
        : o.queue_ahead_at_entry > 0
          ? `, after waiting behind about ${fmtQty(o.queue_ahead_at_entry, inst)} in the queue`
          : ", from the front of the queue";
    return `It ${o.filled_qty >= o.qty ? "traded" : "partly traded"} ${fmtDuration(o.first_fill_ts - o.decision_ts)} after it was placed${waited}.`;
  }
  if (o.cancel_sent_ts !== null && o.outcome === "canceled") {
    return `It never traded: the strategy cancelled it ${fmtDuration(o.cancel_sent_ts - o.decision_ts)} after placing it.`;
  }
  return OUTCOME_MEANING[o.outcome];
}
