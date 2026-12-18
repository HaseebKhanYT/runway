import {prisma} from '../lib/db';
import {adjustCashSource, resolveSource} from './payment-source';

/**
 * Manual "+ Set aside now" on a goal — cash sources only. The amount is
 * clamped to what the goal still needs, matching the payday and
 * income-to-goal paths, so `saved` never overshoots `target`.
 */
export async function setAsideForGoal(
  userId: string,
  goalId: string,
  amount: number,
  source: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const goal = await tx.goal.findFirst({where: {id: goalId, userId}});
    if (!goal) return;
    const resolved = await resolveSource(tx, userId, source);
    if (resolved.kind === 'card') return; // set-asides come from cash only
    const applied = Math.min(amount, Number(goal.target) - Number(goal.saved));
    if (applied <= 0) return; // already fully funded — nothing to move
    await adjustCashSource(tx, userId, resolved, -applied);
    await tx.goal.update({where: {id: goal.id}, data: {saved: {increment: applied}}});
    await tx.txn.create({
      data: {
        userId,
        label: `Set aside → ${goal.name}`,
        amount: -applied,
        cat: 'Goals',
        postedAt: new Date(),
        src: resolved.label,
      },
    });
  });
}
