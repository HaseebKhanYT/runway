import {cardUpsertSchema, type CardReward} from '@runway/shared';

export interface CardForm {
  cardId: string | null;
  name: string;
  aprRaw: string;
  limitRaw: string;
  balanceRaw: string;
  balanceTouched: boolean;
  dueRaw: string;
  minPayRaw: string;
  extraPayRaw?: string;
  payInFull: boolean;
  rewards: CardReward[];
  rewardRateRaw: string;
  rewardCatRaw: string;
  promoOn: boolean;
  promoAprRaw: string;
  promoMonthsRaw: string;
}

/**
 * A field a refusal can be shown against. `form` is the catch-all for a schema
 * issue on a path with no copy of its own — an unusable payload still has to
 * block the button, so nothing may fall through to a silent 400.
 */
export type CardFormField =
  | 'name'
  | 'apr'
  | 'limit'
  | 'balance'
  | 'dueDay'
  | 'minPay'
  | 'extraPay'
  | 'promoRate'
  | 'promoMonths'
  | 'form';

const problemCopy: Record<CardFormField, string> = {
  name: 'Nicknames stop at 120 characters.',
  apr: 'APR runs from 0 to 99%.',
  limit: 'That’s not a number.',
  balance: 'That’s not a number.',
  dueDay: 'Pick a day from 1 to 31.',
  extraPay: 'Enter a nonnegative monthly amount.',
  minPay: '$0 isn’t a payment — leave it blank and we’ll pencil in a minimum.',
  promoRate: 'A promo APR runs from 0 to 99%.',
  promoMonths: 'A promo runs 1 to 60 months.',
  form: 'Something in here is outside what we can save.',
};

export interface CardPayload {
  name: string;
  apr: number;
  limit: number;
  balance?: number;
  dueDay: number | null;
  minPay: number | null;
  extraPay?: number;
  payInFull: boolean;
  rewards: CardReward[];
  promoRate: number | null;
  promoMonths: number | null;
}

/** Request body for `POST /cards` and `PATCH /cards/:id`. */
export function cardPayload(form: CardForm): CardPayload {
  return {
    name: form.name.trim(),
    apr: parseFloat(form.aprRaw) || 0,
    limit: parseFloat(form.limitRaw) || 0,
    // An edit leaves the balance key off entirely unless the user typed in that
    // field. `apps/api/src/routes/cards.ts:54` refreshes `balanceUpdatedAt` only
    // when a balance is actually supplied, and sending the key unconditionally
    // meant the guard could never fire: renaming a card told the server the
    // figure had just been re-checked, and the ⚠ asking for the new statement
    // disappeared with the old balance still on file (#160). Creation keeps
    // sending it — the non-partial POST schema requires a balance.
    ...(form.cardId !== null && !form.balanceTouched
      ? {}
      : {balance: parseFloat(form.balanceRaw) || 0}),
    dueDay: form.dueRaw ? Math.min(31, Math.max(1, parseInt(form.dueRaw, 10))) : null,
    minPay: form.payInFull ? null : form.minPayRaw ? parseFloat(form.minPayRaw) : null,
    ...(form.extraPayRaw === undefined
      ? {}
      : {extraPay: form.payInFull ? 0 : Number(form.extraPayRaw)}),
    payInFull: form.payInFull,
    rewards: form.rewards,
    promoRate: form.promoOn ? parseFloat(form.promoAprRaw) || 0 : null,
    promoMonths: form.promoOn && form.promoMonthsRaw ? parseInt(form.promoMonthsRaw, 10) : null,
  };
}

/**
 * True while the form is still missing what it cannot be submitted without.
 * A card needs a nickname and a limit above zero; everything else has a
 * defensible default. Missing is not the same as refused — a half-typed form
 * is not an error, so this only disables the button and says nothing.
 */
export function cardFormIncomplete(f: CardForm): boolean {
  return !f.name.trim() || !(parseFloat(f.limitRaw) > 0);
}

function fieldFor(path: string | number | undefined): CardFormField {
  return typeof path === 'string' && path in problemCopy ? (path as CardFormField) : 'form';
}

/**
 * Per-field refusals, derived from `cardUpsertSchema` rather than restated —
 * the bounds the server enforces are the bounds the form shows, and they can
 * only ever be one set.
 *
 * The parse runs on the payload object, before `JSON.stringify` sees it. That
 * ordering is the point: serialisation turns a `NaN` minimum payment (a lone
 * `.` in the box) into `null`, so the server is handed a card whose payment
 * has quietly been erased and answers 200. Only a check on this side of the
 * wire can catch it.
 */
export function cardFormProblems(f: CardForm): Partial<Record<CardFormField, string>> {
  // Judged by the schema the request will meet: `PATCH /cards/:id` validates
  // with `.partial()`, which is what lets an untouched edit leave the balance
  // off (#160). The full schema would refuse every one of those edits here.
  const schema = f.cardId === null ? cardUpsertSchema : cardUpsertSchema.partial();
  const parsed = schema.safeParse(cardPayload(f));
  if (parsed.success) return {};

  const incomplete = cardFormIncomplete(f);
  const problems: Partial<Record<CardFormField, string>> = {};
  for (const issue of parsed.error.issues) {
    const field = fieldFor(issue.path[0]);
    // An empty nickname or limit is the form being unfinished, not wrong.
    if (incomplete && (field === 'name' || field === 'limit')) continue;
    problems[field] = problemCopy[field];
  }
  return problems;
}
