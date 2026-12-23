import {lockProfile} from './ledger';
import type {Prisma} from '@prisma/client';
import {demoData} from '@runway/shared';
import {prisma} from '../lib/db';
import {parseIsoDateUtc} from '../lib/dates';

/** Reset to the design's demo dataset (Settings → Reset app data). */
export async function resetToDemoData(userId: string): Promise<void> {
  const today = new Date();
  const demo = demoData(today);
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await tx.bill.deleteMany({where: {userId}});
    await tx.category.deleteMany({where: {userId}});
    await tx.card.deleteMany({where: {userId}});
    await tx.goal.deleteMany({where: {userId}});
    await tx.txn.deleteMany({where: {userId}});
    await tx.account.deleteMany({where: {userId}});

    await tx.profile.update({
      where: {userId},
      data: {
        cycleStart: new Date(demo.txns[demo.txns.length - 1].postedAt),
        cycleIndex: 0,
        cycleFraction: 1,
        cadence: demo.profile.cadence,
        nextPay: demo.profile.nextPay ? parseIsoDateUtc(demo.profile.nextPay) : null,
        payAmount: demo.profile.payAmount,
        primaryName: demo.profile.primaryName,
        primaryBalance: demo.profile.primaryBalance,
        onboardedAt: new Date(),
      },
    });

    const cardIdMap = new Map<string, string>();
    for (const card of demo.cards) {
      const created = await tx.card.create({
        data: {
          userId,
          name: card.name,
          apr: card.apr,
          limit: card.limit,
          balance: card.balance,
          dueDay: card.dueDay,
          minPay: card.minPay,
          payInFull: card.payInFull,
          rewards: card.rewards as unknown as Prisma.InputJsonValue,
          promoRate: card.promoRate,
          promoEnd: card.promoEnd ? parseIsoDateUtc(card.promoEnd) : null,
          balanceUpdatedAt: new Date(card.balanceUpdatedAt),
        },
      });
      cardIdMap.set(card.id, created.id);
    }
    const paidBills = new Map<string, string>();
    for (const bill of demo.bills) {
      const created = await tx.bill.create({
        data: {
          userId,
          name: bill.name,
          amount: bill.amount,
          kind: bill.kind,
          dueDate: parseIsoDateUtc(bill.dueDate),
          cycle: bill.cycle,
          paid: bill.paid,
          cardId: bill.cardId ? (cardIdMap.get(bill.cardId) ?? null) : null,
        },
      });
      if (bill.paid) paidBills.set(bill.name, created.id);
    }
    const catIds = new Map<string, string>();
    for (const cat of demo.cats) {
      const created = await tx.category.create({
        data: {
          userId,
          name: cat.name,
          budget: cat.budget,

          color: cat.color,
          locked: cat.locked,
          sortOrder: cat.sortOrder,
        },
      });
      catIds.set(cat.name, created.id);
    }
    for (const txn of demo.txns) {
      const kind = catIds.has(txn.cat)
        ? 'expense'
        : ['Subscription', 'Bills'].includes(txn.cat)
          ? 'bill'
          : txn.cat === 'Debt'
            ? 'settlement'
            : 'other';
      const billId = kind === 'bill' ? paidBills.get(txn.label) : undefined;
      const posting = await tx.txn.create({
        data: {
          userId,
          billId,
          label: txn.label,
          kind,
          sourceId: 'checking',
          categoryId: kind === 'bill' ? catIds.get('Uncategorized') : catIds.get(txn.cat),
          amount: txn.amount,
          cat: txn.cat,
          postedAt: new Date(txn.postedAt),
          src: txn.src,
        },
      });
      if (billId) {
        await tx.bill.update({
          where: {id: billId},
          data: {paymentId: posting.id, payFrom: 'checking'},
        });
      }
    }
    for (const goal of demo.goals) {
      await tx.goal.create({
        data: {
          userId,
          name: goal.name,
          target: goal.target,
          saved: goal.saved,
          per: goal.per,
          note: goal.note,
          due: goal.due ? parseIsoDateUtc(goal.due) : null,
          behind: goal.behind,
        },
      });
    }
  });
}
