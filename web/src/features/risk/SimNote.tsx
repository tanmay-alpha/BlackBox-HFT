// The one-line simulated-results note, naming the dataset kind the runs replayed.

import { api } from '../../api/client';
import { useAsync } from '../../components/ui';

export function simNoteText(synthetic: boolean | null): string {
  if (synthetic === null) return 'Simulated results — not real trading.';
  return synthetic ? 'Simulated results on synthetic market data — not real trading.' : 'Simulated results on recorded market data — not real trading.';
}

/** Reads the dataset's kind; pass `synthetic` instead when the caller already has the dataset. */
export function SimNote({ datasetId }: { datasetId: string | null }) {
  const ds = useAsync((signal) => (datasetId === null ? Promise.resolve(null) : api.dataset(datasetId, { signal })), [datasetId]);
  return <p className="note-sim">{simNoteText(ds.data ? ds.data.kind === 'synthetic' : null)}</p>;
}
