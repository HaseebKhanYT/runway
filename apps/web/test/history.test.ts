import {it, expect} from 'vitest';
import {historyPath, canRefile, refundable} from '../src/lib/history';
it('keeps category links current and search and cursor distinct', () => {
  const url = new URL(
    historyPath({categoryId: 'c', filter: 'Bills & subs', q: ' A&B '}, 'date|id'),
    'https://example.com',
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    cycle: 'current',
    categoryId: 'c',
    filter: 'Bills & subs',
    q: 'A&B',
    cursor: 'date|id',
  });
});
it('refiles ordinary bills and purchases but never settlements or refunds', () => {
  for (const kind of ['bill', 'expense']) expect(canRefile({amount: -12, kind})).toBe(true);
  for (const kind of ['settlement', 'refund', 'other'])
    expect(canRefile({amount: -12, kind})).toBe(false);
});
it('only offers the outstanding amount of an expense in cents', () => {
  expect(refundable({kind: 'expense', amount: -4.1, refunded: 4})).toBe(0.1);
  expect(refundable({kind: 'bill', amount: -4})).toBe(0);
});
it('lets users review negative legacy postings', () =>
  expect(canRefile({amount: -1, kind: 'legacy'})).toBe(true));
