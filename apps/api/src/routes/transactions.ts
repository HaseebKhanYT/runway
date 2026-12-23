import {refile} from '../services/categories';
import {refund} from '../services/refund';
import {zValidator} from '@hono/zod-validator';
import {refundSchema, txnCategoryPatchSchema} from '@runway/shared';
import {Hono} from 'hono';
import {prisma} from '../lib/db';
import {loadState} from '../services/app-state';

export const transactionsRoutes = new Hono();

// Soft delete — "record only": balances are deliberately left alone (catalog §2.2).
transactionsRoutes.delete('/transactions/:id', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    where: {id: c.req.param('id'), userId, purged: false},
    data: {deletedAt: new Date()},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.post('/transactions/:id/restore', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    where: {id: c.req.param('id'), userId, purged: false},
    data: {deletedAt: null},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.delete('/transactions/:id/purge', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    data: {purged: true, label: '', cat: '', src: null, plaidTransactionId: null},
    where: {id: c.req.param('id'), userId, deletedAt: {not: null}},
  });
  return c.json(await loadState(userId));
});

transactionsRoutes.post('/transactions/trash/clear', async (c) => {
  const userId = c.get('userId');
  await prisma.txn.updateMany({
    data: {purged: true, label: '', cat: '', src: null, plaidTransactionId: null},
    where: {userId, deletedAt: {not: null}},
  });
  return c.json(await loadState(userId));
});

// Recategorize a spending txn: moves the spent amount between categories.
transactionsRoutes.patch(
  '/transactions/:id/category',
  zValidator('json', txnCategoryPatchSchema),
  async (c) => {
    const userId = c.get('userId');
    await refile(userId, c.req.param('id'), c.req.valid('json'));
    return c.json(await loadState(userId));
  },
);
// A refund moves money. Record-only trash never does. Keep the original
// cycle on the credit so a late return does not enlarge this cycle's plan.
transactionsRoutes.post('/transactions/:id/refund', zValidator('json', refundSchema), async (c) => {
  const userId = c.get('userId');
  await refund(userId, c.req.param('id'), c.req.valid('json'));
  return c.json(await loadState(userId));
});
