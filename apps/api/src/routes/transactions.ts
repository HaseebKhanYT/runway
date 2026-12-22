import {categoryFor, lockProfile, reject} from '../services/ledger';
import {zValidator} from '@hono/zod-validator';
import {adjustCashSource, resolveSource} from '../services/payment-source';
import {syncCardBill} from '../services/card-bill-sync';
import {refundSchema, txnCategoryPatchSchema} from '@runway/shared';
import {Hono} from 'hono';
import {prisma} from '../lib/db';
import {loadState} from '../services/app-state';

export const transactionsRoutes = new Hono();

// Soft delete — "record only": balances are deliberately left alone (catalog §2.2).
transactionsRoutes.delete('/transactions/:id', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    where: {id: c.req.param('id'), userId, purged: false},
    data: {deletedAt: new Date()},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.post('/transactions/:id/restore', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    where: {id: c.req.param('id'), userId, purged: false},
    data: {deletedAt: null},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.delete('/transactions/:id/purge', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    data: {purged: true, label: '', cat: '', src: null, plaidTransactionId: null},
    where: {id: c.req.param('id'), userId, deletedAt: {not: null}},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.post('/transactions/trash/clear', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    data: {purged: true, label: '', cat: '', src: null, plaidTransactionId: null},
    where: {userId, deletedAt: {not: null}},
  });
  return c.json(await loadState(userId));
});

// Recategorize a spending txn: moves the spent amount between categories.
transactionsRoutes.patch(
  '/transactions/:id/category',
  zValidator('json', txnCategoryPatchSchema),
  async (c) => {
    const userId = c.get('userId');
    const {categoryId, category} = c.req.valid('json');
    await prisma.$transaction(async (tx) => {
      await lockProfile(tx, userId);
      const row = await tx.txn.findFirst({
        where: {userId, id: c.req.param('id'), deletedAt: null, purged: false},
      });
      if (!row || !['expense', 'bill', 'legacy'].includes(row.kind) || Number(row.amount) >= 0)
        reject('Not an editable expense');
      const target = await categoryFor(tx, userId, categoryId, category);
      await tx.txn.updateMany({
        where: {userId, OR: [{id: row.id}, {originalId: row.id}]},
        data: {categoryId: target.id, cat: target.name, needsReview: false},
      });
      if (row.kind === 'legacy')
        await tx.txn.update({where: {id: row.id}, data: {kind: 'expense'}});
    });
    return c.json(await loadState(userId));
  },
);
// A refund moves money. Record-only trash never does. Keep the original
// cycle on the credit so a late return does not enlarge this cycle's plan.
transactionsRoutes.post('/transactions/:id/refund', zValidator('json', refundSchema), async (c) => {
  const userId = c.get('userId');
  const {amount, requestId} = c.req.valid('json');
  const id = c.req.param('id');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const prior = await tx.txn.findFirst({where: {userId, requestId}});
    if (prior) {
      if (prior.originalId !== id || Number(prior.amount) !== amount)
        reject('Request already used');
      return;
    }
    const original = await tx.txn.findFirst({
      where: {id, userId, kind: 'expense', deletedAt: null, purged: false},
    });
    if (!original?.sourceId || original.refunded.plus(amount).gt(original.amount.negated()))
      reject('Check the original purchase and remaining amount');
    const source = await resolveSource(tx, userId, original.sourceId);
    if (original.sourceId !== 'checking' && !source.id)
      reject('Original payment source is no longer available');
    if (source.kind === 'card' && source.id) {
      const card = await tx.card.findUniqueOrThrow({where: {id: source.id}});
      if (card.balance.lt(amount)) reject('Refund exceeds the outstanding card balance');
      await tx.card.update({
        where: {id: card.id},
        data: {
          purchaseReserve: {decrement: Math.min(amount, Number(card.purchaseReserve))},
          balance: {decrement: amount},
          balanceUpdatedAt: new Date(),
        },
      });
      await syncCardBill(tx, userId, card.id);
    } else await adjustCashSource(tx, userId, source, amount);
    await tx.txn.update({where: {id}, data: {refunded: {increment: amount}}});
    await tx.txn.create({
      data: {
        userId,
        requestId,
        originalId: id,
        cycleIndex: original.cycleIndex,
        amount,
        kind: 'refund',
        categoryId: original.categoryId,
        cat: original.cat,
        label: `Refund: ${original.label}`,
        sourceId: original.sourceId,
        src: source.label,
        postedAt: new Date(),
        cardId: original.cardId,
      },
    });
  });
  return c.json(await loadState(userId));
});
