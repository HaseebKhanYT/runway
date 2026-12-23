import {cardAllocation, cardObligations, cardPaymentDue, effectiveApr} from './cards';
import {cycleDays, cyclesPerMonth, daysToNextPayday, daysUntil} from './cycles';
import {goalPerPaycheck, round2} from './goals';
import {type AppState, type Bill, type Goal} from './types';

/** Everything spendable — the total that drives the runway. */
export function pooledBalance(state: AppState): number {
  return state.profile.primaryBalance + state.accounts.reduce((sum, a) => sum + a.balance, 0);
}

export interface RunwaySummary {
  cycleLength: number;
  /** Days until the next paycheck — at least 1, and never clamped downwards. */
  daysToPayday: number;
  billsDueBeforePayday: number;
  setAside: number;
  categories: ReturnType<typeof plans>;
  debtPayoff: number;
  recurringDebtPayoff: number;
  interestRisk: boolean;
  minimumOnly: boolean;
  purchaseReserve: number;
  categoryReserve: number;
  recurringCategoryReserve: number;
  cashAfterObligations: number;
  planGap: number;
  billsPerCycle: number;
  safe: number;
  /** Signed daily figure for this cycle alone. */
  thisCyclePerDay: number;
  /** What every future cycle can afford per day. */
  sustainablePerDay: number;
  /** The number on screen: min(thisCyclePerDay, sustainablePerDay). */
  effectivePerDay: number;
  squeezed: boolean;
  overCommitted: boolean;
  cycleSurplus: number;
}

function activeGoals(goals: Goal[]): Goal[] {
  return goals.filter((g) => g.saved < g.target && !g.paused);
}

function cardCommitments(state: AppState, preBills: Bill[], recurring: Bill[], today: Date) {
  let purchaseReserve = 0,
    cardMonthly = 0,
    extraNow = 0,
    extraMonthly = 0;
  let minimumOnly = false,
    interestRisk = false;
  const divisor = cyclesPerMonth(state.profile.cadence);
  for (const card of state.cards) {
    const {installment, purchases, old, minimum} = cardObligations(card);
    const extra = Math.min(round2(old - minimum), card.extraPay ?? 0);
    const due = preBills.find((b) => b.cardId === card.id)?.amount ?? 0;
    const allocation = cardAllocation(card, card.cyclePayments, due);
    purchaseReserve += Math.max(0, round2(purchases - allocation.reserveApplied));
    const cycleExtra = Math.min(allocation.extraCapacity, card.extraPay ?? 0) / divisor;
    extraNow += Math.max(0, cycleExtra - allocation.extraPaid);

    // Reprice next month's commitment from live principal, never from the
    // current occurrence (which can be partially paid or frozen).
    const paymentDue = recurring.some((b) => b.cardId === card.id)
      ? Math.min(card.balance, cardPaymentDue(card, null))
      : 0;
    const regular = Math.max(0, round2(paymentDue - installment - minimum));
    cardMonthly += paymentDue - Math.min(regular, purchases);
    extraMonthly += Math.max(0, extra - Math.max(0, regular - purchases));
    if (old > minimum) {
      const payment = minimum + Math.max(extra, regular - purchases);
      minimumOnly ||= payment === minimum;
      interestRisk ||= payment <= (old * effectiveApr(card, today)) / 1200;
    }
  }
  return {
    purchaseReserve: round2(purchaseReserve),
    cardMonthly: round2(cardMonthly),
    debtPayoff: round2(extraNow),
    recurringDebtPayoff: round2(extraMonthly) / divisor,
    minimumOnly,
    interestRisk,
  };
}
function monthly(b: Bill) {
  return b.cycle === 'yearly' ? b.amount / 12 : b.amount;
}
function plans(state: AppState, preBills: Bill[]) {
  return state.cats.map(({id, budget, spent}) => {
    // Round cumulative cents, not each independent paycheck. Only the stored
    // setup fraction shortens the first cycle, never the clock.
    const {cycleIndex: index = 0, cycleFraction = 1, cadence} = state.profile;
    const cents = Math.round(budget * 100) / cyclesPerMonth(cadence);
    const allocation =
      (Math.round(cents * (index === 0 ? cycleFraction : index + 1)) - Math.round(cents * index)) /
      100;
    const remaining = Math.max(0, round2(allocation - Math.max(0, spent)));
    const pending = round2(
      preBills.reduce((sum, b) => sum + (!b.cardId && b.categoryId === id ? b.amount : 0), 0),
    );
    return {
      id,
      allocation,
      remaining,
      pending,
      reserve: Math.max(0, round2(remaining - pending)),
      over: budget > 0 ? Math.max(0, round2(spent - allocation)) : 0,
    };
  });
}
export function categoryPlans(state: AppState, today: Date) {
  return computeRunway(state, today).categories;
}
/** Free outside the plan. Cash already reflects spending; reserve only unused
 * room not covered by an unpaid ordinary bill. Future paychecks must fund
 * normal monthly targets net of recurring bills, not today's shrinking room.
 * Optional monthly acceleration above the old debt minimum/plan defaults to
 * zero. APR informs a warning, never a guessed contribution. */
