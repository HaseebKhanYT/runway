import type {Txn} from '@runway/shared';
import type {ActivityTotals} from './activity-totals';
export const FILTERS = [
  'All',
  'Money in',
  'Spending',
  'Bills & subs',
  'Goals',
  'Refunds',
  'Needs review',
] as const;
export interface HistoryFilters {
  categoryId?: string;
  current?: boolean;
  filter?: (typeof FILTERS)[number];
  q?: string;
  trash?: boolean;
}
export interface HistoryPage {
  txns: Txn[];
  totals: (ActivityTotals & {days: number}) | null;
  nextCursor: string | null;
}
export function historyPath(options: HistoryFilters, cursor?: string) {
  const params = new URLSearchParams();
  if (options.categoryId) params.set('categoryId', options.categoryId);
  if (options.categoryId || options.current) params.set('cycle', 'current');
  if (options.filter) params.set('filter', options.filter);
  if (options.q?.trim()) params.set('q', options.q.trim());
  if (options.trash) params.set('trash', '1');
  if (cursor) params.set('cursor', cursor);
  return `/history?${params}`;
}
export function canRefile(t: Pick<Txn, 'amount' | 'kind'>) {
  return t.amount < 0 && (t.kind === 'expense' || t.kind === 'bill' || t.kind === 'legacy');
}
export function refundable(t: Pick<Txn, 'amount' | 'kind' | 'refunded'>) {
  return t.kind === 'expense'
    ? Math.max(0, Math.round(-100 * t.amount) - Math.round(100 * (t.refunded ?? 0))) / 100
    : 0;
}
