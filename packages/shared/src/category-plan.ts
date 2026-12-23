import {cyclesPerMonth, type Cadence} from './cycles';
import {round2} from './goals';
import type {categoryPlans} from './runway';

export function monthlyPlan(total: number, bills: number, pay: number, cadence: Cadence) {
  const cycles = cyclesPerMonth(cadence);
  return {
    cost: total + bills,
    income: pay * cycles,
    perCycle: Math.round((total * 100) / cycles) / 100,
  };
}

export function spendingPreview(plan: ReturnType<typeof categoryPlans>[number], amount: number) {
  const left = round2(plan.remaining - amount);
  return {
    remaining: Math.max(0, left),
    reserve: Math.max(0, round2(plan.reserve - amount)),
    over: round2(plan.over + Math.max(0, -left)),
    outside: Math.max(0, round2(amount - plan.reserve)),
  };
}
