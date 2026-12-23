import {zValidator} from '@hono/zod-validator';
import {billCreateSchema, billPatchSchema, payBillSchema} from '@runway/shared';
import {Hono} from 'hono';
import {createBill, updateBill, deleteBill} from '../services/bills';
import {loadState} from '../services/app-state';
import {payBill, unpayBill} from '../services/pay-bill';

export const billsRoutes = new Hono();

billsRoutes.post('/bills', zValidator('json', billCreateSchema), async (c) => {
  const userId = c.get('userId');
  await createBill(userId, c.req.valid('json'));
  return c.json(await loadState(userId));
});

billsRoutes.patch('/bills/:id', zValidator('json', billPatchSchema), async (c) => {
  const userId = c.get('userId');
  await updateBill(userId, c.req.param('id'), c.req.valid('json'));
  return c.json(await loadState(userId));
});

billsRoutes.delete('/bills/:id', async (c) => {
  const userId = c.get('userId');
  await deleteBill(userId, c.req.param('id'));
  return c.json(await loadState(userId));
});

billsRoutes.post('/bills/:id/pay', zValidator('json', payBillSchema), async (c) => {
  const userId = c.get('userId');
  const {source, categoryId} = c.req.valid('json');
  await payBill(userId, c.req.param('id'), source, categoryId);
  return c.json(await loadState(userId));
});

billsRoutes.post('/bills/:id/unpay', async (c) => {
  const userId = c.get('userId');
  await unpayBill(userId, c.req.param('id'));
  return c.json(await loadState(userId));
});
