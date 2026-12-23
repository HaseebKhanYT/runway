import {expect, it, vi} from 'vitest';
import type {PrismaTx} from '../../src/lib/db';
import {loadState} from '../../src/services/app-state';

function fixture() {
  const empty = {findMany: async () => []};
  const txn = {
    findMany: vi.fn(async (_args: unknown) => []),
    groupBy: vi.fn(async ({where}) => [{categoryId: 'c', _sum: {amount: where.OR ? -3 : -12}}]),
  };
  const db = {
    txn,
    profile: {
      findUniqueOrThrow: async () => ({
        cycleIndex: 5,
        cycleStart: new Date(),
        cadence: 'monthly',
        primaryName: 'Bank',
      }),
    },
    category: {findMany: async () => [{id: 'c', name: 'New', spent: 999}]},
    bill: empty,
    goal: empty,
    card: empty,
    account: empty,
  } as unknown as PrismaTx;
  return {txn, db};
}
it('bounds both previews without bounding cycle spending or losing hidden contributions', async () => {
  const {txn, db} = fixture();
  const state = await loadState('u', db);
  expect(state.cats[0]).toMatchObject({spent: 12, hiddenSpent: 3});
  expect(txn.groupBy.mock.calls[0][0].where).toEqual({
    userId: 'u',
    cycleIndex: 5,
    kind: {in: ['expense', 'bill', 'refund']},
  });
  expect(txn.groupBy.mock.calls[1][0].where.OR).toEqual([{deletedAt: {not: null}}, {purged: true}]);
  for (const [args] of txn.findMany.mock.calls)
    expect(args).toMatchObject({take: 20, where: {userId: 'u', purged: false}});
});
import {historyQuery, loadHistory} from '../../src/services/history';
it('pages ties by id, resolves labels, and keeps the headline independent of category and cursor', async () => {
  const {db, txn} = fixture();
  const postedAt = new Date();
  const item = {
    postedAt,
    kind: 'bill',
    categoryId: 'c',
    cat: 'Old',
    sourceId: 'checking',
    amount: -4,
    src: 'Old bank',
  };
  Object.assign(db.txn, {
    aggregate: vi.fn(async ({where}) => ({_sum: {amount: 'gt' in where.amount ? 25 : -19}})),
  });
  Object.assign(db.profile, {
    findUniqueOrThrow: async () => ({primaryName: 'Bank', cycleIndex: 5}),
  });
  const find = vi.fn(async (_args: unknown) => ['z', 'y'].map((id) => ({...item, id})));
  Object.assign(txn, {findMany: find});
  const params = {categoryId: 'c', limit: '1', filter: 'Spending'};
  const page = await loadHistory('u', historyQuery.parse(params), db);
  expect(page.txns).toMatchObject([{id: 'z', cat: 'New', src: 'Bank'}]);
  expect(page.totals).toMatchObject({net: 6, moneyIn: 25, moneyOut: 19});
  expect(db.txn.aggregate).toHaveBeenCalledWith({
    where: {
      userId: 'u',
      purged: false,
      deletedAt: null,
      postedAt: expect.any(Object),
      amount: {gt: 0},
    },
    _sum: {amount: true},
  });
  await loadHistory('u', historyQuery.parse({...params, cursor: page.nextCursor}), db);
  expect(find.mock.calls[1][0]).toMatchObject({
    take: 2,
    where: {
      userId: 'u',
      categoryId: 'c',
      cycleIndex: 5,
      kind: {in: ['expense', 'bill', 'refund']},
      AND: [{kind: {in: ['expense', 'bill']}, amount: {lt: 0}}],
      OR: [{postedAt: {lt: postedAt}}, {postedAt, id: {lt: 'z'}}],
    },
  });
});
it('rejects invalid or oversized pages', () => {
  for (const input of [{limit: '0'}, {limit: '200'}, {cursor: 'garbage'}])
    expect(historyQuery.safeParse(input).success).toBe(false);
});