export function computeRunway(state: AppState, today: Date): RunwaySummary {
  // No `|| 'biweekly'` here: the cadence is validated where state is built, and
  // a fallback at this depth would turn a corrupt profile into confident
  // biweekly numbers rather than an error.
  const cadence = state.profile.cadence;
  const cycleLength = cycleDays(cadence);

  const daysToPayday: number = state.profile.nextPay
    ? daysToNextPayday(state.profile.nextPay, cadence, today)
    : cycleLength;

  const fallback = state.cats.find((c) => c.locked)?.id;
  const bills = state.bills.map((b) =>
    !b.cardId && b.categoryId == null && fallback ? {...b, categoryId: fallback} : b,
  );
  const unpaidBills = bills.filter((b) => !b.paid);
  // Only bills due BEFORE the next paycheck come out of today's balance;
  // anything due on/after payday is covered by that incoming check. Both sides
  // of this comparison are derived from the same `today`, so the rule stays
  // strictly-before no matter whose clock `today` came from.
  const preBills = unpaidBills.filter((b) => daysUntil(b.dueDate, today) < daysToPayday);
  const billsDueBeforePayday = preBills.reduce((sum, b) => sum + b.amount, 0);

  const setAside = activeGoals(state.goals).reduce(
    (sum, g) => sum + goalPerPaycheck(g, cadence, today),
    0,
  );

  const balance = pooledBalance(state);
  const recurring = bills.filter((b) => !b.oneTime && !b.personal);
  const commitments = cardCommitments(state, preBills, recurring, today);
  const {purchaseReserve, debtPayoff, recurringDebtPayoff, minimumOnly, interestRisk} = commitments;
  const categories = plans(state, preBills);
  const categoryReserve = round2(categories.reduce((sum, c) => sum + c.reserve, 0));
  const cashAfterObligations = round2(balance - billsDueBeforePayday - purchaseReserve - setAside);
  const safe = round2(cashAfterObligations - debtPayoff - categoryReserve);
  const planGap = Math.max(0, round2(Math.min(0, cashAfterObligations) - safe));
  const thisCyclePerDay =
    safe < 0 ? -Math.ceil(-safe / daysToPayday) : Math.floor(safe / daysToPayday);

  // Sustainability — what every future cycle can afford, not just this one.
  const payAmt = state.profile.payAmount;
  const billsMonthly = recurring.reduce(
    (sum, b) => sum + (b.cardId && state.cards.some((c) => c.id === b.cardId) ? 0 : monthly(b)),
    commitments.cardMonthly,
  );
  // A month of bills, split across the paychecks that month brings — not
  // prorated by day, which for a calendar-anchored cadence charges the cycle
  // 30 days out of a 30.44-day month and quietly forgives the rest.
  const billsPerCycle = billsMonthly / cyclesPerMonth(cadence);
  const recurringCategoryReserve =
    state.cats.reduce((sum, c) => {
      const linked = recurring.reduce(
        (total, b) => total + (!b.cardId && b.categoryId === c.id ? monthly(b) : 0),
        0,
      );
      return sum + Math.max(0, c.budget - linked);
    }, 0) / cyclesPerMonth(cadence);
  // Remove floating-point dust before flooring a signed pace, retaining
  // sub-cent monthly shares for weekly and yearly conversions.
  const cycleSurplus =
    0 +
    Number(
      (payAmt - billsPerCycle - setAside - recurringCategoryReserve - recurringDebtPayoff).toFixed(
        9,
      ),
    );
  const sustainablePerDay =
    cycleSurplus < 0
      ? -Math.ceil(-cycleSurplus / cycleLength)
      : Math.floor(cycleSurplus / cycleLength);

  const effectivePerDay = Math.min(thisCyclePerDay, sustainablePerDay);
  return {
    cycleLength,
    daysToPayday,
    billsDueBeforePayday,
    debtPayoff,
    recurringDebtPayoff,
    minimumOnly,
    interestRisk,
    purchaseReserve,
    categories,
    categoryReserve,
    recurringCategoryReserve,
    setAside,
    cashAfterObligations,
    planGap,
    billsPerCycle,
    safe,
    thisCyclePerDay,
    sustainablePerDay,
    effectivePerDay,
    squeezed: sustainablePerDay < thisCyclePerDay,
    overCommitted: cycleSurplus < 0,
    cycleSurplus,
  };
}
