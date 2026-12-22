import type {Bill} from '@prisma/client';
import {cardPaymentSplit, round2} from '@runway/shared';
import {prisma, type PrismaTx} from '../lib/db';
import {cardMathFields, cyclePayments, syncCardBill} from './card-bill-sync';
import {lockProfile} from './ledger';
import {adjustCashSource, resolveSource} from './payment-source';

export async function logCardPayment(
  userId: string,
  cardId: string,
  amount: number,
  source: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const {cycleIndex} = await lockProfile(tx, userId);
    const bill = await tx.bill.findFirst({where: {userId, cardId}});
    await settleCard(tx, userId, cycleIndex, cardId, amount, source, bill);
  });
}

/** Both entry points settle the same occurrence under the profile lock. */
export async function settleCard(
  tx: PrismaTx,
  userId: string,
  cycleIndex: number,
  cardId: string,
  amount: number,
  source: string,
  bill: Bill | null,
) {
  if (bill?.paid || source === cardId) return;
  const card = await tx.card.findFirst({where: {id: cardId, userId}});
  if (!card) return;
  const applied = Math.min(round2(amount), Number(card.balance));
  if (applied <= 0) return;
  const resolved = await resolveSource(tx, userId, source);
  const sourceId = resolved.id ?? 'checking';
  const reserveApplied = Math.min(applied, Number(card.purchaseReserve));
  const {paid, months} = await cyclePayments(tx, userId, cardId, cycleIndex);
  const fields = cardMathFields(card);
  const basis = {
    ...fields,
    balance: round2(fields.balance + paid),
    planMonthsLeft: fields.planMonthsLeft + months,
  };
  const installments = Math.max(
    0,
    cardPaymentSplit(basis, round2(paid + applied)).installments - months,
  );
  await tx.card.update({
    where: {id: cardId},
    data: {
      balance: {decrement: applied},
      purchaseReserve: {decrement: reserveApplied},
      planMonthsLeft: {decrement: installments},
      balanceUpdatedAt: new Date(),
    },
  });
  if (resolved.kind === 'card' && resolved.id) {
    // A transfer moves the earmark, not another purchase of the entire debt.
    await tx.card.update({
      where: {id: resolved.id},
      data: {
        balance: {increment: applied},
        purchaseReserve: {increment: reserveApplied},
        balanceUpdatedAt: new Date(),
      },
    });
    await syncCardBill(tx, userId, resolved.id);
  } else await adjustCashSource(tx, userId, resolved, -applied);
  const payment = await tx.txn.create({
    data: {
      userId,
      cycleIndex,
      kind: 'settlement',
      label: `${card.name} payment`,
      amount: -applied,
      cat: 'Debt',
      postedAt: new Date(),
      src: resolved.label,
      sourceId,
      cardId,
      billId: bill?.id,
      reserveApplied,
      installments,
    },
  });
  if (bill && applied >= Math.min(Number(bill.amount), Number(card.balance))) {
    await tx.bill.update({
      where: {id: bill.id},
      data: {paid: true, payFrom: sourceId, paymentId: payment.id},
    });
  }
  await syncCardBill(tx, userId, cardId);
}
