import type {z} from 'zod';
import {prisma} from '../lib/db';
import type {billCreateSchema, billPatchSchema} from '@runway/shared';
import {nextDueDate} from '../lib/dates';
import {categoryFor, lockProfile} from './ledger';

export async function createBill(userId: string, body: z.infer<typeof billCreateSchema>) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const category = await categoryFor(tx, userId, body.categoryId);
    await tx.bill.create({
      data: {
        userId,
        categoryId: category.id,
        name: body.name,
        amount: body.amount,
        kind: body.kind,
        cycle: body.cycle,
        dueDate: nextDueDate(body.dueDay, new Date()),
        payFrom: body.payFrom ?? null,
      },
    });
  });
}

export async function updateBill(
  userId: string,
  id: string,
  {dueDay, ...rest}: z.infer<typeof billPatchSchema>,
) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    if (rest.categoryId !== undefined)
      rest.categoryId = (await categoryFor(tx, userId, rest.categoryId)).id;
    await tx.bill.updateMany({
      where: {id, userId, cardId: null},
      data: {
        ...rest,
        ...(dueDay !== undefined ? {dueDate: nextDueDate(dueDay, new Date())} : {}),
      },
    });
  });
}

export async function deleteBill(userId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await tx.bill.deleteMany({where: {id, userId, cardId: null}});
  });
}
