import {zValidator} from '@hono/zod-validator';
import {categoryUpsertSchema} from '@runway/shared';
import {Hono} from 'hono';
import {createCategory, updateCategory, deleteCategory} from '../services/categories';
import {loadState} from '../services/app-state';

export const categoriesRoutes = new Hono();

categoriesRoutes.post('/categories', zValidator('json', categoryUpsertSchema), async (c) => {
  const userId = c.get('userId');
  await createCategory(userId, c.req.valid('json'));
  return c.json(await loadState(userId));
});

categoriesRoutes.patch(
  '/categories/:id',
  zValidator('json', categoryUpsertSchema.partial()),
  async (c) => {
    const userId = c.get('userId');
    await updateCategory(userId, c.req.param('id'), c.req.valid('json'));
    return c.json(await loadState(userId));
  },
);

categoriesRoutes.delete('/categories/:id', async (c) => {
  const userId = c.get('userId');
  const result = await deleteCategory(userId, c.req.param('id'));
  if (result === 'missing') return c.json({error: 'Not found'}, 404);
  if (result === 'locked') return c.json({error: 'Uncategorized is locked'}, 400);
  return c.json(await loadState(userId));
});
