import {describe, expect, it} from 'vitest';
import {cyclesPerMonth, type Cadence} from '../src/cycles';
import {categoryPlans, computeRunway} from '../src/runway';
import {demoData} from '../src/demo-data';
import type {AppState, Bill} from '../src/types';

const TODAY = new Date('2026-07-16T12:00:00');

/** ISO date `off` days after TODAY, in TODAY's own zone. */
function dueIn(off: number): string {
  const d = new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + off);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** `off` is a convenience for the test's own clock; the bill only carries a date. */
function makeBill({off, ...partial}: Partial<Bill> & {off?: number}): Bill {
  return {
    id: 'b1',
    name: 'Bill',
    amount: 100,
    kind: 'survival',
    dueDate: dueIn(off ?? 3),
    cycle: 'monthly',
    paid: false,
    payFrom: null,
    cardId: null,
    oneTime: false,
    personal: false,
    lender: null,
    ...partial,
  };
}

/** Run `fn` with the process pretending to sit in `tz`. */
function inZone<T>(tz: string, fn: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = previous;
  }
}

function makeState(partial: Partial<AppState>): AppState {
  return {
    profile: {
      name: 'Test',
      email: 't@example.com',
      cadence: 'biweekly',
      nextPay: null,
      payAmount: 1700,
      primaryName: 'Main checking',
      primaryBalance: 1000,
      primaryLogo: null,
      notifBills: true,
      notifWeekly: false,
      onboarded: true,
    },
    accounts: [],
    bills: [],
    cats: [],
    txns: [],
    deletedTxns: [],
    goals: [],
    cards: [],
    ...partial,
  };
}

