import {computeRunway, toIsoDate, type AppState} from '@runway/shared';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {app} from '../src/app';
import {prisma} from '../src/lib/db';

process.env.DEV_AUTH_BYPASS = '1';

const USER = `ledger-user-${Date.now()}`;

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<{status: number; state: AppState}> {
  const res = await app.request(path, {
    method,
    headers: {
      'x-dev-user': USER,
      ...(body !== undefined ? {'content-type': 'application/json'} : {}),
    },
    ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
  });
  const json = (await res.json()) as AppState;
  return {status: res.status, state: json};
}

async function wipeUser(): Promise<void> {
  await prisma.txn.deleteMany({where: {userId: USER}});
  await prisma.bill.deleteMany({where: {userId: USER}});
  await prisma.category.deleteMany({where: {userId: USER}});
  await prisma.goal.deleteMany({where: {userId: USER}});
  await prisma.card.deleteMany({where: {userId: USER}});
  await prisma.account.deleteMany({where: {userId: USER}});
  await prisma.profile.deleteMany({where: {userId: USER}});
}

beforeAll(async () => {
  await wipeUser();
  await call('GET', '/me/state');
});

afterAll(async () => {
  await wipeUser();
  await prisma.$disconnect();
});

it('keeps the category and source after renames and counts one retried expense', async () => {
  const {state} = await call('POST', '/reset-demo');
  const cat = state.cats.find((c) => c.name === 'Eating out')!;
  const body = {
    kind: 'expense',
    amount: 25,
    source: 'checking',
    categoryId: cat.id,
    category: cat.name,
    requestId: 'repeat-1',
    note: 'tracked',
  };
  await Promise.all([call('POST', '/expenses', body), call('POST', '/expenses', body)]);
  const after = (await call('PATCH', `/categories/${cat.id}`, {name: 'Restaurants'})).state;
  expect(after.txns.filter((t) => t.label === 'tracked')).toHaveLength(1);
  expect(after.txns.find((t) => t.label === 'tracked')?.cat).toBe('Restaurants');
  expect(after.cats.find((c) => c.id === cat.id)?.spent).toBe(cat.spent + 25);
  expect(after.profile.primaryBalance).toBe(state.profile.primaryBalance - 25);
});
it('rejects duplicate names and foreign IDs; reassigns trashed records on category deletion', async () => {
  const {state} = await call('POST', '/reset-demo');
  const food = state.cats.find((c) => c.name === 'Eating out')!;
  const coffee = state.txns.find((t) => t.label === 'Coffee')!;
  expect(
    (await call('POST', '/categories', {name: ' eating OUT ', budget: 20, color: '#222222'}))
      .status,
  ).toBe(409);
  expect(
    (await call('PATCH', `/transactions/${coffee.id}/category`, {categoryId: 'missing'})).status,
  ).toBe(409);
  await call('DELETE', `/transactions/${coffee.id}`);
  await call('DELETE', `/categories/${food.id}`);
  const {state: after} = await call('POST', `/transactions/${coffee.id}/restore`);
  expect(after.txns.find((t) => t.id === coffee.id)?.categoryId).toBe(
    after.cats.find((c) => c.locked)?.id,
  );
  expect(after.profile.primaryBalance).toBe(state.profile.primaryBalance);
});
it('refunds exactly once and retains spend across record-only purge', async () => {
  const {state} = await call('POST', '/reset-demo');
  const food = state.cats.find((c) => c.name === 'Eating out')!;
  const coffee = state.txns.find((t) => t.label === 'Coffee')!;
  const path = `/transactions/${coffee.id}`;
  const refund = {amount: 2, requestId: 'coffee-return'};
  await Promise.all([
    call('POST', path + '/refund', refund),
    call('POST', path + '/refund', refund),
  ]);
  await call('DELETE', path);
  await call('DELETE', path + '/purge');
  const {state: after} = await call('POST', path + '/restore');
  expect(after.profile.primaryBalance).toBe(state.profile.primaryBalance + 2);
  expect(after.txns.some((t) => t.id === coffee.id)).toBe(false);
  expect(after.cats.find((c) => c.id === food.id)?.spent).toBeCloseTo(food.spent - 2);
});
it('rotates once per confirmed paycheck and retains history on a late refund', async () => {
  const {state} = await call('POST', '/reset-demo');
  const coffee = state.txns.find((t) => t.label === 'Coffee')!;
  const body = {expectedCycle: state.profile.cycleIndex, amount: 500};
  await Promise.all([call('POST', '/payday/confirm', body), call('POST', '/payday/confirm', body)]);
  const {state: after} = await call('POST', `/transactions/${coffee.id}/refund`, {
    amount: 1,
    requestId: 'late',
  });
  expect(after.profile.cycleIndex).toBe(1);
  expect(after.txns.filter((t) => t.label === 'Paycheck' && t.amount === 500)).toHaveLength(1);
  expect(after.cats.every((c) => c.spent === 0)).toBe(true);
});
it('serializes setup and prorates the first window once', async () => {
  const body = {
    balance: 500,
    pay: 1000,
    cadence: 'biweekly',
    nextPay: toIsoDate(new Date(), 7),
    bills: [],
    cards: [],
    cats: [{name: 'Food', budget: 100}],
  };
  await Promise.all([
    call('POST', '/onboarding/complete', body),
    call('POST', '/onboarding/complete', body),
  ]);
  const {state} = await call('GET', '/me/state');
  expect(state.cats).toHaveLength(2);
  expect(state.profile.cycleFraction).toBe(0.5);
  expect(
    (
      await call('POST', '/onboarding/complete', {
        ...body,
        cats: [...body.cats, {name: ' food ', budget: 5}],
      })
    ).status,
  ).toBe(400);
});
it('reconciles bill on a card, repayment and undo against a linked monthly plan', async () => {
  const today = new Date();
  const setup = {
    balance: 500,
    pay: 4000,
    cadence: 'monthly',
    nextPay: toIsoDate(today, 30),
    bills: [],
    cards: [],
    cats: [{name: 'Streaming', budget: 120}],
  };
  const {state} = await call('POST', '/onboarding/complete', setup);
  const categoryId = state.cats[0].id;
  const card = (
    await call('POST', '/cards', {
      name: 'Credit',
      limit: 5000,
      apr: 20,
      balance: 0,
      payInFull: true,
      dueDay: today.getUTCDate(),
    })
  ).state.cards[0];
  const before = (
    await call('POST', '/bills', {
      name: 'Stream',
      categoryId,
      amount: 120,
      kind: 'subscription',
      dueDay: today.getUTCDate(),
    })
  ).state;
  const bill = before.bills.find((b) => b.name === 'Stream')!;
  const payment = before.bills.find((b) => b.cardId === card.id)!;
  const pay = (id: string, source: string) => call('POST', `/bills/${id}/pay`, {source});
  const paid = (await pay(bill.id, card.id)).state;
  const settled = (await pay(payment.id, 'checking')).state;
  for (const step of [before, paid, settled]) expect(computeRunway(step, today).safe).toBe(380);
  expect(settled.cats[0].spent).toBe(120);
  const tx = settled.txns.find((t) => t.kind === 'settlement')!;
  expect((await call('PATCH', `/transactions/${tx.id}/category`, {categoryId})).status).toBe(409);
  const undo = async (id: string) => (await call('POST', `/bills/${id}/unpay`)).state;
  expect((await undo(payment.id)).cats[0].spent).toBe(120);
  expect((await undo(bill.id)).cats[0].spent).toBe(0);
});

