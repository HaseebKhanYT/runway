import {randomUUID} from 'node:crypto';
import {afterAll, expect, it} from 'vitest';
import {app} from '../src/app';
import {prisma} from '../src/lib/db';

process.env.DEV_AUTH_BYPASS = '1';
const userId = `expense-retry-${randomUUID()}`;
afterAll(async () => {
  await prisma.txn.deleteMany({where: {userId}});
  await prisma.category.deleteMany({where: {userId}});
  await prisma.profile.deleteMany({where: {userId}});
  await prisma.$disconnect();
});

it('replays only the original expense label and charges once', async () => {
  await prisma.profile.create({data: {userId, primaryBalance: 50}});
  const cat = await prisma.category.create({data: {userId, name: 'Food', color: '#ffffff'}});
  const post = (note?: string) =>
    app.request('/expenses', {
      method: 'POST',
      headers: {'x-dev-user': userId, 'content-type': 'application/json'},
      body: JSON.stringify({
        kind: 'expense',
        categoryId: cat.id,
        category: cat.name,
        requestId: 'one',
        amount: 10,
        note,
      }),
    });
  expect((await post(' coffee ')).status).toBe(200);
  expect((await post('coffee')).status).toBe(200);
  expect((await post('tea')).status).toBe(409);
  expect((await post()).status).toBe(409);
  expect(await prisma.txn.findMany({where: {userId}, select: {label: true}})).toEqual([
    {label: 'coffee'},
  ]);
  expect(Number((await prisma.profile.findUniqueOrThrow({where: {userId}})).primaryBalance)).toBe(
    40,
  );
});
