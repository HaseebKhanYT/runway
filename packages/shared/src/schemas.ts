import {z} from 'zod';
import {isCalendarDate, nextPayProblem, type Cadence} from './cycles';

const money = z.number().finite();
const isoDate = z.string().refine(isCalendarDate, 'expected a real calendar date, YYYY-MM-DD');

/**
 * The pay cadences, keyed by `Cadence` itself so the compiler owns the list.
 * A fifth member of the union is a missing-key error here, and a key the union
 * does not have is an excess-property error, so no schema can accept a
 * different set of cadences than the math is written for. Onboarding used to
 * spell out three of the four inline and a semimonthly earner had no way to
 * say so (#67); nothing enumerates them by hand any more.
 */
const cadences: {[K in Cadence]: K} = {
  weekly: 'weekly',
  biweekly: 'biweekly',
  semimonthly: 'semimonthly',
  monthly: 'monthly',
};

/** The single wire contract for a cadence, shared by every schema that takes one. */
export const cadenceSchema = z.nativeEnum(cadences);

export const profilePatchSchema = z
  .object({
    name: z.string().max(120),
    email: z.string().max(200),
    cadence: cadenceSchema,
    nextPay: isoDate.nullable(),
    payAmount: money.nonnegative(),
    primaryName: z.string().max(120),
    primaryBalance: money,
    primaryLogo: z.string().max(300).nullable(),
    notifBills: z.boolean(),
    notifWeekly: z.boolean(),
  })
  .partial();

export const accountUpsertSchema = z.object({
  name: z.string().min(1).max(120),
  type: z.enum(['checking', 'cash', 'savings']),
  balance: money,
  logo: z.string().max(300).nullable().optional(),
});

export const billCreateSchema = z.object({
  name: z.string().min(1).max(120),
  amount: money.positive(),
  kind: z.enum(['survival', 'subscription', 'debt']),
  dueDay: z.number().int().min(1).max(31),
  cycle: z.enum(['monthly', 'yearly']).default('monthly'),
  categoryId: z.string().min(1).nullable().optional(),
  payFrom: z.string().nullable().optional(),
});

export const billPatchSchema = z
  .object({
    name: z.string().min(1).max(120),
    amount: money.positive(),
    kind: z.enum(['survival', 'subscription', 'debt']),
    dueDay: z.number().int().min(1).max(31),
    cycle: z.enum(['monthly', 'yearly']),
    categoryId: z.string().min(1).nullable(),
    payFrom: z.string().nullable(),
  })
  .partial();

export const categoryUpsertSchema = z.object({
  name: z.string().trim().min(1).max(80),
  budget: money.nonnegative(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});

export const goalCreateSchema = z.object({
  name: z.string().min(1).max(120),
  target: money.positive(),
  per: money.nonnegative().default(0),
  due: isoDate.nullable().optional(),
  note: z.string().max(200).default(''),
  necessity: z.boolean().default(false),
});

export const goalPatchSchema = z
  .object({
    name: z.string().min(1).max(120),
    target: money.positive(),
    per: money.nonnegative(),
    due: isoDate.nullable(),
    note: z.string().max(200),
    paused: z.string().nullable(),
  })
  .partial();

export const cardUpsertSchema = z.object({
  extraPay: money.nonnegative().max(9999999999.99).optional(),
  name: z.string().min(1).max(120),
  apr: z.number().min(0).max(99),
  limit: money.positive(),
  balance: money.nonnegative(),
  dueDay: z.number().int().min(1).max(31).nullable().optional(),
  minPay: money.positive().nullable().optional(),
  payInFull: z.boolean().default(false),
  rewards: z.array(z.object({rate: z.string().max(10), cat: z.string().max(60)})).default([]),
  promoRate: z.number().min(0).max(99).nullable().optional(),
  promoMonths: z.number().int().min(1).max(60).nullable().optional(),
});

export const payBillSchema = z.object({
  categoryId: z.string().min(1).nullable().optional(),
  /** 'checking' | account id | card id. */
  source: z.string().min(1),
});

export const paydayConfirmSchema = z.object({
  expectedCycle: z.number().int().nonnegative().optional(),
  amount: money.positive(),
});

export const expenseCreateSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('expense'),
    requestId: z.string().min(1).max(100).optional(),
    categoryId: z.string().min(1).optional(),
    amount: money.positive(),
    category: z.string().min(1),
    source: z.string().min(1).default('checking'),
    note: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal('income'),
    amount: money.positive(),
    incomeKind: z.enum(['Side gig', 'Refund', 'Gift', 'Sold something', 'Other']).default('Other'),
    goalId: z.string().nullable().optional(),
    note: z.string().max(200).optional(),
  }),
]);

