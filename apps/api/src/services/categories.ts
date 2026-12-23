import type {z} from 'zod';
import {prisma} from '../lib/db';
import type {categoryUpsertSchema, txnCategoryPatchSchema} from '@runway/shared';
import type {Prisma} from '@prisma/client';
import type {PrismaTx} from '../lib/db';
import {categoryFor, checkName, lockProfile, reject} from './ledger';

// A purged posting still moves for accounting, but must never regain text.
async function move(tx: PrismaTx, where: Prisma.TxnWhereInput, target: {id: string; name: string}) {
  await tx.txn.updateMany({where: {...where, purged: false}, data: {cat: target.name}});
  await tx.txn.updateMany({where, data: {categoryId: target.id, needsReview: false}});
}

export async function createCategory(userId: string, body: z.infer<typeof categoryUpsertSchema>) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await checkName(tx, userId, body.name);
    const max = await tx.category.aggregate({where: {userId}, _max: {sortOrder: true}});
    await tx.category.create({data: {userId, ...body, sortOrder: (max._max.sortOrder ?? -1) + 1}});
  });
}

export async function updateCategory(
  userId: string,
  id: string,
  data: Partial<z.infer<typeof categoryUpsertSchema>>,
) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const cat = await categoryFor(tx, userId, id);
    if (cat.locked && data.name !== undefined && data.name !== cat.name)
      reject('Uncategorized is locked');
    if (!cat.locked && data.name) await checkName(tx, userId, data.name, cat.id);
    await tx.category.update({where: {id: cat.id}, data});
  });
}

export async function deleteCategory(userId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const cat = await tx.category.findFirst({where: {userId, id}});
    if (!cat) return 'missing';
    if (cat.locked) return 'locked';
    const fallback = await categoryFor(tx, userId);
    const where = {userId, categoryId: cat.id};
    await move(tx, where, fallback);
    await tx.bill.updateMany({where, data: {categoryId: fallback.id}});
    await tx.category.delete({where: {id: cat.id}});
  });
}

export async function refile(
  userId: string,
  id: string,
  {categoryId, category}: z.infer<typeof txnCategoryPatchSchema>,
) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const row = await tx.txn.findFirst({
      where: {userId, id, deletedAt: null, purged: false},
    });
    if (!row || !['expense', 'bill', 'legacy'].includes(row.kind) || Number(row.amount) >= 0)
      reject('Not an editable expense');
    const target = await categoryFor(tx, userId, categoryId, category);
    await move(tx, {userId, OR: [{id: row.id}, {originalId: row.id}]}, target);
    if (row.kind === 'legacy') await tx.txn.update({where: {id: row.id}, data: {kind: 'expense'}});
  });
}