describe('computeRunway', () => {
  it('computes the plan example', () => {
    const state = makeState({
      profile: {
        ...makeState({}).profile,
        nextPay: '2026-07-26', // 10 days out
      },
      bills: [
        makeBill({id: 'b1', amount: 100, off: 3}),
        makeBill({id: 'b2', amount: 500, off: 5, paid: true}),
      ],
      goals: [
        {
          id: 'g1',
          name: 'G',
          target: 1000,
          saved: 400,
          per: 40,
          note: '',
          due: null,
          necessity: false,
          paused: null,
          behind: false,
          financed: 0,
          financedFrom: null,
          earnMonthly: 0,
        },
      ],
    });
    const r = computeRunway(state, TODAY);
    expect(r.cycleLength).toBe(14);
    expect(r.daysToPayday).toBe(10);
    expect(r.billsDueBeforePayday).toBe(100);
    expect(r.setAside).toBe(40);
    expect(r.safe).toBe(860);
    expect(r.thisCyclePerDay).toBe(86);
    // billsMonthly 600 -> perCycle 600*14/30.44 = 275.95; surplus 1384.05 -> floor(/14)=98
    expect(r.sustainablePerDay).toBe(98);
    expect(r.effectivePerDay).toBe(86);
    expect(r.squeezed).toBe(false);
    expect(r.overCommitted).toBe(false);
  });

  it('bills due on/after payday are excluded from safe', () => {
    const state = makeState({
      profile: {...makeState({}).profile, nextPay: '2026-07-26'},
      bills: [
        makeBill({id: 'b1', amount: 100, off: 10}),
        makeBill({id: 'b2', amount: 50, off: 12}),
      ],
    });
    const r = computeRunway(state, TODAY);
    expect(r.billsDueBeforePayday).toBe(0);
    expect(r.safe).toBe(1000);
  });

  it('negative safe rounds per-day away from zero', () => {
    const state = makeState({
      profile: {...makeState({}).profile, primaryBalance: 50},
      bills: [makeBill({amount: 100, off: 2})],
    });
    const r = computeRunway(state, TODAY);
    expect(r.daysToPayday).toBe(14); // no nextPay -> full cycle
    expect(r.safe).toBe(-50);
    expect(r.thisCyclePerDay).toBe(-4); // -ceil(50/14)
  });

  it('yearly subscriptions count as amount/12; one-time and personal excluded', () => {
    const state = makeState({
      bills: [
        makeBill({id: 'y', amount: 120, cycle: 'yearly', off: 40}),
        makeBill({id: 'o', amount: 999, oneTime: true, off: 5, paid: true}),
        makeBill({id: 'p', amount: 500, personal: true, off: 6, paid: true}),
      ],
    });
    const r = computeRunway(state, TODAY);
    // billsMonthly = 10 -> perCycle 10*14/30.44 = 4.599; surplus 1695.4 -> 121
    expect(r.sustainablePerDay).toBe(121);
  });

  it('honours a payday further out than one cycle and flags squeezed/overcommitted', () => {
    const squeezedState = makeState({
      profile: {
        ...makeState({}).profile,
        primaryBalance: 10000,
        payAmount: 500,
        nextPay: '2026-08-30', // 45 days out, not clamped down to 14
      },
      bills: [makeBill({amount: 400, off: 2})],
    });
    const r = computeRunway(squeezedState, TODAY);
    expect(r.daysToPayday).toBe(45);
    // thisCyclePerDay floor(9600/45)=213; billsMonthly 400 -> perCycle 183.97; surplus 316.03 -> 22
    expect(r.thisCyclePerDay).toBe(213);
    expect(r.sustainablePerDay).toBe(22);
    expect(r.effectivePerDay).toBe(22);
    expect(r.squeezed).toBe(true);

    const overState = makeState({
      profile: {...makeState({}).profile, payAmount: 100},
      bills: [makeBill({amount: 400, off: 2, paid: true})],
    });
    const o = computeRunway(overState, TODAY);
    // surplus = 100 - 183.97 = -83.97 -> sustainablePerDay -ceil(83.97/14) = -6
    expect(o.overCommitted).toBe(true);
    expect(o.sustainablePerDay).toBe(-6);
  });

  it('excludes a bill due exactly on payday, and includes the day before', () => {
    const state = makeState({
      profile: {...makeState({}).profile, nextPay: '2026-07-26'},
      bills: [
        makeBill({id: 'onPayday', amount: 100, dueDate: '2026-07-26'}),
        makeBill({id: 'dayBefore', amount: 40, dueDate: '2026-07-25'}),
      ],
    });
    const r = computeRunway(state, TODAY);
    expect(r.daysToPayday).toBe(10);
    expect(r.billsDueBeforePayday).toBe(40);
  });

  it('reads both halves of the pre-payday filter off the same clock in any zone', () => {
    // One instant: 18:00 on 16 July in Los Angeles, already 17 July in UTC. The
    // day counts differ by one between the zones, but the classification of a
    // bill due on payday must not — that is the off-by-one in #84.
    const instant = '2026-07-17T01:00:00Z';
    const state = makeState({
      profile: {...makeState({}).profile, nextPay: '2026-07-26'},
      bills: [makeBill({id: 'onPayday', amount: 100, dueDate: '2026-07-26'})],
    });
    const la = inZone('America/Los_Angeles', () => computeRunway(state, new Date(instant)));
    const utc = inZone('UTC', () => computeRunway(state, new Date(instant)));
    expect(la.daysToPayday).toBe(10);
    expect(utc.daysToPayday).toBe(9);
    expect(la.billsDueBeforePayday).toBe(0);
    expect(utc.billsDueBeforePayday).toBe(0);
  });

  it('paused and funded goals do not set aside', () => {
    const base = makeState({}).goals;
    const state = makeState({
      goals: [
        {
          id: 'g1',
          name: 'Paused',
          target: 1000,
          saved: 0,
          per: 50,
          note: '',
          due: null,
          necessity: false,
          paused: '__crunch',
          behind: false,
          financed: 0,
          financedFrom: null,
          earnMonthly: 0,
        },
        {
          id: 'g2',
          name: 'Done',
          target: 100,
          saved: 100,
          per: 25,
          note: '',
          due: null,
          necessity: false,
          paused: null,
          behind: false,
          financed: 0,
          financedFrom: null,
          earnMonthly: 0,
        },
      ],
    });
    void base;
    expect(computeRunway(state, TODAY).setAside).toBe(0);
  });

  it('a payday that has slipped into the past rolls the cycle over', () => {
    // Regression for #56: yesterday's payday used to clamp to one day, which
    // divided the whole balance by 1 and called it spendable today.
    const state = makeState({
      profile: {
        ...makeState({}).profile,
        primaryBalance: 6000,
        nextPay: '2026-07-15', // yesterday
      },
    });
    const r = computeRunway(state, TODAY);
    expect(r.daysToPayday).toBe(13);
    expect(r.thisCyclePerDay).toBe(461); // floor(6000/13), not 6000
  });

  it('a stale payday still excludes bills falling after the rolled-over date', () => {
    const state = makeState({
      profile: {...makeState({}).profile, nextPay: '2026-07-15'},
      bills: [
        makeBill({id: 'b1', amount: 100, off: 12}),
        makeBill({id: 'b2', amount: 50, off: 13}),
      ],
    });
    const r = computeRunway(state, TODAY);
    expect(r.daysToPayday).toBe(13);
    expect(r.billsDueBeforePayday).toBe(100);
  });

  it('accounts pool into the balance', () => {
    const state = makeState({
      accounts: [{id: 'a1', name: 'Wallet cash', type: 'cash', balance: 250, logo: null}],
    });
    expect(computeRunway(state, TODAY).safe).toBe(1250);
  });
});
function budgetState(spent = 0, balance = 500) {
  const state = makeState({
    cats: [
      {id: 'food', name: 'Food', budget: 200, spent, color: 'red', locked: false, sortOrder: 0},
    ],
  });
  Object.assign(state.profile, {cadence: 'monthly', nextPay: dueIn(10), primaryBalance: balance});
  return state;
}

