import type {Prisma} from '@prisma/client';
import {z} from 'zod';
import {prisma, type PrismaTx} from '../lib/db';
import {spendKinds, txnSerializer} from './app-state';

const cursor = z
  .string()
  .max(256)
  .transform((s, ctx) => {
    const [date, id, ...extra] = s.split('|');
    if (
      !id ||
      extra.length ||
      !z.string().datetime().safeParse(date).success ||
      !Number.isFinite(Date.parse(date))
    ) {
      ctx.addIssue({code: 'custom', message: 'Invalid history cursor'});
      return z.NEVER;
    }
    return {postedAt: new Date(date), id};
  });
export const historyQuery = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  categoryId: z.string().min(1).max(128).optional(),
  cycle: z.literal('current').optional(),
  trash: z.literal('1').optional(),
  q: z.string().trim().max(200).optional(),
  filter: z
    .enum(['All', 'Money in', 'Spending', 'Bills & subs', 'Goals', 'Refunds', 'Needs review'])
    .default('All'),
});

function filterWhere(filter: z.infer<typeof historyQuery>['filter']): Prisma.TxnWhereInput {
  switch (filter) {
    case 'All':
      return {};
    case 'Spending':
      return {kind: {in: ['expense', 'bill']}, amount: {lt: 0}};
    case 'Money in':
      return {amount: {gt: 0}};
    case 'Bills & subs':
      return {OR: [{kind: 'bill'}, {kind: 'legacy', cat: {in: ['Bills', 'Subscription', 'Debt']}}]};
    case 'Goals':
      return {kind: {in: ['other', 'legacy']}, cat: 'Goals'};
    case 'Refunds':
      return {kind: 'refund'};
    case 'Needs review':
      return {needsReview: true};
  }
}

// This window is deliberately independent of cycle, search, and list pagination.
async function headline(db: PrismaTx, userId: string, today: Date) {
  const days = 14;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const sum = async (amount: {gt: number} | {lt: number}) => {
    const result = await db.txn.aggregate({
      where: {userId, purged: false, deletedAt: null, postedAt: {gte: start, lt: end}, amount},
      _sum: {amount: true},
    });
    return Number(result._sum.amount);
  };
  const [moneyIn, out] = await Promise.all([sum({gt: 0}), sum({lt: 0})]);
  return {moneyIn, moneyOut: -out || 0, net: Math.round((moneyIn + out) * 100) / 100, days};
}

export async function loadHistory(
  userId: string,
  input: z.infer<typeof historyQuery>,
  db?: PrismaTx,
) {
  if (db) return historySnapshot(userId, input, db);
  return prisma.$transaction((tx) => historySnapshot(userId, input, tx), {
    isolationLevel: 'RepeatableRead',
  });
}
async function historySnapshot(userId: string, input: z.infer<typeof historyQuery>, db: PrismaTx) {
  const today = new Date();
  const {cursor, categoryId, cycle, trash, q, limit, filter} = input;
  const profile = await db.profile.findUniqueOrThrow({
    where: {userId},
    select: {cycleIndex: true, primaryName: true},
  });
  const where: Prisma.TxnWhereInput = {
    userId,
    purged: false,
    deletedAt: trash ? {not: null} : null,
    ...(categoryId || cycle ? {cycleIndex: profile.cycleIndex} : {}),
    ...(categoryId ? {categoryId, kind: {in: spendKinds}} : {}),
    AND: [filterWhere(filter)],
    ...(q ? {label: {contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive'}} : {}),
    // The anchor need not still exist (trash, purge, or refile between pages).
    ...(cursor
      ? {OR: [{postedAt: {lt: cursor.postedAt}}, {postedAt: cursor.postedAt, id: {lt: cursor.id}}]}
      : {}),
  };
  const labels = {where: {userId}, select: {id: true, name: true}};
  const [rows, cats, accounts, cards, totals] = await Promise.all([
    db.txn.findMany({where, orderBy: [{postedAt: 'desc'}, {id: 'desc'}], take: limit + 1}),
    db.category.findMany(labels),
    db.account.findMany(labels),
    db.card.findMany(labels),
    !cursor && !trash ? headline(db, userId, today) : null,
  ]);
  const txns = rows.slice(0, limit).map(txnSerializer({profile, cats, accounts, cards}, today));
  const last = txns[txns.length - 1];
  return {txns, totals, nextCursor: rows.length > limit ? `${last.postedAt}|${last.id}` : null};
}
