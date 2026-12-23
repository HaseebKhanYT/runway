import {it, expect} from 'vitest';
import {monthlyPlan, spendingPreview} from '../src/index';
it('compares monthly costs with monthly income, not a single check', () => {
  expect(monthlyPlan(300, 500, 600, 'semimonthly')).toEqual({
    cost: 800,
    income: 1200,
    perCycle: 150,
  });
});

it('shows expense impact on the uncovered reserve and distinguishes overages', () => {
  const plan = {allocation: 100, remaining: 80, pending: 50, reserve: 30, over: 0, id: 'food'};
  expect(spendingPreview(plan, 40)).toEqual({remaining: 40, reserve: 0, over: 0, outside: 10});
  expect(spendingPreview(plan, 90).over).toBe(10);
  expect(spendingPreview({...plan, reserve: 0.3, remaining: 0.3, pending: 0}, 0.1).reserve).toBe(
    0.2,
  );
});
