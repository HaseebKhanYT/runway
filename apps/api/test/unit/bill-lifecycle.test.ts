import {expect, it, vi} from 'vitest';
import {payBill, unpayBill} from '../../src/services/pay-bill';
import {logCardPayment} from '../../src/services/log-card-payment';

const db = vi.hoisted(() => ({
  bill: {findFirst: vi.fn(), update: vi.fn()},
  txn: {
    create: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  profile: {findUniqueOrThrow: vi.fn(), update: vi.fn()},
  account: {findFirst: vi.fn()},
  category: {update: vi.fn()},
  card: {findFirstOrThrow: vi.fn(), findFirst: vi.fn(), update: vi.fn()},
}));
vi.mock('../../src/lib/db', () => ({
  prisma: {$transaction: (fn: (tx: typeof db) => unknown) => fn(db)},
}));
vi.mock('../../src/services/ledger', () => ({
  reject: (message: string) => {
    throw new Error(message);
  },
  lockProfile: async () => ({cycleIndex: 4}),
  categoryFor: async (_tx: unknown, _user: string, id: string) => ({id, name: 'Streaming'}),
}));

it('records an ordinary card-funded bill against its category and links only this payment', async () => {
  db.bill.findFirst.mockResolvedValueOnce({
    id: 'b',
    name: 'TV',
    categoryId: 'subs',
    amount: 120,
    cardId: null,
  });
  db.card.findFirst.mockResolvedValueOnce({id: 'c', name: 'Blue'});
  db.txn.create.mockResolvedValueOnce({id: 'p'});
  await payBill('u', 'b', 'c');
  expect(db.txn.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      kind: 'bill',
      categoryId: 'subs',
      cat: 'Streaming',
      sourceId: 'c',
      cycleIndex: 4,
      amount: -120,
    }),
  });
  expect(db.bill.update).toHaveBeenCalledWith({
    where: {id: 'b'},
    data: expect.objectContaining({paid: true, paymentId: 'p'}),
  });
  expect(db.card.update).toHaveBeenCalledWith({
    where: {id: 'c'},
    data: expect.objectContaining({balance: {increment: 120}, purchaseReserve: {increment: 120}}),
  });
});

it.each(['manual', 'bill'])(
  'settles a card via %s and transfers only its earmarked portion',
  async (path) => {
    vi.clearAllMocks();
    const card = {
      id: 'c',
      name: 'Blue',
      balance: 500,
      purchaseReserve: 80,
      minPay: 120,
      planInstallment: 0,
      planMonthsLeft: 0,
    };
    db.bill.findFirst.mockResolvedValueOnce({
      id: 'b',
      name: 'Blue payment',
      amount: 120,
      cardId: 'c',
    });
    db.card.findFirst.mockImplementation(async ({where}) =>
      where.id === 'c' ? card : {id: 'd', name: 'Red'},
    );
    db.txn.create.mockResolvedValueOnce({id: 'p'});
    if (path === 'manual') await logCardPayment('u', 'c', 120, 'd');
    else await payBill('u', 'b', 'd');
    expect(db.txn.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'settlement',
        cardId: 'c',
        sourceId: 'd',
        cycleIndex: 4,
        amount: -120,
        reserveApplied: 0,
        billId: 'b',
      }),
    });
    expect(db.card.update).toHaveBeenCalledWith({
      where: {id: 'c'},
      data: expect.objectContaining({balance: {decrement: 120}, purchaseReserve: {decrement: 0}}),
    });
    expect(db.card.update).toHaveBeenCalledWith({
      where: {id: 'd'},
      data: expect.objectContaining({balance: {increment: 120}, purchaseReserve: {increment: 0}}),
    });
    expect(db.bill.update).toHaveBeenCalledWith({
      where: {id: 'b'},
      data: expect.objectContaining({paid: true, paymentId: 'p'}),
    });
  },
);

it('undo uses the linked settlement, even after edits and the last installment', async () => {
  vi.resetAllMocks();
  db.bill.findFirst.mockResolvedValueOnce({
    id: 'b',
    paid: true,
    paymentId: 'p',
    payFrom: 'd',
    cardId: 'c',
    amount: 10,
  });
  db.txn.findFirst.mockResolvedValueOnce({
    id: 'p',
    userId: 'u',
    cycleIndex: 0,
    kind: 'settlement',
    sourceId: 'checking',
    cardId: 'c',
    amount: -150,
    reserveApplied: 40,
    installments: 2,
    refunded: 0,
  });
  db.profile.findUniqueOrThrow.mockResolvedValue({primaryName: 'Main'});
  db.card.findFirst.mockResolvedValue({id: 'c', balance: 0, purchaseReserve: 0});
  await unpayBill('u', 'b');
  expect(db.profile.update).toHaveBeenCalledWith({
    where: {userId: 'u'},
    data: {primaryBalance: {increment: 150}},
  });
  expect(db.card.update).toHaveBeenCalledWith({
    where: {id: 'c', userId: 'u'},
    data: expect.objectContaining({
      balance: {increment: 150},
      purchaseReserve: {increment: 40},
      planMonthsLeft: {increment: 2},
    }),
  });
  expect(db.txn.delete).toHaveBeenCalledWith({where: {id: 'p'}});
  expect(db.bill.update).toHaveBeenCalledWith({
    where: {id: 'b'},
    data: {paid: false, paymentId: null},
  });
});

it('keeps just the remaining minimum after partial payment, even on re-sync', async () => {
  vi.resetAllMocks();
  const card = {
    id: 'c',
    name: 'Blue',
    balance: 2000,
    purchaseReserve: 0,
    minPay: 160,
    planMonthsLeft: 0,
    planInstallment: 0,
    dueDay: 20,
  };
  db.profile.findUniqueOrThrow.mockResolvedValue({cycleIndex: 4, primaryName: 'Main'});
  db.card.findFirst.mockResolvedValueOnce(card).mockResolvedValue({...card, balance: 1950});
  db.bill.findFirst.mockResolvedValue({id: 'b', amount: 160, cardId: 'c', paid: false});
  db.txn.findMany
    .mockResolvedValueOnce([])
    .mockResolvedValue([{amount: -50, installments: 0, reserveApplied: 0}]);
  db.txn.create.mockResolvedValue({id: 'p'});
  await logCardPayment('u', 'c', 50, 'checking');
  expect(db.bill.update).toHaveBeenCalledWith({
    where: {id: 'b'},
    data: expect.objectContaining({amount: 110}),
  });
});

it('requires undoing the funding card settlement before reversing a paid-off purchase', async () => {
  vi.resetAllMocks();
  db.bill.findFirst.mockResolvedValueOnce({id: 'b', paid: true, paymentId: 'p', cardId: null});
  db.txn.findFirst.mockResolvedValueOnce({
    id: 'p',
    sourceId: 'c',
    cardId: 'c',
    amount: -120,
    refunded: 0,
  });
  const card = {id: 'c', balance: 0, purchaseReserve: 0};
  db.card.findFirst.mockResolvedValue(card);
  db.card.findFirstOrThrow.mockResolvedValue(card);
  await expect(unpayBill('u', 'b')).rejects.toThrow(/settlement/);
  expect(db.card.update).not.toHaveBeenCalled();
});
