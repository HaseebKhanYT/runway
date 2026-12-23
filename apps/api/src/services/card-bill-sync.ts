import type {Card as CardRow} from '@prisma/client';
import {cardPaymentDue, round2, type CardPaymentFields} from '@runway/shared';
import type {PrismaTx} from '../lib/db';
import {nextDueDate} from '../lib/dates';

/**
 * The subset of a card row the shared card math reads, as plain numbers.
 * Exported so every caller converts a Decimal the same way rather than
 * spelling the mapping out again.
 */
export function cardMathFields(card: CardRow): CardPaymentFields {
  return {
    balance: Number(card.balance),
    planInstallment: Number(card.planInstallment),
    planMonthsLeft: card.planMonthsLeft,
    payInFull: card.payInFull,
    minPay: card.minPay == null ? null : Number(card.minPay),
  };
}

/** Reconstruct the pre-payment basis so sync never subtracts a partial twice. */
export async function cyclePayments(
  db: PrismaTx,
  userId: string,
  cardId: string,
  cycleIndex: number,
) {
  const payments = await db.txn.findMany({
    where: {userId, cardId, cycleIndex, kind: 'settlement'},
    select: {amount: true, installments: true, reserveApplied: true},
  });
  return {
    paid: round2(payments.reduce((sum, p) => sum - Number(p.amount), 0)),
    reserveApplied: round2(payments.reduce((sum, p) => sum + Number(p.reserveApplied), 0)),
    months: payments.reduce((sum, p) => sum + p.installments, 0),
  };
}

/**
 * The single choke point (catalog §2.2): keeps each card's "{card} payment"
 * debt bill in step with its due day and with the live balance, no matter
 * which code path moved it. What the bill asks for is `cardPaymentDue` —
 * one installment of any term plan, plus the card's own rule on the rest.
 */
export async function syncCardBill(db: PrismaTx, userId: string, cardId: string): Promise<void> {
  const card = await db.card.findFirst({where: {id: cardId, userId}});
  const existing = await db.bill.findFirst({where: {userId, cardId}});
  if (!card) {
    if (existing) await db.bill.delete({where: {id: existing.id}});
    return;
  }
  if (card.dueDay == null) {
    if (existing) await db.bill.delete({where: {id: existing.id}});
    return;
  }

  const fields = cardMathFields(card);
  if (existing?.paid) {
    await db.bill.update({
      where: {id: existing.id},
      data: {name: `${card.name} payment`, dueDate: nextDueDate(card.dueDay, new Date())},
    });
    return;
  }
  const {cycleIndex} = await db.profile.findUniqueOrThrow({where: {userId}});
  const {paid, months} = await cyclePayments(db, userId, cardId, cycleIndex);
  const basis = {
    ...fields,
    balance: round2(fields.balance + paid),
    planMonthsLeft: fields.planMonthsLeft + months,
  };
  const amount = Math.max(0, Math.min(fields.balance, round2(cardPaymentDue(basis, null) - paid)));

  const dueDate = nextDueDate(card.dueDay, new Date());
  if (existing) {
    await db.bill.update({
      where: {id: existing.id},
      data: {
        name: `${card.name} payment`,
        dueDate,
        amount,
      },
    });
  } else {
    await db.bill.create({
      data: {
        userId,
        name: `${card.name} payment`,
        amount,
        kind: 'debt',
        dueDate,
        cardId: card.id,
        payFrom: 'checking',
      },
    });
  }
}
