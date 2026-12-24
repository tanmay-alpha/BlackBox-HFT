// Quote-currency precision by detail level: 2 decimals for a reader, 4 in Detailed mode.

import { useDetail } from '../../shell/settings';

export function useQuoteDigits(): 2 | 4 {
  return useDetail() === 'detailed' ? 4 : 2;
}
