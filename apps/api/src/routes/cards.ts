import {zValidator} from '@hono/zod-validator';
import type {Prisma} from '@prisma/client';
import {cardLogPaymentSchema, cardUpsertSchema, suggestRewards} from '@runway/shared';
import {Hono} from 'hono';
import {prisma} from '../lib/db';
import {syncCardBill} from '../services/card-bill-sync';
import {loadState} from '../services/app-state';
import {lockProfile} from '../services/ledger';
import {undoCardPayment} from '../services/pay-bill';
import {logCardPayment} from '../services/log-card-payment';

export const cardsRoutes = new Hono();

function promoEndFromMonths(months: number | null | undefined): Date | null {
  if (months == null) return null;
  const d = new Date();
  d.setDate(d.getDate() + months * 30);
  return d;
}

cardsRoutes.post('/cards', zValidator('json', cardUpsertSchema), async (c) => {
  const userId = c.get('userId');
  const {promoMonths, rewards, ...body} = c.req.valid('json');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const created = await tx.card.create({
      data: {
        userId,
        ...body,
        // Empty rewards -> guess from the nickname (catalog §1.6).
        rewards: (rewards.length > 0
          ? rewards
          : suggestRewards(body.name)) as unknown as Prisma.InputJsonValue,
        promoEnd: promoEndFromMonths(promoMonths),
        balanceUpdatedAt: new Date(),
      },
    });
    await syncCardBill(tx, userId, created.id);
  });
  return c.json(await loadState(userId));
});

cardsRoutes.patch('/cards/:id', zValidator('json', cardUpsertSchema.partial()), async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  const {promoMonths, ...body} = c.req.valid('json');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const existing = await tx.card.findFirst({where: {id, userId}});
    if (!existing) return;
    await tx.card.update({
      where: {id},
      data: {
        ...body,
        ...(promoMonths !== undefined ? {promoEnd: promoEndFromMonths(promoMonths)} : {}),
        ...(body.balance !== undefined
          ? {
              balanceUpdatedAt: new Date(),
              purchaseReserve: Math.min(body.balance, Number(existing.purchaseReserve)),
            }
          : {}),
      },
    });
    await syncCardBill(tx, userId, id);
  });
  return c.json(await loadState(userId));
});

cardsRoutes.delete('/cards/:id', async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await tx.bill.deleteMany({where: {userId, cardId: id}});
    await tx.card.deleteMany({where: {id, userId}});
  });
  return c.json(await loadState(userId));
});

cardsRoutes.post('/cards/:id/log-payment', zValidator('json', cardLogPaymentSchema), async (c) => {
  const userId = c.get('userId');
  const {amount, source} = c.req.valid('json');
  await logCardPayment(userId, c.req.param('id'), amount, source);
  return c.json(await loadState(userId));
});
cardsRoutes.post('/cards/:id/payments/:paymentId/undo', async (c) => {
  const userId = c.get('userId');
  await undoCardPayment(userId, c.req.param('id'), c.req.param('paymentId'));
  return c.json(await loadState(userId));
});
