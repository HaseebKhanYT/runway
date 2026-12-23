import {randomUUID} from 'node:crypto';
import {it, expect} from 'vitest';
import {app} from '../src/app';
import {prisma} from '../src/lib/db';
process.env.DEV_AUTH_BYPASS = '1';
it('moves purged credits without restoring scrubbed text', async () => {
  const userId = randomUUID();
  async function send(method: string, path: string, body?: object) {
    const response = await app.request(path, {
      method,
      headers: {'x-dev-user': userId, 'content-type': 'application/json'},
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  }
  try {
    await prisma.profile.create({data: {userId}});
    const cat = await prisma.category.create({data: {userId, name: 'Food', color: '#123456'}});
    const purchase = await prisma.txn.create({
      data: {
        userId,
        amount: -10,
        kind: 'expense',
        cat: 'Old',
        label: 'Test',
        sourceId: 'checking',
        postedAt: new Date(),
      },
    });
    const path = `/transactions/${purchase.id}`;
    await send('POST', path + '/refund', {amount: 2, requestId: randomUUID()});
    const credit = await prisma.txn.findFirstOrThrow({where: {userId, originalId: purchase.id}});
    const second = await prisma.txn.create({
      data: {
        userId,
        categoryId: cat.id,
        amount: -2,
        kind: 'expense',
        cat: 'Food',
        label: 'Dinner',
        sourceId: 'checking',
        postedAt: new Date(),
      },
    });
    const read = () => prisma.txn.findUniqueOrThrow({where: {id: credit.id}});
    await send('DELETE', `/transactions/${credit.id}`);
    await send('DELETE', `/transactions/${credit.id}/purge`);
    await send('PATCH', path + '/category', {categoryId: cat.id});
    expect(await read()).toMatchObject({
      categoryId: cat.id,
      cat: '',
      label: '',
      src: null,
      purged: true,
    });
    await send('DELETE', `/categories/${cat.id}`);
    expect((await prisma.txn.findUniqueOrThrow({where: {id: second.id}})).cat).toBe(
      'Uncategorized',
    );
    const fallback = await prisma.category.findFirstOrThrow({where: {userId, locked: true}});
    expect(await read()).toMatchObject({
      categoryId: fallback.id,
      cat: '',
      label: '',
      src: null,
      purged: true,
    });
  } finally {
    await prisma.txn.deleteMany({where: {userId}});
    await prisma.category.deleteMany({where: {userId}});
    await prisma.profile.deleteMany({where: {userId}});
  }
});
