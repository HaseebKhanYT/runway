/**
 * Step 5's category list was seven fixed presets at seven fixed budgets (#74):
 * a user could not name a category the list did not cover, could not change a
 * number they never chose, and nothing reconciled the two against the paycheck
 * entered in step 2 — a profile whose budgets and bills together exceeded its
 * income sailed through and found out on the dashboard.
 *
 * A separate pure module rather than checks inside the component, for the same
 * reason `onboarding-money.ts` and `onboarding-rows.ts` are separate: the
 * component cannot be tested here (`apps/web` has no jsdom and
 * `vitest.config.ts` collects only the `.test.ts` files under `test/`, #69),
 * so the judgements are the part that carries the regression tests.
 */

import {cyclesPerMonth, type Cadence} from '@runway/shared';
import {formatMoney} from './format';
import {parseMoneyInput} from './money-input';
import {type RowProblem} from './onboarding-rows';

/**
 * `onboardingCompleteSchema` bounds a category name at 1–80 characters, so a
 * longer one is a submit that fails at the end of the flow. Bills and cards
 * get 120 (`NAME_MAX` in `onboarding-rows.ts`); categories are the shorter
 * label of the two, because the categories panel is the busier list.
 */
export const CAT_NAME_MAX = 80;

/**
 * What the user left in a category row's budget field. Blank is not folded
 * into `0` the way `parseFloat(raw) || 0` used to be for Settings (#145): a
 * cleared field and a deliberate zero are different answers, and only one of
 * them can be submitted.
 *
 * Zero itself is fine — it is the panel's "no budget" shape, where a budget of
 * `0` renders as spent-only — so a category without a plan is expressible.
 */
export function catBudget(
  raw: string,
): {status: 'ok'; value: number} | {status: 'problem'; message: string} | {status: 'blank'} {
  const parsed = parseMoneyInput(raw, {allowNegative: false});
  if (parsed.status === 'blank') return {status: 'blank'};
  if (parsed.status === 'invalid') {
    return {status: 'problem', message: `Check the budget — ${parsed.message}.`};
  }
  return {status: 'ok', value: parsed.value};
}

/**
 * Why this custom category row cannot be added, or `null` when it can.
 *
 * The name is judged before the budget — the row's own left-to-right order,
 * matching `billRowProblem`, so the field being named is the first one the
 * user has to go back to.
 */
export function catRowProblem(name: string, budgetRaw: string): RowProblem | null {
  const trimmed = name.trim();
  if (trimmed === '') {
    return {
      field: 'name',
      message: 'Give the category a name — pets, hobbies, whatever you call it.',
    };
  }
  if (trimmed.length > CAT_NAME_MAX) {
    return {
      field: 'name',
      message: `That name is too long — keep it to ${CAT_NAME_MAX} characters or fewer.`,
    };
  }
  const budget = catBudget(budgetRaw);
  if (budget.status === 'blank') {
    return {field: 'amount', message: 'Give it a monthly budget — 0 if you just want to track it.'};
  }
  if (budget.status === 'problem') {
    return {field: 'amount', message: budget.message};
  }
  return null;
}

/**
 * The soft warning for step 5, or `null` when budgets and bills fit the
 * paycheck. Deliberately a warning and not a refusal: a user whose plans
 * outgrow their income is exactly the user the runway number is for, and
 * blocking completion would send them back to guesswork (#74's own words:
 * "a visible warning that does not block completion").
 *
 * The income term is `pay × cyclesPerMonth(cadence)` — the same conversion
 * `computeRunway` performs on the other side of the division
 * (`billsMonthly / cyclesPerMonth(cadence)`, `runway.ts:71`), so a profile the
 * warning calls over here cannot read as comfortably under there. Onboarding
 * bills are all monthly — none of them carries a yearly cycle to divide —
 * so their sum is the monthly figure as-is.
 */
export function budgetWarning(
  budgetsTotal: number,
  monthlyBills: number,
  payAmount: number,
  cadence: Cadence,
): string | null {
  const monthlyIncome = payAmount * cyclesPerMonth(cadence);
  const committed = budgetsTotal + monthlyBills;
  if (committed <= monthlyIncome) return null;
  return (
    `Your budgets and bills together come to ${formatMoney(committed)} a month, more than ` +
    `your ${formatMoney(monthlyIncome)} of pay. You can still finish — the number will just come ` +
    "out thin. Retune budgets later if this isn't right."
  );
}
