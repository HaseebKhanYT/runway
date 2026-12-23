import type {z} from 'zod';
import {prisma} from '../lib/db';
import type {refundSchema} from '@runway/shared';
import {lockProfile, reject} from './ledger';
import {adjustCashSource, resolveSource} from './payment-source';
import {syncCardBill} from './card-bill-sync';

// A late refund returns money without enlarging this cycle's allocation.
export async function refund(
  userId: string,
  id: string,
  {amount, requestId}: z.infer<typeof refundSchema>,
) {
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
}
