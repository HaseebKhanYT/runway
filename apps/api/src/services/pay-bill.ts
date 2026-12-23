import {prisma} from '../lib/db';
import {syncCardBill} from './card-bill-sync';
import {settleCard} from './log-card-payment';
import {categoryFor, lockProfile, reject} from './ledger';
import {adjustCashSource, resolveSource} from './payment-source';

export async function payBill(
  userId: string,
  billId: string,
  source: string,
  categoryId?: string | null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const {cycleIndex} = await lockProfile(tx, userId);
    const bill = await tx.bill.findFirst({where: {id: billId, userId}});
    if (!bill || bill.paid) return;
    const amount = Number(bill.amount);
    if (bill.cardId) return settleCard(tx, userId, cycleIndex, bill.cardId, amount, source, bill);
    const resolved = await resolveSource(tx, userId, source);
    const category = await categoryFor(
      tx,
      userId,
      categoryId === undefined ? bill.categoryId : categoryId,
    );
    if (resolved.kind === 'card' && resolved.id) {
      await tx.card.update({
        where: {id: resolved.id},
        data: {
          balance: {increment: amount},
          purchaseReserve: {increment: amount},
          balanceUpdatedAt: new Date(),
        },
      });
      await syncCardBill(tx, userId, resolved.id);
    } else {
      await adjustCashSource(tx, userId, resolved, -amount);
    }
    const sourceId = resolved.id ?? 'checking';
    const payment = await tx.txn.create({
      data: {
        userId,
        cycleIndex,
        kind: 'bill',
        label: bill.name,
        amount: -amount,
        categoryId: category.id,
        cat: category.name,
        postedAt: new Date(),
        src: resolved.label,
        sourceId,
        billId,
        cardId: resolved.kind === 'card' ? resolved.id : null,
      },
    });
    await tx.bill.update({
      where: {id: billId},
      data: {paid: true, payFrom: sourceId, paymentId: payment.id},
    });
  });
}

/** Only the current occurrence may be reversed. Never infer its source from a mutable default. */
export async function unpayBill(userId: string, billId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const {cycleIndex} = await lockProfile(tx, userId);
    const bill = await tx.bill.findFirst({where: {id: billId, userId}});
    if (!bill?.paid || !bill.paymentId) return;
    const payment = await tx.txn.findFirst({
      where: {
        id: bill.paymentId,
        userId,
        billId,
        cycleIndex,
        kind: bill.cardId ? 'settlement' : 'bill',
      },
    });
    if (!payment?.sourceId) return;
    if (Number(payment.refunded) > 0) reject('This payment already has a refund');
    const amount = -Number(payment.amount);
    const resolved = await resolveSource(tx, userId, payment.sourceId);
    if ((resolved.id ?? 'checking') !== payment.sourceId)
      reject('Original payment source no longer exists');
    // A subsequent settlement on either side may have consumed the transferred
    // reserve or relied on the minimum already paid. Balances alone cannot tell
    // us that after new charges. Refuse ambiguous same-millisecond order too.
    const affected = [bill.cardId, resolved.kind === 'card' ? resolved.id : null].filter(
      (id): id is string => !!id,
    );
    if (
      affected.length &&
      (await tx.txn.findFirst({
        where: {
          userId,
          cycleIndex,
          kind: 'settlement',
          cardId: {in: affected},
          id: {not: payment.id},
          postedAt: {gte: payment.postedAt},
        },
        select: {id: true},
      }))
    )
      reject('Undo the later card settlement first');
    if (bill.cardId) {
      if (payment.cardId !== bill.cardId || resolved.id === bill.cardId) return;
      await tx.card.update({
        where: {id: bill.cardId, userId},
        data: {
          balance: {increment: amount},
          purchaseReserve: {increment: payment.reserveApplied},
          planMonthsLeft: {increment: payment.installments},
          balanceUpdatedAt: new Date(),
        },
      });
    }
    if (resolved.kind === 'card' && resolved.id) {
      const card = await tx.card.findFirstOrThrow({where: {id: resolved.id, userId}});
      const reserve = bill.cardId ? Number(payment.reserveApplied) : amount;
      if (Number(card.balance) < amount || Number(card.purchaseReserve) < reserve)
        reject('Undo the funding card settlement first');
      await tx.card.update({
        where: {id: resolved.id},
        data: {
          balance: {decrement: amount},
          purchaseReserve: {decrement: reserve},
          balanceUpdatedAt: new Date(),
        },
      });
      await syncCardBill(tx, userId, resolved.id);
    } else await adjustCashSource(tx, userId, resolved, amount);
    await tx.bill.update({where: {id: billId}, data: {paid: false, paymentId: null}});
    await tx.txn.delete({where: {id: payment.id}});
    if (bill.cardId) await syncCardBill(tx, userId, bill.cardId);
  });
}
