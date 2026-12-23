import {categoryFor, lockProfile, nameKey, reject} from './ledger';
import type {expenseCreateSchema} from '@runway/shared';
import type {z} from 'zod';
import {prisma} from '../lib/db';
import {syncCardBill} from './card-bill-sync';
import {adjustCashSource, resolveSource} from './payment-source';

type ExpenseInput = z.infer<typeof expenseCreateSchema>;

/** Add expense / money in (catalog §2.2). */
export async function logExpense(userId: string, body: ExpenseInput): Promise<void> {
  const today = new Date();
  await prisma.$transaction(async (tx) => {
    const profile = await lockProfile(tx, userId);
    if (body.kind === 'expense') {
      if (body.requestId) {
        const prior = await tx.txn.findFirst({where: {userId, requestId: body.requestId}});
        if (prior) {
          if (
            prior.kind !== 'expense' ||
            Number(prior.amount) !== -body.amount ||
            prior.sourceId !== body.source ||
            prior.label !== (body.note?.trim() || prior.cat) ||
            (body.categoryId
              ? body.categoryId !== prior.categoryId
              : nameKey(body.category) !== nameKey(prior.cat))
          )
            reject('Request already used');
          return;
        }
      }
      const cat = await categoryFor(tx, userId, body.categoryId, body.category);
      const resolved = await resolveSource(tx, userId, body.source);
      if (body.source !== 'checking' && !resolved.id) reject('Select an existing source');
      if (resolved.kind === 'card' && resolved.id) {
        // Card spend: the card balance rises; cash is untouched.
        await tx.card.update({
          where: {id: resolved.id},
          data: {
            purchaseReserve: {increment: body.amount},
            balance: {increment: body.amount},
            balanceUpdatedAt: new Date(),
          },
        });
        await syncCardBill(tx, userId, resolved.id);
      } else {
        await adjustCashSource(tx, userId, resolved, -body.amount);
      }
      await tx.txn.create({
        data: {
          userId,
          label: body.note?.trim() || cat?.name || 'Expense',
          amount: -body.amount,
          cat: cat?.name ?? 'Uncategorized',
          postedAt: today,
          kind: 'expense',
          categoryId: cat.id,
          cycleIndex: profile.cycleIndex,
          sourceId: body.source,
          requestId: body.requestId,
          src: resolved.label,
          cardId: resolved.kind === 'card' ? resolved.id : null,
        },
      });
    } else {
      await tx.profile.update({
        where: {userId},
        data: {primaryBalance: {increment: body.amount}},
      });
      await tx.txn.create({
        data: {
          userId,
          label: body.note?.trim() || body.incomeKind,
          amount: body.amount,
          cat: 'Income',
          postedAt: today,
          src: profile.primaryName,
          sourceId: 'checking',
          cycleIndex: profile.cycleIndex,
        },
      });
      if (body.goalId) {
        const goal = await tx.goal.findFirst({where: {id: body.goalId, userId}});
        if (goal) {
          const applied = Math.min(body.amount, Number(goal.target) - Number(goal.saved));
          if (applied > 0) {
            await tx.profile.update({
              where: {userId},
              data: {primaryBalance: {decrement: applied}},
            });
            await tx.goal.update({where: {id: goal.id}, data: {saved: {increment: applied}}});
            await tx.txn.create({
              data: {
                userId,
                label: `Set aside → ${goal.name}`,
                amount: -applied,
                cat: 'Goals',
                postedAt: today,
                src: profile.primaryName,
                sourceId: 'checking',
                cycleIndex: profile.cycleIndex,
              },
            });
          }
        }
      }
    }
  });
}
