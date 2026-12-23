import {it, expect} from 'vitest';
import {historyGroups, historyPath, canRefile, refundable} from '../src/lib/history';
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
  expect(refundable({kind: 'expense', sourceId: 'cash', amount: -4.1, refunded: 4})).toBe(0.1);
  expect(refundable({kind: 'expense', sourceId: null, amount: -4})).toBe(0);
  expect(refundable({kind: 'bill', sourceId: 'cash', amount: -4})).toBe(0);
});
it('lets users review negative legacy postings', () =>
  expect(canRefile({amount: -1, kind: 'legacy'})).toBe(true));
it('groups pages across midnight using posting dates for both headings and rows', () => {
  const row = {
    id: 'a',
    label: 'Purchase',
    amount: -5,
    cat: 'Food',
    src: null,
    cardId: null,
    billId: null,
    postedAt: new Date(2026, 11, 21, 12).toISOString(),
    off: -1,
  };
  const groups = historyGroups(
    [{txns: [row]}, {txns: [{...row, id: 'b', off: -2}]}],
    new Date(2026, 11, 23),
  );
  expect(groups).toEqual([
    {
      off: -2,
      txns: [
        {...row, off: -2},
        {...row, id: 'b', off: -2},
      ],
    },
  ]);
});
