import {randomUUID} from 'node:crypto';
import {it, expect} from 'vitest';
import {app} from '../src/app';
import {prisma} from '../src/lib/db';
import {loadState} from '../src/services/app-state';
import type {loadHistory} from '../src/services/history';
process.env.DEV_AUTH_BYPASS = '1';
it('reconciles tied pages with hidden and prior cycle postings', async () => {
  const userId = randomUUID();
  const postedAt = new Date();
  try {
    await prisma.profile.create({data: {userId, cycleIndex: 1}});
    const {id: categoryId} = await prisma.category.create({
      data: {userId, name: 'New', color: '#abcdef'},
    });
    const base = {
      userId,
      postedAt,
      categoryId,
      cat: 'Old',
      amount: -1,
      kind: 'expense',
      cycleIndex: 1,
      label: 'Coffee',
    };
    await prisma.txn.createMany({
      data: [
        ...Array.from({length: 24}, () => base),
        {...base, kind: 'bill'},
        {...base, kind: 'refund', amount: 0.5},
        {...base, deletedAt: postedAt},
        {...base, purged: true, deletedAt: postedAt},
        {...base, cycleIndex: 0},
        {...base, kind: 'settlement'},
      ],
    });
    const state = await loadState(userId);
    expect(state.txns).toHaveLength(20);
    expect(state.cats[0]).toMatchObject({spent: 26.5, hiddenSpent: 2});
    const get = async (cursor = '') => {
      const response = await app.request(
        `/history?categoryId=${categoryId}&limit=15${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
        {headers: {'x-dev-user': userId}},
      );
      expect(response.status).toBe(200);
      return (await response.json()) as Awaited<ReturnType<typeof loadHistory>>;
    };
    const first = await get();
    expect(first.totals).toMatchObject({moneyOut: 27, moneyIn: 0.5});
    const second = await get(first.nextCursor!);
    expect(second.nextCursor).toBeNull();
    const rows = [...first.txns, ...second.txns];
    expect(new Set(rows.map((t) => t.id)).size).toBe(26);
    expect(rows.every((t) => t.cat === 'New')).toBe(true);
  } finally {
    await prisma.txn.deleteMany({where: {userId}});
    await prisma.category.deleteMany({where: {userId}});
    await prisma.profile.deleteMany({where: {userId}});
  }
});
