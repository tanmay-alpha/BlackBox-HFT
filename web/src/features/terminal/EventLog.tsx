// Flight-recorder events near the cursor, on both clocks, with source and clock badges.

import type { ReactNode } from 'react';

import type { FlightEvent, InstrumentMeta } from '../../api/types';
import { DataTable } from '../../components/DataTable';
import type { Column } from '../../components/DataTable';
import { fmtInt, fmtPrice, fmtQty } from '../../components/fmt';
import { usePhone } from '../../components/PaneTabs';
import { Toolbar } from '../../components/Toolbar';
import { Badge, ClockText } from '../../components/ui';
import { useDetail } from '../../shell/settings';
import { eventSummary, eventTitle } from '../forensics/eventFormat';
import { lastEventAtOrBefore } from './timelinePaging';

/** Seconds after the dataset origin, to the millisecond (`0.100 s`). */
export function secondsLabel(ns: number): string {
  return `${(ns / 1e9).toFixed(3)} s`;
}

/** One plain sentence for an event (the simple event log). */
export function eventSentence(ev: FlightEvent, inst: InstrumentMeta): string {
  const b = ev.body;
  switch (b.type) {
    case 'order_intent':
      return `Strategy placed a ${b.side} order for ${fmtQty(b.qty, inst)} at ${fmtPrice(b.price_tick, inst)}`;
    case 'cancel_intent':
      return 'Strategy decided to cancel its order';
    case 'exch_queued':
      return 'The order joined the queue at the simulated exchange';
    case 'request_sent':
      return b.req === 'cancel' ? 'Cancel request sent to the exchange' : 'Order sent to the exchange';
    case 'exch_response':
      return 'The exchange replied';
    case 'local_response':
      return 'The strategy received the reply';
    case 'request_refused':
      return 'The request was refused';
    case 'risk_blocked':
      return 'A risk rule blocked the order';
    case 'exch_fill':
      return `Our order traded (a fill): ${fmtQty(b.qty, inst)} at ${fmtPrice(b.price_tick, inst)}`;
    default:
      return eventTitle(ev);
  }
}

const BEFORE = 12;
const AFTER = 24;

export interface EventLogProps {
  /** Filtered events, sorted by `ts` then `seq`. */
  events: FlightEvent[];
  cursor: number;
  instrument: InstrumentMeta;
  selectedOrder: number | null;
  onSelectOrder: (orderId: number) => void;
  onJump: (ev: FlightEvent) => void;
  /** Filter controls; the log adds its row count at the end of their row (no footer row, so the
   *  docked pane shows more events). */
  filters: ReactNode;
}

export function EventLog({ events, cursor, instrument, selectedOrder, onSelectOrder, onJump, filters }: EventLogProps) {
  const phone = usePhone();
  const detailed = useDetail() === 'detailed';
  const at = lastEventAtOrBefore(events, cursor);
  const from = Math.max(0, at - BEFORE + 1);
  const to = Math.min(events.length, Math.max(at + 1, from) + AFTER);
  const slice = events.slice(from, to);
  const current = at >= 0 ? events[at] : null;

  const time: Column<FlightEvent> = {
    id: 'time',
    header: 'Time',
    width: 150,
    cell: (ev) => (
      <button type="button" className="btn-link" onClick={() => onJump(ev)} title="Move the cursor here">
        <ClockText ns={ev.ts} />
      </button>
    ),
    raw: (ev) => String(ev.ts),
  };
  const clock: Column<FlightEvent> = {
    id: 'clock',
    header: 'Clock',
    term: 'clocks',
    width: 64,
    cell: (ev) => (
      <Badge kind="neutral" title={`${ev.clock} clock`}>
        {ev.clock === 'exchange' ? 'exch' : 'local'}
      </Badge>
    ),
  };
  const source: Column<FlightEvent> = {
    id: 'source',
    header: 'Source',
    width: 84,
    cell: (ev) => <Badge kind={ev.source}>{ev.source}</Badge>,
  };
  const order: Column<FlightEvent> = {
    id: 'order',
    header: 'Order',
    width: 80,
    cell: (ev) =>
      ev.order_id === null ? (
        <span className="dim">run</span>
      ) : (
        <button type="button" className="btn-link mono" onClick={() => onSelectOrder(ev.order_id as number)}>
          {ev.order_id}
        </button>
      ),
    raw: (ev) => (ev.order_id === null ? '' : String(ev.order_id)),
  };
  const event: Column<FlightEvent> = {
    id: 'event',
    header: 'Event',
    cell: (ev) => (
      <span className="term-ev">
        <span>{eventTitle(ev)}</span> <span className="dim term-ev-summary">{eventSummary(ev, instrument, detailed)}</span>
      </span>
    ),
  };
  const sentence: Column<FlightEvent> = {
    id: 'sentence',
    header: 'What happened',
    cell: (ev) => (
      <span className="term-ev-line">
        <button type="button" className="btn-link term-ev-time" onClick={() => onJump(ev)} title="Move the cursor here">
          {secondsLabel(ev.ts)}
        </button>
        <span className="dim" aria-hidden="true">
          {'\u2014'}
        </span>
        <span className="term-ev-text">
          {eventSentence(ev, instrument)}
          {ev.order_id !== null ? (
            <>
              {' '}
              <button type="button" className="btn-link term-ev-order" onClick={() => onSelectOrder(ev.order_id as number)}>
                order {ev.order_id}
              </button>
            </>
          ) : null}
        </span>
      </span>
    ),
    raw: (ev) => `${secondsLabel(ev.ts)} ${eventSentence(ev, instrument)}`,
  };
  // Simple mode reads as sentences; detailed mode shows clocks and sources. Phones lead with what
  // the event is and whose it is; time and provenance follow.
  const columns = !detailed ? [sentence] : phone ? [order, event, time, clock, source] : [time, clock, source, order, event];

  return (
    <>
      <Toolbar label="Event filters" className="term-filters">
        {filters}
        {events.length > 0 ? (
          <span
            className="dim small term-ev-count"
            title={`Showing ${fmtInt(to - from)} of ${fmtInt(events.length)} matching events around the cursor. Times on both clocks share the dataset origin; local and exchange are different clocks, so their difference is modeled latency.`}
          >
            {fmtInt(from + 1)}
            {'\u2013'}
            {fmtInt(to)} of {fmtInt(events.length)} events
          </span>
        ) : null}
      </Toolbar>
      <DataTable
        label="Event log"
        rows={slice}
        rowKey={(ev) => String(ev.seq)}
        columns={columns}
        fill
        selectedKey={current ? String(current.seq) : null}
        // A click or tap on a row selects its order; Enter or a double click also moves the cursor.
        onSelect={(ev) => {
          if (ev.order_id !== null) onSelectOrder(ev.order_id);
        }}
        onActivate={(ev) => onJump(ev)}
        rowClassName={(ev) =>
          [ev.ts <= cursor ? '' : 'term-future', ev.order_id !== null && ev.order_id === selectedOrder ? 'term-ev-sel' : '']
            .filter(Boolean)
            .join(' ') || undefined
        }
        empty="No events in this window match the filters."
      />
    </>
  );
}
