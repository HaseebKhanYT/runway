import {categoryFor, checkName, lockProfile, reject} from '../services/ledger';
import {zValidator} from '@hono/zod-validator';
import {categoryUpsertSchema} from '@runway/shared';
import {Hono} from 'hono';
import {prisma} from '../lib/db';
import {loadState} from '../services/app-state';

export const categoriesRoutes = new Hono();

categoriesRoutes.post('/categories', zValidator('json', categoryUpsertSchema), async (c) => {
  const userId = c.get('userId');
  const body = c.req.valid('json');
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await checkName(tx, userId, body.name);
    const max = await tx.category.aggregate({where: {userId}, _max: {sortOrder: true}});
    await tx.category.create({data: {userId, ...body, sortOrder: (max._max.sortOrder ?? -1) + 1}});
  });
  return c.json(await loadState(userId));
});

categoriesRoutes.patch(
  '/categories/:id',
  zValidator('json', categoryUpsertSchema.partial()),
  async (c) => {
    const userId = c.get('userId');
    const data = c.req.valid('json');
    await prisma.$transaction(async (tx) => {
      await lockProfile(tx, userId);
      const cat = await categoryFor(tx, userId, c.req.param('id'));
      if (cat.locked && data.name !== undefined && data.name !== cat.name)
        reject('Uncategorized is locked');
      if (!cat.locked && data.name) await checkName(tx, userId, data.name, cat.id);
      await tx.category.update({where: {id: cat.id}, data});
    });
    return c.json(await loadState(userId));
  },
);

categoriesRoutes.delete('/categories/:id', async (c) => {
  const userId = c.get('userId');
  const cat = await prisma.category.findFirst({where: {id: c.req.param('id'), userId}});
  if (!cat) return c.json({error: 'Not found'}, 404);
  if (cat.locked) return c.json({error: 'Uncategorized is locked'}, 400);
  await prisma.$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const fallback = await categoryFor(tx, userId);
    const where = {userId, categoryId: cat.id};
    await tx.txn.updateMany({where, data: {categoryId: fallback.id, cat: fallback.name}});
    await tx.bill.updateMany({where, data: {categoryId: fallback.id}});
    await tx.category.delete({where: {id: cat.id}});
  });
  return c.json(await loadState(userId));
});