it('reverses the seeded Spotify payment against checking', async () => {
  const {state} = await call('POST', '/reset-demo');
  const bill = state.bills.find((b) => b.name === 'Spotify')!;
  expect(bill.paid).toBe(true);
  const {state: after} = await call('POST', `/bills/${bill.id}/unpay`);
  expect(after.bills.find((b) => b.id === bill.id)?.paid).toBe(false);
  expect(after.txns.some((t) => t.label === 'Spotify')).toBe(false);
  expect(after.profile.primaryBalance).toBeCloseTo(state.profile.primaryBalance + bill.amount);
});

it('includes goal transfers, loans and advances in current history after rollover', async () => {
  const {state} = await call('POST', '/reset-demo');
  const goal = state.goals[0];
  const card = state.cards[0];
  await prisma.profile.update({where: {userId: USER}, data: {cycleIndex: 1}});
  await call('POST', `/goals/${goal.id}/set-aside`, {amount: 5, source: 'checking'});
  await call('DELETE', `/goals/${goal.id}`);
  await call('POST', '/loans', {who: 'Sam', amount: 10, dueDate: '2030-01-01'});
  await call('POST', '/crunch/lock', {pausedGoalIds: [], cardId: card.id, advance: 20});
  const history = await call('GET', '/history?cycle=current');
  expect(history.state.txns.map((t) => t.label).sort()).toEqual([
    `Advance from ${card.name}`,
    'Loan from Sam',
    `Returned from ${goal.name}`,
    `Set aside → ${goal.name}`,
  ]);
});
