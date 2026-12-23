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

it('keeps legacy labels in Goals and Bills & subs across cursors', async () => {
  const userId = randomUUID();
  try {
    await prisma.profile.create({data: {userId, cycleIndex: 1}});
    const rows = [
      ['bill', 'Food'],
      ['other', 'Goals'],
      ['expense', 'Bills'],
      ['legacy', 'Bills'],
      ['expense', 'Goals'],
      ['legacy', 'Goals'],
      ['legacy', 'Debt'],
      ['legacy', 'Subscription'],
    ];
    await prisma.txn.createMany({
      data: rows.map(([kind, cat], i) => ({
        userId,
        kind,
        cat,
        amount: -1,
        postedAt: new Date(2025, 0, 10 - i),
        label: `${kind}:${cat}`,
      })),
    });
    const page = async (filter: string, cursor = '') => {
      const query = new URLSearchParams({filter, limit: '2'});
      if (cursor) query.set('cursor', cursor);
      const response = await app.request(`/history?${query}`, {headers: {'x-dev-user': userId}});
      expect(response.status).toBe(200);
      return (await response.json()) as Awaited<ReturnType<typeof loadHistory>>;
    };
    const first = await page('Bills & subs');
    expect(first.txns.map((t) => t.label)).toEqual(['bill:Food', 'legacy:Bills']);
    const second = await page('Bills & subs', first.nextCursor!);
    expect(second.txns.map((t) => t.label)).toEqual(['legacy:Debt', 'legacy:Subscription']);
    expect(second.nextCursor).toBeNull();
    expect((await page('Goals')).txns.map((t) => t.label)).toEqual(['other:Goals', 'legacy:Goals']);
  } finally {
    await prisma.txn.deleteMany({where: {userId}});
    await prisma.profile.deleteMany({where: {userId}});
  }
});