it.each([
  [0, 500, 200, 30],
  [50, 450, 150, 30],
  [200, 300, 0, 30],
  [230, 270, 0, 27],
  [0, 450, 200, 25],
])('reserves unspent food after %d spent with %d cash', (spent, cash, reserve, pace) => {
  expect(computeRunway(budgetState(spent, cash), TODAY)).toMatchObject({
    categoryReserve: reserve,
    effectivePerDay: pace,
    cycleSurplus: 1500,
  });
});
it('nets only linked ordinary bills due before payday, and recurring equivalents for the cap', () => {
  const st = budgetState(20);
  st.profile.payAmount = 500;
  st.bills = [
    makeBill({categoryId: 'food', amount: 120}),
    makeBill({categoryId: 'food', amount: 20, oneTime: true}),
    makeBill({categoryId: 'food', off: 10, cycle: 'yearly', amount: 120}),
    makeBill({categoryId: 'food', cardId: 'cc', amount: 30}),
  ];
  expect(computeRunway(st, TODAY)).toMatchObject({
    categoryReserve: 40,
    recurringCategoryReserve: 70,
    cycleSurplus: 270,
    safe: 290,
    effectivePerDay: 9,
    squeezed: true,
  });
  expect(categoryPlans(st, TODAY)).toEqual([
    {id: 'food', allocation: 200, remaining: 180, pending: 140, reserve: 40, over: 0},
  ]);
});
it.each([80, 120, 220])('paying linked %d bill releases exactly its overlap', (amount) => {
  const st = budgetState();
  st.cats[0]!.budget = 120;
  st.bills = [makeBill({categoryId: 'food', amount})];
  const before = computeRunway(st, TODAY);
  expect(before.safe).toBe(500 - Math.max(120, amount));
  st.bills[0]!.paid = true;
  st.profile.primaryBalance -= amount;
  st.cats[0]!.spent = amount;
  expect(computeRunway(st, TODAY).safe).toBe(before.safe);
});
it.each(['weekly', 'biweekly', 'semimonthly', 'monthly'] as const)(
  'carries cents and holds first %s allocation through a late payday',
  (cadence) => {
    const st = budgetState();
    st.profile.cadence = cadence;
    st.cats[0]!.budget = 100.01;
    const amount = 100.01 / cyclesPerMonth(cadence);
    st.profile.cycleFraction = 0.25;
    for (const date of [TODAY, new Date('2026-08-01T12:00:00')]) {
      expect(categoryPlans(st, date)[0]!.allocation).toBeCloseTo(amount / 4, 2);
      expect(computeRunway(st, date).recurringCategoryReserve).toBeCloseTo(amount);
    }
    st.profile.cycleFraction = 1;
    let total = 0;
    for (let i = 0; i < 100; i++) {
      st.profile.cycleIndex = i;
      total += categoryPlans(st, TODAY)[0]!.allocation;
    }
    expect(total).toBeCloseTo(100 * amount, 2);
  },
);
it.each([null, 0, 20, 50])('reserves a card purchase once with %s bill coverage', (amount) => {
  const st = budgetState(50);
  const card = {...demoData(TODAY).cards[0]!, balance: 50, payInFull: true, purchaseReserve: 50};
  st.cards = [card];
  if (amount != null) st.bills = [makeBill({amount, cardId: card.id})];
  expect(computeRunway(st, TODAY)).toMatchObject({
    purchaseReserve: 50 - (amount ?? 0),
    safe: 300,
    effectivePerDay: 30,
    cycleSurplus: 1500,
  });
  st.profile.primaryBalance -= 20;
  card.balance = card.purchaseReserve = 30;
  st.bills = [];
  expect(computeRunway(st, TODAY)).toMatchObject({purchaseReserve: 30, safe: 300});
});
function revolving() {
  return {
    ...demoData(TODAY).cards[0]!,
    balance: 8000,
    apr: 24.99,
    promoEnd: null,
    minPay: 240,
    payInFull: false,
  };
}
it.each([
  [240, 24.99, false],
  [100, 24.99, true],
  [100, 0, false],
] as const)(
  'warns on minimum %d at %d APR without inventing extra payments',
  (minPay, apr, interestRisk) => {
    const card = {...revolving(), minPay, apr};
    const st = makeState({cards: [card], bills: [makeBill({amount: minPay, cardId: card.id})]});
    expect(computeRunway(st, TODAY)).toMatchObject({
      debtPayoff: 0,
      minimumOnly: true,
      interestRisk,
      safe: 1000 - minPay,
    });
  },
);
it.each([
  [340, 100],
  [390, 100],
  [440, 50],
  [490, 0],
])('nets optional extra against %d bill above installment and minimum', (amount, extra) => {
  const card = {
    ...revolving(),
    extraPay: 100,
    planInstallment: 100,
    planMonthsLeft: 2,
    purchaseReserve: 50,
  };
  const st = budgetState();
  st.cards = [card];
  st.bills = [makeBill({amount, cardId: card.id})];
  expect(computeRunway(st, TODAY)).toMatchObject({
    debtPayoff: extra,
    purchaseReserve: amount === 340 ? 50 : 0,
    minimumOnly: false,
    cycleSurplus: 1060,
  });
});
it('separates hard cash and a category-only plan gap', () => {
  const st = budgetState(0, 100);
  st.cats[0]!.budget = 150;
  expect(computeRunway(st, TODAY)).toMatchObject({
    cashAfterObligations: 100,
    planGap: 50,
    safe: -50,
    effectivePerDay: -5,
  });
});
it('does not invent a deficit from fractional cents when a paycheck exactly funds a plan', () => {
  const st = budgetState();
  st.profile.payAmount = 0.3;
  st.bills = [makeBill({amount: 0.1})];
  st.cats[0]!.budget = 0.2;
  expect(computeRunway(st, TODAY)).toMatchObject({
    cycleSurplus: 0,
    overCommitted: false,
    effectivePerDay: 0,
  });
});
it('zero budgets are tracking only, including card liabilities without due dates', () => {
  const st = budgetState(100);
  st.cats[0]!.budget = 0;
  st.cards = [{...revolving(), purchaseReserve: 50, dueDay: null}];
  expect(computeRunway(st, TODAY)).toMatchObject({
    safe: 450,
    categoryReserve: 0,
    recurringCategoryReserve: 0,
    categories: [{over: 0}],
  });
});

