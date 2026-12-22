import {zValidator} from '@hono/zod-validator';
import {billCreateSchema, billPatchSchema, payBillSchema} from '@runway/shared';
import {Hono} from 'hono';
import {prisma} from '../lib/db';
import {nextDueDate} from '../lib/dates';
import {loadState} from '../services/app-state';
import {categoryFor, lockProfile} from '../services/ledger';
import {payBill, unpayBill} from '../services/pay-bill';

export const billsRoutes = new Hono();

billsRoutes.post('/bills', zValidator('json', billCreateSchema), async (c) => {
  const userId = c.get('userId');
  const body = c.req.valid('json');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    if (body.categoryId != null) await categoryFor(tx, userId, body.categoryId);
    await tx.bill.create({
      data: {
        userId,
        categoryId: body.categoryId,
        name: body.name,
        amount: body.amount,
        kind: body.kind,
        cycle: body.cycle,
        dueDate: nextDueDate(body.dueDay, new Date()),
        payFrom: body.payFrom ?? null,
      },
    });
  });
  return c.json(await loadState(userId));
});

billsRoutes.patch('/bills/:id', zValidator('json', billPatchSchema), async (c) => {
  const userId = c.get('userId');
  const {dueDay, ...rest} = c.req.valid('json');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    if (rest.categoryId != null) await categoryFor(tx, userId, rest.categoryId);
    await tx.bill.updateMany({
      where: {id: c.req.param('id'), userId, cardId: null},
      data: {
        ...rest,
        ...(dueDay !== undefined ? {dueDate: nextDueDate(dueDay, new Date())} : {}),
      },
    });
  });
  return c.json(await loadState(userId));
});

billsRoutes.delete('/bills/:id', async (c) => {
  const userId = c.get('userId');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await tx.bill.deleteMany({where: {id: c.req.param('id'), userId, cardId: null}});
  });
  return c.json(await loadState(userId));
});

billsRoutes.post(
  '/bills/:id/pay',
  zValidator('json', payBillSchema.extend({categoryId: billCreateSchema.shape.categoryId})),
  async (c) => {
    const userId = c.get('userId');
    const {source, categoryId} = c.req.valid('json');
    await payBill(userId, c.req.param('id'), source, categoryId);
    return c.json(await loadState(userId));
  },
);

billsRoutes.post('/bills/:id/unpay', async (c) => {
  const userId = c.get('userId');
  await unpayBill(userId, c.req.param('id'));
  return c.json(await loadState(userId));
});
