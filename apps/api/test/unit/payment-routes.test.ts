import {it, expect, vi} from 'vitest';
import {Hono} from 'hono';
import {billsRoutes} from '../../src/routes/bills';
import {cardsRoutes} from '../../src/routes/cards';

const tx = vi.hoisted(() => ({
  bill: {create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn()},
  card: {findFirst: vi.fn(), update: vi.fn()},
}));
const ledger = vi.hoisted(() => ({lockProfile: vi.fn(), categoryFor: vi.fn()}));
vi.mock('../../src/lib/db', () => ({
  prisma: {...tx, $transaction: (fn: (db: typeof tx) => unknown) => fn(tx)},
}));
vi.mock('../../src/services/ledger', () => ledger);
vi.mock('../../src/services/app-state', () => ({loadState: async () => ({})}));
vi.mock('../../src/services/card-bill-sync', () => ({syncCardBill: vi.fn()}));
const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId', 'u');
  await next();
});
app.route('/', billsRoutes).route('/', cardsRoutes);
function request(method: string, url: string, data: object) {
  return app.request(url, {
    method,
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(data),
  });
}

it('validates bill defaults against the locked owner, and allows clearing them', async () => {
  ledger.categoryFor.mockResolvedValue({id: 'music'});
  await request('POST', '/bills', {
    name: 'Radio',
    amount: 10,
    kind: 'subscription',
    dueDay: 4,
    categoryId: 'music',
  });
  expect(ledger.lockProfile).toHaveBeenCalledWith(tx, 'u');
  expect(ledger.categoryFor).toHaveBeenCalledWith(tx, 'u', 'music');
  expect(tx.bill.create).toHaveBeenCalledWith({
    data: expect.objectContaining({categoryId: 'music'}),
  });
  ledger.categoryFor.mockResolvedValue({id: 'fallback'});
  await request('PATCH', '/bills/b', {name: 'Radio Plus'});
  expect(tx.bill.updateMany.mock.calls.at(-1)?.[0].data).not.toHaveProperty('categoryId');
  await request('POST', '/bills', {name: 'Music', amount: 40, kind: 'subscription', dueDay: 4});
  expect(tx.bill.create.mock.calls.at(-1)?.[0].data.categoryId).toBe('fallback');
  await request('PATCH', '/bills/b', {categoryId: null});
  expect(tx.bill.updateMany).toHaveBeenCalledWith({
    where: {id: 'b', userId: 'u', cardId: null},
    data: {categoryId: 'fallback'},
  });
});

it('caps the earmark after a statement correction', async () => {
  tx.card.findFirst.mockResolvedValue({id: 'c', purchaseReserve: 100});
  await request('PATCH', '/cards/c', {balance: 20, extraPay: 15});
  expect(tx.card.update).toHaveBeenCalledWith({
    where: {id: 'c'},
    data: expect.objectContaining({balance: 20, purchaseReserve: 20, extraPay: 15}),
  });
});
