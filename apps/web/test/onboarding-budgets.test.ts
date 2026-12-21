import {describe, expect, it} from 'vitest';
import {
  budgetWarning,
  CAT_NAME_MAX,
  catBudget,
  catRowProblem,
  categoryPlan,
} from '../src/lib/onboarding-budgets';

const LONG_NAME = 'a'.repeat(CAT_NAME_MAX + 1);

describe('catBudget', () => {
  it('parses a plain number and tolerates whitespace', () => {
    expect(catBudget('120')).toEqual({status: 'ok', value: 120});
    expect(catBudget('  9.50 ')).toEqual({status: 'ok', value: 9.5});
  });

  it('accepts zero — a category without a plan is expressible', () => {
    // The panel renders a budget of 0 as spent-only, so 0 is the honest answer
    // for "track it but don't reserve for it" (#74).
    expect(catBudget('0')).toEqual({status: 'ok', value: 0});
  });

  it('keeps blank apart from zero rather than folding it into 0', () => {
    // Settings' `parseFloat(raw) || 0` used to collapse the three states a
    // field can be left in (#145). Blank is its own answer here.
    expect(catBudget('')).toEqual({status: 'blank'});
    expect(catBudget('   ')).toEqual({status: 'blank'});
  });

  it('refuses text parseFloat would silently truncate', () => {
    expect(catBudget('1.2.3')).toEqual({
      status: 'problem',
      message: "Check the budget — that isn't a number.",
    });
  });

  it('refuses a negative budget the API would reject', () => {
    expect(catBudget('-5')).toEqual({
      status: 'problem',
      message: "Check the budget — that can't be negative.",
    });
  });
});

describe('catRowProblem', () => {
  it('accepts a row that has both a name and a budget, zero included', () => {
    expect(catRowProblem('Pets', '45')).toBeNull();
    expect(catRowProblem('  Pets  ', '  45.50  ')).toBeNull();
    expect(catRowProblem('Hobbies', '0')).toBeNull();
  });

  it('names the name when it is missing or only whitespace', () => {
    expect(catRowProblem('', '45')?.field).toBe('name');
    expect(catRowProblem('   ', '45')?.field).toBe('name');
  });

  it('refuses a name longer than the schema will accept', () => {
    // onboardingCompleteSchema caps a category name at 80, and only says so
    // at the end of the flow — the row says it first (#74).
    expect(catRowProblem('a'.repeat(CAT_NAME_MAX), '45')).toBeNull();
    expect(catRowProblem(LONG_NAME, '45')?.field).toBe('name');
  });

  it('names the budget when it is blank', () => {
    expect(catRowProblem('Pets', '')?.field).toBe('amount');
    expect(catRowProblem('Pets', '   ')?.field).toBe('amount');
  });

  it('names the budget when it cannot be read as an amount', () => {
    expect(catRowProblem('Pets', 'four')?.field).toBe('amount');
    expect(catRowProblem('Pets', 'lots')?.field).toBe('amount');
  });

  it("judges the name before the budget — the row's own order", () => {
    expect(catRowProblem('', '')?.field).toBe('name');
  });
});

describe('budgetWarning', () => {
  const bills = 500;

  it('stays quiet while budgets and bills fit the paycheck', () => {
    // 400 of budgets + 500 of bills against a $1,700 biweekly paycheck
    // (~$3,696/month) has plenty of room.
    expect(budgetWarning(400, bills, 1700, 'biweekly')).toBeNull();
  });

  it('warns when budgets and bills outgrow income — without refusing', () => {
    const message = budgetWarning(3400, bills, 1700, 'biweekly');
    expect(message).not.toBeNull();
    // It says what is committed, what income is, and that finishing is allowed.
    expect(message).toContain('$3,900.00');
    expect(message).toContain('more than');
    expect(message).toContain('You can still finish');
    expect(message).not.toContain('come out thin');
  });

  it('scales income by the cadence the same way the runway does', () => {
    // The same $200 of pay and the same $600 committed, three cadences:
    // weekly pay is $200 × (30.44/7) ≈ $869.71 a month — the same conversion
    // `computeRunway` divides billsMonthly by (runway.ts:71), so the warning
    // and the dashboard cannot disagree about what a month holds — and it
    // fits. Semimonthly doubles it to $400, over the line. Monthly is $200.
    expect(budgetWarning(100, bills, 200, 'weekly')).toBeNull();
    expect(budgetWarning(100, bills, 200, 'semimonthly')).not.toBeNull();
    expect(budgetWarning(100, bills, 200, 'monthly')).not.toBeNull();
  });

  it('counts zero budgets as fitting — a tracker-only list is not a warning', () => {
    expect(budgetWarning(0, 0, 500, 'monthly')).toBeNull();
  });

  it('is exact at the boundary: equal to income is not over it', () => {
    // $1,700 monthly with $1,700 committed is every dollar spoken for, not
    // more than income. The inequality is strict on purpose.
    expect(budgetWarning(1200, 500, 1700, 'monthly')).toBeNull();
    expect(budgetWarning(1200.01, 500, 1700, 'monthly')).not.toBeNull();
  });
});
describe('categoryPlan', () => {
  const picked = [{name: 'Groceries', budgetRaw: '30'}];
  it('includes the uncommitted row in both the warning total and Finish payload', () => {
    const plan = categoryPlan(picked, ' Pets ', '12.50');
    expect(plan.rows).toEqual([
      {name: 'Groceries', budget: 30},
      {name: 'Pets', budget: 12.5},
    ]);
    expect(plan.total).toBe(42.5);
    expect(categoryPlan([...picked, {name: 'Pets', budgetRaw: '12.50'}], '', '')).toEqual(plan);
  });
  it('accepts a zero draft without presets but not an incomplete or negative amount', () => {
    expect(categoryPlan([], 'Pets', '0').rows).toEqual([{name: 'Pets', budget: 0}]);
    for (const raw of ['', '-5', '1.2.3']) {
      expect(categoryPlan(picked, 'Pets', raw).draftProblem?.field).toBe('amount');
      expect(categoryPlan(picked, 'Pets', raw).rows).toBeNull();
    }
    expect(categoryPlan(picked, '', '5').draftProblem?.field).toBe('name');
    expect(categoryPlan([{name: 'Fun', budgetRaw: '-5'}], '', '').rows).toBeNull();
  });
  it('rejects collisions with selected and reserved names', () => {
    for (const name of [' groceries ', 'UNCATEGORIZED'])
      expect(categoryPlan(picked, name, '5').draftProblem?.field).toBe('name');
  });
});
