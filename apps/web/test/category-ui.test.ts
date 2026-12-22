import {expect, it, vi} from 'vitest';
import {demoData} from '@runway/shared';
import {
  submitOnce,
  monthlyPlan,
  budgetPreview,
  billCategory,
  paymentFields,
  categoryFields,
  categoryLink,
  categoryProblem,
  spendingPreview,
} from '../src/lib/category-ui';

it('blocks synchronous reentry until a failure allows retry', () => {
  const guard = {current: false};
  const start = vi.fn();
  submitOnce(guard, start);
  submitOnce(guard, start);
  expect(start).toHaveBeenCalledTimes(1);
  start.mock.calls[0][0]();
  submitOnce(guard, start);
  expect(start).toHaveBeenCalledTimes(2);
});

it('compares monthly costs with monthly income, not a single check', () => {
  expect(monthlyPlan(300, 500, 600, 'semimonthly')).toEqual({
    cost: 800,
    income: 1200,
    perCycle: 150,
  });
});

const today = new Date('2026-04-02T12:00Z');
const state = demoData(today);
const food = {...state.cats[0]!, id: 'old/id', name: 'Food', spent: 20, budget: 200};
it('uses the current name with the stable id even if the old name was reused', () => {
  expect(categoryFields(food)).toEqual({categoryId: 'old/id', category: 'Food'});
  expect(categoryLink(food.id)).toBe('/activity?categoryId=old%2Fid');
  expect(categoryProblem([food], ' food ')).toBeTruthy();
  expect(categoryProblem([food], ' Food ', food.id)).toBeNull();
});
it('shows expense impact on the uncovered reserve and distinguishes overages', () => {
  const plan = {allocation: 100, remaining: 80, pending: 50, reserve: 30, over: 0, id: food.id};
  expect(spendingPreview(plan, 40)).toEqual({remaining: 40, reserve: 0, over: 0, outside: 10});
  expect(spendingPreview(plan, 90).over).toBe(10);
  expect(spendingPreview({...plan, reserve: 0.3, remaining: 0.3, pending: 0}, 0.1).reserve).toBe(
    0.2,
  );
});

it('recalculates runway without changing the original budget and accounts for bill overlap', () => {
  const draft = {
    ...state,
    cats: [food],
    profile: {...state.profile, cadence: 'monthly' as const, nextPay: '2026-04-15'},
    bills: [
      {
        ...state.bills[0]!,
        categoryId: food.id,
        amount: 50,
        paid: false,
        cardId: null,
        dueDate: '2026-04-05',
      },
    ],
  };
  const p = budgetPreview(draft, food, 100, today);
  expect(p.plan).toMatchObject({allocation: 100, remaining: 80, reserve: 30, pending: 50});
  expect(p.after.safe - p.before.safe).toBeCloseTo(100);
  expect(food.budget).toBe(200);
  expect(billCategory(draft.cats, draft.bills[0]!)).toBe('Food');
  expect(billCategory(draft.cats, {...draft.bills[0]!, categoryId: null})).toBe('Uncategorized');
  expect(billCategory(draft.cats, {...draft.bills[0]!, cardId: 'card'})).toBeNull();
});

it('keeps setup proration and tracking-only categories distinct', () => {
  const setup = {
    ...state,
    cats: [],
    bills: [],
    profile: {...state.profile, cadence: 'semimonthly' as const, cycleIndex: 0, cycleFraction: 0.5},
  };
  expect(budgetPreview(setup, undefined, 200, today).plan.allocation).toBe(50);
  expect(budgetPreview({...setup, cats: [food]}, food, 0, today).plan).toMatchObject({
    reserve: 0,
    over: 0,
  });
});

it('omits the payment override unless the user chooses a category for this payment', () => {
  expect(paymentFields('checking', undefined)).toStrictEqual({source: 'checking'});
  expect(paymentFields('card', food.id)).toEqual({source: 'card', categoryId: food.id});
});