it('covers a legacy null bill from the locked category now and in future cycles', () => {
  const st = budgetState();
  Object.assign(st.cats[0]!, {locked: true, budget: 100});
  st.bills = [makeBill({amount: 40, categoryId: null})];
  expect(computeRunway(st, TODAY)).toMatchObject({
    safe: 400,
    recurringCategoryReserve: 60,
    categories: [{pending: 40}],
  });
});

it('projects the repayment rule, not a partial or frozen occurrence', () => {
  const st = budgetState();
  st.cats = [];
  st.profile.payAmount = 1000;
  const card = {...revolving(), minPay: 160};
  st.cards = [card];
  st.bills = [makeBill({amount: 110, cardId: card.id})];
  expect(computeRunway(st, TODAY)).toMatchObject({safe: 390, cycleSurplus: 840});
  st.bills[0]!.paid = true;
  expect(computeRunway(st, TODAY)).toMatchObject({safe: 500, cycleSurplus: 840});
  Object.assign(card, {balance: 0, payInFull: true});
  expect(computeRunway(st, TODAY).cycleSurplus).toBe(1000);
});

it('does not subtract a paid minimum twice when capping current extra at remaining debt', () => {
  const st = budgetState();
  const card = {
    ...revolving(),
    balance: 100,
    minPay: 100,
    extraPay: 100,
    cyclePayments: {paid: 100, months: 0, reserveApplied: 0},
  };
  st.cards = [card];
  st.bills = [makeBill({amount: 100, paid: true, cardId: card.id})];
  expect(computeRunway(st, TODAY)).toMatchObject({debtPayoff: 100, recurringDebtPayoff: 0});
});
it('keeps the full purchase reserve while the first installment is partly paid', () => {
  const st = budgetState(0, 950);
  st.cats = [];
  const card = {
    ...revolving(),
    balance: 250,
    planInstallment: 100,
    planMonthsLeft: 2,
    minPay: 25,
    purchaseReserve: 100,
    cyclePayments: {paid: 50, months: 0, reserveApplied: 0},
  };
  st.cards = [card];
  st.bills = [makeBill({amount: 75, cardId: card.id})];
  expect(computeRunway(st, TODAY)).toMatchObject({purchaseReserve: 75, safe: 800});
});
