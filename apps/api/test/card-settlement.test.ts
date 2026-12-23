import {randomUUID} from 'node:crypto';
import {computeRunway} from '@runway/shared';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {app} from '../src/app';
import {prisma} from '../src/lib/db';
import {loadState} from '../src/services/app-state';
import {syncCardBill} from '../src/services/card-bill-sync';
import {logCardPayment} from '../src/services/log-card-payment';
import {payBill, unpayBill} from '../src/services/pay-bill';

process.env.DEV_AUTH_BYPASS = '1';
let userId: string;
function post(path: string) {
  return app.request(path, {method: 'POST', headers: {'x-dev-user': userId}});
}
beforeEach(async () => {
  userId = randomUUID();
  await prisma.profile.create({
    data: {userId, primaryBalance: 1000, cadence: 'monthly', payAmount: 1000},
  });
});
afterEach(async () => {
  await prisma.txn.deleteMany({where: {userId}});
  await prisma.bill.deleteMany({where: {userId}});
  await prisma.card.deleteMany({where: {userId}});
  await prisma.category.deleteMany({where: {userId}});
  await prisma.profile.delete({where: {userId}});
});
async function card(purchaseReserve = 0, extraPay = 0, planMonthsLeft = 0) {
  const {id} = await prisma.card.create({
    data: {
      userId,
      name: 'Card',
      apr: 10,
      limit: 5000,
      balance: 1000,
      minPay: 100,
      dueDay: new Date().getUTCDate(),
      purchaseReserve,
      extraPay,
      planMonthsLeft,
      planInstallment: 50,
    },
  });
  await syncCardBill(prisma, userId, id);
  const bill = await prisma.bill.findFirstOrThrow({where: {userId, cardId: id}});
  return {id, billId: bill.id};
}
async function runway() {
  return computeRunway(await loadState(userId), new Date());
}

it('accepts manual follow-ups without moving the confirmation link or releasing the reserve twice', async () => {
  const {id, billId} = await card(100, 0, 2);
  await logCardPayment(userId, id, 80, 'checking');
  expect(await runway()).toMatchObject({purchaseReserve: 100, safe: 750});
  await payBill(userId, billId, 'checking');
  const paid = await prisma.bill.findUniqueOrThrow({where: {id: billId}});
  expect(paid.paymentId).toBeTruthy();
  await payBill(userId, billId, 'checking');
  await logCardPayment(userId, id, 60, 'checking');
  expect(await loadState(userId)).toMatchObject({
    profile: {primaryBalance: 790},
    cards: [{balance: 790, purchaseReserve: 40, planMonthsLeft: 1}],
  });
  expect(await prisma.bill.findUnique({where: {id: billId}})).toMatchObject({
    paymentId: paid.paymentId,
  });
  await expect(unpayBill(userId, billId)).rejects.toMatchObject({status: 409});
});

it('counts extra principal outside the preview only in its own cycle', async () => {
  const {id} = await card(0, 100);
  await logCardPayment(userId, id, 200, 'checking');
  await prisma.txn.createMany({
    data: Array.from({length: 21}, () => ({
      userId,
      label: 'later',
      cat: 'other',
      postedAt: new Date(Date.now() + 1000),
      amount: 0,
    })),
  });
  expect(await runway()).toMatchObject({debtPayoff: 0, safe: 800, cycleSurplus: 800});
  await prisma.profile.update({where: {userId}, data: {cycleIndex: {increment: 1}}});
  expect((await runway()).debtPayoff).toBe(100);
});

it('blocks undo after an earmark moves downstream, even with sufficient balance and new reserve', async () => {
  const first = await card(100),
    second = await card(),
    third = await card();
  await logCardPayment(userId, first.id, 200, second.id);
  expect((await loadState(userId)).cards.find((c) => c.id === second.id)?.purchaseReserve).toBe(
    100,
  );
  await logCardPayment(userId, second.id, 200, third.id);
  await prisma.card.update({
    where: {id: second.id},
    data: {balance: {increment: 100}, purchaseReserve: {increment: 100}},
  });
  await expect(unpayBill(userId, first.billId)).rejects.toMatchObject({status: 409});
  await unpayBill(userId, second.billId);
  await unpayBill(userId, first.billId);
  expect(await prisma.txn.count({where: {userId}})).toBe(0);
});

it('serializes a migrated null category only for ordinary bills', async () => {
  await card();
  const category = await prisma.category.create({
    data: {userId, name: 'Uncategorized', locked: true, color: 'red'},
  });
  await prisma.bill.create({
    data: {userId, name: 'TV', kind: 'survival', amount: 40, dueDate: new Date()},
  });
  const {bills} = await loadState(userId);
  expect(bills.find((b) => !b.cardId)?.categoryId).toBe(category.id);
  expect(bills.find((b) => b.cardId)?.categoryId).toBeNull();
});
it('undoes a purchase without reversing an independent old-debt minimum', async () => {
  const {id} = await card();
  const bill = await prisma.bill.create({
    data: {userId, name: 'Phone', kind: 'survival', amount: 120, dueDate: new Date()},
  });
  await payBill(userId, bill.id, id);
  await logCardPayment(userId, id, 100, 'checking');
  await unpayBill(userId, bill.id);
  expect(await loadState(userId)).toMatchObject({
    profile: {primaryBalance: 900},
    cards: [{balance: 900, purchaseReserve: 0, cyclePayments: {paid: 100}}],
  });
});
it('targets the latest manual payment outside the preview without clearing the bill link', async () => {
  const {id, billId} = await card(100, 0, 2);
  await payBill(userId, billId, 'checking');
  const {paymentId} = await prisma.bill.findUniqueOrThrow({where: {id: billId}});
  await logCardPayment(userId, id, 150, 'checking');
  const followUp = await prisma.txn.findFirstOrThrow({where: {userId, id: {not: paymentId!}}});
  await prisma.txn.createMany({
    data: Array.from({length: 21}, () => ({
      userId,
      label: 'later',
      cat: 'other',
      postedAt: new Date(Date.now() + 1000),
      amount: 0,
    })),
  });
  const before = await loadState(userId);
  expect(before.cards[0].manualPayment).toMatchObject({id: followUp.id, amount: 150});
  const undo = (target: string) => post(`/cards/${id}/payments/${target}/undo`);
  expect((await undo(paymentId!)).status).toBe(409);
  expect((await undo(followUp.id)).status).toBe(200);
  expect((await undo(followUp.id)).status).toBe(409);
  expect(await loadState(userId)).toMatchObject({
    profile: {primaryBalance: 850},
    cards: [{balance: 850, purchaseReserve: 100, planMonthsLeft: 1}],
    bills: [{paid: true}],
  });
  await unpayBill(userId, billId);
  expect(await loadState(userId)).toMatchObject({
    profile: {primaryBalance: 1000},
    cards: [{balance: 1000, purchaseReserve: 100, planMonthsLeft: 2}],
  });
});
it('reports a missing payment link instead of silently accepting Unmark', async () => {
  const bill = await prisma.bill.create({
    data: {userId, name: 'Old bill', amount: 20, paid: true, dueDate: new Date(), kind: 'survival'},
  });
  expect((await post(`/bills/${bill.id}/unpay`)).status).toBe(409);
  const state = await loadState(userId);
  expect(state.bills[0]).toMatchObject({paid: true, canUnpay: false});
  expect(state.profile.primaryBalance).toBe(1000);
});
