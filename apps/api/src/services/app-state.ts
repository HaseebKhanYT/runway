import type {Account, Bill, Card, Category, Goal, Prisma, Profile, Txn} from '@prisma/client';
import {midnight, MS_PER_DAY, parseCadence, type AppState, type CardReward} from '@runway/shared';
import type {PrismaTx} from '../lib/db';
import {prisma} from '../lib/db';

export async function ensureUser(userId: string): Promise<void> {
  await prisma.profile.upsert({
    where: {userId},
    update: {},
    create: {userId},
  });
}

export const spendKinds = ['expense', 'bill', 'refund'];
const previewSize = 20;

/** Load the user's rows and serialize them into the wire AppState. */
export async function loadState(userId: string, db: PrismaTx = prisma): Promise<AppState> {
  // Do not mix pre-payment balances with post-payment category aggregates.
  if (db === prisma)
    return prisma.$transaction((tx) => loadState(userId, tx), {isolationLevel: 'RepeatableRead'});
  const today = new Date();
  const profile = await db.profile.findUniqueOrThrow({where: {userId}});
  // Record deletion never reverses a posting. Only the hidden subtotal filters by visibility.
  const spending = {userId, cycleIndex: profile.cycleIndex, kind: {in: spendKinds}};
  const sums = async (where: Prisma.TxnWhereInput) => {
    const groups = await db.txn.groupBy({by: ['categoryId'], where, _sum: {amount: true}});
    return new Map(groups.map((g) => [g.categoryId, -toNumber(g._sum.amount) || 0]));
  };
  const [spent, hiddenSpent, accounts, bills, cats, txns, deletedTxns, goals, cards, settlements] =
    await Promise.all([
      sums(spending),
      sums({...spending, OR: [{deletedAt: {not: null}}, {purged: true}]}),
      db.account.findMany({where: {userId}, orderBy: [{name: 'asc'}, {id: 'asc'}]}),
      db.bill.findMany({where: {userId}, orderBy: [{dueDate: 'asc'}, {id: 'asc'}]}),
      db.category.findMany({where: {userId}, orderBy: [{sortOrder: 'asc'}, {id: 'asc'}]}),
      db.txn.findMany({
        take: previewSize,
        where: {userId, purged: false, deletedAt: null},
        orderBy: [{postedAt: 'desc'}, {id: 'desc'}],
      }),
      db.txn.findMany({
        take: previewSize,
        where: {userId, purged: false, deletedAt: {not: null}},
        orderBy: [{deletedAt: 'desc'}, {id: 'desc'}],
      }),
      db.goal.findMany({where: {userId}, orderBy: [{name: 'asc'}, {id: 'asc'}]}),
      db.card.findMany({where: {userId}, orderBy: [{balance: 'desc'}, {id: 'desc'}]}),
      db.txn.groupBy({
        by: ['cardId'],
        where: {userId, cycleIndex: profile.cycleIndex, kind: 'settlement'},
        _sum: {amount: true, installments: true, reserveApplied: true},
      }),
    ]);
  const payments = new Map(
    settlements.map(({cardId, _sum}) => [
      cardId,
      {
        paid: -toNumber(_sum.amount),
        months: _sum.installments ?? 0,
        reserveApplied: toNumber(_sum.reserveApplied),
      },
    ]),
  );
  // Only the latest settlement can be undone. Don't fall back to an older
  // payment when the latest is hidden, purged or owned by Bills.
  const manualPayments = new Map<string, AppState['cards'][number]['manualPayment']>();
  if (cards.length && payments.size) {
    const linked = new Set(bills.map((b) => b.paymentId));
    const latest = await db.txn.findMany({
      where: {userId, cycleIndex: profile.cycleIndex, kind: 'settlement'},
      distinct: ['cardId'],
      orderBy: [{postedAt: 'desc'}, {id: 'desc'}],
      select: {id: true, cardId: true, amount: true, postedAt: true, deletedAt: true, purged: true},
    });
    for (const p of latest) {
      if (p.cardId && !p.deletedAt && !p.purged && !linked.has(p.id))
        manualPayments.set(p.cardId, {
          id: p.id,
          amount: -toNumber(p.amount),
          postedAt: p.postedAt.toISOString(),
        });
    }
  }
  return serializeState(
    {
      manualPayments,
      payments,
      spent,
      hiddenSpent,
      profile,
      accounts,
      bills,
      cats,
      txns,
      deletedTxns,
      goals,
      cards,
    },
    today,
  );
}

function toNumber(d: Prisma.Decimal | null): number {
  return d == null ? 0 : Number(d);
}

