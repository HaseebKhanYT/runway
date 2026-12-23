import type {Txn} from '@prisma/client';
import {prisma, type PrismaTx} from '../lib/db';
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
    if (!bill?.paid) return;
    if (!bill.paymentId) reject('Original payment is not linked. Cannot undo this bill.');
    const payment = await tx.txn.findFirst({
      where: {
        id: bill.paymentId,
        userId,
        billId,
        cycleIndex,
        kind: bill.cardId ? 'settlement' : 'bill',
      },
    });
    if (!payment) reject('Original payment not found in this cycle');
    await reversePayment(tx, payment, bill.cardId, billId);
  });
}

/** A partial or follow-up has its own posting, not a new bill occurrence. */
export async function undoCardPayment(userId: string, cardId: string, paymentId: string) {
  await prisma.$transaction(async (tx) => {
    const {cycleIndex} = await lockProfile(tx, userId);
    const payment = await tx.txn.findFirst({
      where: {
        userId,
        cycleIndex,
        id: paymentId,
        cardId,
        kind: 'settlement',
        purged: false,
        deletedAt: null,
      },
    });
    if (!payment || !(await tx.card.findFirst({where: {userId, id: cardId}})))
      reject('Card payment not available this cycle');
    if (await tx.bill.findFirst({where: {userId, paymentId}}))
      reject('Unmark this payment in Bills');
    await reversePayment(tx, payment, cardId);
  });
}

async function reversePayment(
  tx: PrismaTx,
  payment: Txn,
  targetId: string | null,
  billId?: string,
) {
  const {userId, cycleIndex} = payment;
  if (!payment.sourceId) reject('Original payment source is unknown');
  if (Number(payment.refunded) > 0) reject('This payment already has a refund');
  const amount = -Number(payment.amount);
  const resolved = await resolveSource(tx, userId, payment.sourceId);
  if ((resolved.id ?? 'checking') !== payment.sourceId)
    reject('Original payment source no longer exists');
  // A subsequent settlement on either side may have consumed the transferred
  // reserve or relied on the minimum already paid. Balances alone cannot tell
  // us that after new charges. Refuse ambiguous same-millisecond order too.
  const affected = [targetId, resolved.kind === 'card' ? resolved.id : null].filter(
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
        // Ordinary charges only add reserved purchases. A minimum paid out
        // of old debt doesn't depend on them. Transfers can add old debt too.
        ...(!targetId && {reserveApplied: {gt: 0}}),
        id: {not: payment.id},
        postedAt: {gte: payment.postedAt},
      },
      select: {id: true},
    }))
  )
    reject('Undo the later card settlement first in Cards or Bills.');
  if (targetId) {
    if (payment.cardId !== targetId || resolved.id === targetId) reject('Invalid card payment');
    await tx.card.update({
      where: {id: targetId, userId},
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
    const reserve = targetId ? Number(payment.reserveApplied) : amount;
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
  if (billId) await tx.bill.update({where: {id: billId}, data: {paid: false, paymentId: null}});
  await tx.txn.delete({where: {id: payment.id}});
  if (targetId) await syncCardBill(tx, userId, targetId);
}