export const setAsideSchema = z.object({
  amount: money.positive(),
  source: z.string().min(1).default('checking'),
});

export const crunchLockSchema = z.object({
  pausedGoalIds: z.array(z.string()),
  cardId: z.string().nullable().optional(),
  advance: money.nonnegative().optional(),
});

export const loanCreateSchema = z.object({
  who: z.string().min(1).max(80),
  amount: money.positive(),
  dueDate: isoDate,
});

export const plannerStartSchema = z.object({
  name: z.string().min(1).max(120),
  target: money.positive(),
  months: z.number().int().min(1).max(600),
  kind: z.enum(['wish', 'necessity']),
  pausedIds: z.array(z.string()).default([]),
  cardId: z.string().nullable().optional(),
  /**
   * The principal the planner advertised on the chosen card — the shortfall
   * left after the other levers, not the whole target. The server clamps it
   * to the card's headroom and the target, so this can only ever finance
   * less than those bounds; defaulting to 0 means a caller that forgets the
   * field finances nothing rather than silently charging the full target.
   */
  financed: money.nonnegative().default(0),
  earn: z.boolean().default(false),
  /** The extra monthly income the "Earn the rest" lever asked the user for. */
  earnMonthly: money.nonnegative().default(0),
});

const onboardingCompleteFields = z.object({
  balance: money.nonnegative(),
  /**
   * Nonnegative, matching `profilePatchSchema.payAmount` — the two doors into
   * the same column used to disagree (#85). A user between jobs has a real
   * paycheck of zero to record, and the dashboard says so out loud rather
   * than treating it as calm. Negative pay stays impossible.
   */
  pay: money.nonnegative(),
  cadence: cadenceSchema,
  nextPay: isoDate,
  name: z.string().max(120).optional(),
  email: z.string().max(200).optional(),
  bills: z.array(
    z.object({
      name: z.string().min(1).max(120),
      amount: money.positive(),
      dueDay: z.number().int().min(1).max(31),
      kind: z.enum(['survival', 'subscription']),
    }),
  ),
  cards: z.array(
    z.object({
      name: z.string().min(1).max(120),
      balance: money.nonnegative(),
      limit: money.positive(),
      apr: z.number().min(0).max(99),
    }),
  ),
  cats: z.array(
    z.object({
      name: z.string().trim().min(1).max(80),
      budget: money.nonnegative(),
    }),
  ),
});

/**
 * Onboarding is the one payload that carries the cadence and the next payday
 * together, so it is the one place the pair can be checked against each other.
 * It is checked here rather than only in the browser because a `min`/`max` on
 * a date input is a suggestion — the request behind it is what actually
 * decides what the runway is computed from.
 */
export const onboardingCompleteSchema = onboardingCompleteFields.superRefine((body, ctx) => {
  const used = new Set(['uncategorized']);
  body.cats.forEach(({name}, i) => {
    const key = name.trim().toLowerCase();
    if (used.has(key))
      ctx.addIssue({
        code: 'custom',
        path: ['cats', i, 'name'],
        message: 'Choose a unique category name',
      });
    used.add(key);
  });
  const problem = nextPayProblem(body.nextPay, body.cadence, new Date());
  if (problem) ctx.addIssue({code: z.ZodIssueCode.custom, path: ['nextPay'], message: problem});
});

export const refundSchema = z.object({
  amount: money.positive().multipleOf(0.01),
  requestId: z.string().min(1).max(100),
});
export const txnCategoryPatchSchema = z
  .object({
    categoryId: z.string().min(1).optional(),
    category: z.string().trim().min(1).optional(),
  })
  .refine((v) => !!(v.categoryId || v.category));

export const cardLogPaymentSchema = z.object({
  amount: money.positive(),
  source: z.string().min(1).default('checking'),
});

export type ProfilePatch = z.infer<typeof profilePatchSchema>;
export type AccountUpsert = z.infer<typeof accountUpsertSchema>;
export type BillCreate = z.infer<typeof billCreateSchema>;
export type BillPatch = z.infer<typeof billPatchSchema>;
export type CategoryUpsert = z.infer<typeof categoryUpsertSchema>;
export type GoalCreate = z.infer<typeof goalCreateSchema>;
export type GoalPatch = z.infer<typeof goalPatchSchema>;
export type CardUpsert = z.infer<typeof cardUpsertSchema>;
export type ExpenseCreate = z.infer<typeof expenseCreateSchema>;
export type CrunchLock = z.infer<typeof crunchLockSchema>;
export type LoanCreate = z.infer<typeof loanCreateSchema>;
export type PlannerStart = z.infer<typeof plannerStartSchema>;
export type OnboardingComplete = z.infer<typeof onboardingCompleteSchema>;