function isoDate(d: Date | null): string | null {
  if (!d) return null;
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${d.getUTCFullYear()}-${m}-${day}`;
}

/**
 * Whole days from `today` to the transaction's posted date (0 today, -1
 * yesterday), compared at local midnights on both sides — the same frame
 * `daysUntil` uses for bills. Mixing UTC parts for one side used to shift
 * evening transactions into "tomorrow" for negative-UTC-offset zones.
 */
function daysFromToday(postedAt: Date, today: Date): number {
  return Math.round((midnight(postedAt) - midnight(today)) / MS_PER_DAY);
}

interface Rows {
  manualPayments: Map<string, AppState['cards'][number]['manualPayment']>;
  payments: Map<string | null, AppState['cards'][number]['cyclePayments']>;
  spent: Map<string | null, number>;
  hiddenSpent: Map<string | null, number>;
  profile: Profile;
  accounts: Account[];
  bills: Bill[];
  cats: Category[];
  txns: Txn[];
  deletedTxns: Txn[];
  goals: Goal[];
  cards: Card[];
}

/** Prisma rows -> the wire AppState consumed by web and shared math. */
function serializeState(rows: Rows, today: Date): AppState {
  const {profile} = rows;
  const fallback = rows.cats.find((c) => c.locked)?.id ?? null;
  const serialize = txnSerializer(rows, today);
  return {
    profile: {
      name: profile.name,
      cycleIndex: profile.cycleIndex,
      cycleStart: profile.cycleStart.toISOString(),
      cycleFraction: Number(profile.cycleFraction),
      email: profile.email,
      // `Profile.cadence` is an unconstrained text column, so a cast here would
      // hand the runway math a string it silently treats as biweekly. Parsing
      // fails the request instead — wrong money is worse than no money.
      cadence: parseCadence(profile.cadence),
      nextPay: isoDate(profile.nextPay),
      payAmount: toNumber(profile.payAmount),
      primaryName: profile.primaryName,
      primaryBalance: toNumber(profile.primaryBalance),
      primaryLogo: profile.primaryLogo,
      notifBills: profile.notifBills,
      notifWeekly: profile.notifWeekly,
      onboarded: profile.onboardedAt != null,
    },
    accounts: rows.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type as AppState['accounts'][number]['type'],
      balance: toNumber(a.balance),
      logo: a.logo,
    })),
    bills: rows.bills.map((b) => {
      const due = isoDate(b.dueDate) ?? '1970-01-01';
      return {
        id: b.id,
        categoryId: b.categoryId ?? (b.cardId ? null : fallback),
        name: b.name,
        amount: toNumber(b.amount),
        kind: b.kind as AppState['bills'][number]['kind'],
        dueDate: due,
        cycle: b.cycle as 'monthly' | 'yearly',
        paid: b.paid,
        canUnpay: b.paid && !!b.paymentId,
        payFrom: b.payFrom,
        cardId: b.cardId,
        oneTime: b.oneTime,
        personal: b.personal,
        lender: b.lender,
      };
    }),
    cats: rows.cats.map((c) => ({
      id: c.id,
      name: c.name,
      budget: toNumber(c.budget),
      spent: rows.spent.get(c.id) ?? 0,
      hiddenSpent: rows.hiddenSpent.get(c.id) ?? 0,
      color: c.color,
      locked: c.locked,
      sortOrder: c.sortOrder,
    })),
    txns: rows.txns.map(serialize),
    deletedTxns: rows.deletedTxns.map(serialize),
    goals: rows.goals.map((g) => ({
      id: g.id,
      name: g.name,
      target: toNumber(g.target),
      saved: toNumber(g.saved),
      per: toNumber(g.per),
      note: g.note,
      due: isoDate(g.due),
      necessity: g.necessity,
      paused: g.paused,
      behind: g.behind,
      financed: toNumber(g.financed),
      financedFrom: g.financedFrom,
      earnMonthly: toNumber(g.earnMonthly),
    })),
    cards: rows.cards.map((c) => ({
      id: c.id,
      name: c.name,
      apr: toNumber(c.apr),
      purchaseReserve: toNumber(c.purchaseReserve),
      cyclePayments: rows.payments.get(c.id),
      manualPayment: rows.manualPayments.get(c.id),
      extraPay: toNumber(c.extraPay),
      limit: toNumber(c.limit),
      balance: toNumber(c.balance),
      dueDay: c.dueDay,
      minPay: c.minPay == null ? null : toNumber(c.minPay),
      payInFull: c.payInFull,
      planInstallment: toNumber(c.planInstallment),
      planMonthsLeft: c.planMonthsLeft,
      rewards: (c.rewards as unknown as CardReward[]) ?? [],
      promoRate: c.promoRate == null ? null : toNumber(c.promoRate),
      promoEnd: isoDate(c.promoEnd),
      balanceUpdatedAt: c.balanceUpdatedAt.toISOString(),
    })),
  };
}

type Labels = {
  profile: Pick<Profile, 'primaryName'>;
  cats: {id: string; name: string}[];
  accounts: {id: string; name: string}[];
  cards: {id: string; name: string}[];
};
export function txnSerializer(rows: Labels, today: Date) {
  const categories = new Map(rows.cats.map((c) => [c.id, c.name]));
  const sources = new Map([...rows.accounts, ...rows.cards].map((s) => [s.id, s.name]));
  sources.set('checking', rows.profile.primaryName);
  return (t: Txn): AppState['txns'][number] => ({
    id: t.id,
    label: t.label,
    amount: toNumber(t.amount),
    categoryId: t.categoryId,
    kind: t.kind as AppState['txns'][number]['kind'],
    cycleIndex: t.cycleIndex,
    refunded: toNumber(t.refunded),
    originalId: t.originalId,
    needsReview: t.needsReview,
    cat:
      t.categoryId && spendKinds.includes(t.kind) ? (categories.get(t.categoryId) ?? t.cat) : t.cat,
    postedAt: t.postedAt.toISOString(),
    off: daysFromToday(t.postedAt, today),
    sourceId: t.sourceId,
    src: t.sourceId ? (sources.get(t.sourceId) ?? t.src) : t.src,
    cardId: t.cardId,
    billId: t.billId,
  });
}
