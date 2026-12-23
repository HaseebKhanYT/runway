'use client';

import {useUser} from '@clerk/nextjs';
import {
  monthlyPlan,
  maxDaysToPayday,
  nextPayProblem,
  toIsoDate,
  type Cadence,
} from '@runway/shared';
import {parseAprInput} from '../../lib/apr-input';
import {submitOnce} from '../../lib/category-ui';
import {budgetWarning, categoryPlan, catRowProblem} from '../../lib/onboarding-budgets';
import {CADENCE_LABELS, CADENCE_OPTIONS, formatMoney, ordinalSuffix} from '../../lib/format';
import {useRef, useState} from 'react';
import {onboardingBalance, onboardingPaycheck} from '../../lib/onboarding-money';
import {billRowProblem, cardRowProblem, type RowProblem} from '../../lib/onboarding-rows';
import {describeOnboardingFailure} from '../../lib/onboarding-submit';
import {useFlow} from '../../lib/queries';
import {BrandMark} from '../brand/brand-mark';
import ui from '../ui/ui.module.css';

const SUB_PRESETS = [
  {name: 'Netflix', amount: 15.49},
  {name: 'Spotify', amount: 11.99},
  {name: 'iCloud+', amount: 2.99},
  {name: 'YouTube Premium', amount: 13.99},
  {name: 'Disney+', amount: 9.99},
  {name: 'Gym', amount: 35},
];

const CAT_PRESETS = [
  {key: 'eat', name: 'Eating out', budget: 120},
  {key: 'gro', name: 'Groceries', budget: 300},
  {key: 'tra', name: 'Transit', budget: 60},
  {key: 'fun', name: 'Fun', budget: 80},
  {key: 'per', name: 'Personal', budget: 60},
  {key: 'cof', name: 'Coffee', budget: 40},
  {key: 'sho', name: 'Shopping', budget: 90},
];

interface ObBill {
  name: string;
  amount: number;
  dueDay: number;
  kind: 'survival' | 'subscription';
}

interface ObCard {
  name: string;
  balance: number;
  limit: number;
  apr: number;
}

/**
 * One row of step 5's category list (#74). `key` is the preset's key, or
 * `custom-N` for a row the user named — it exists so a row keeps its React
 * identity across removals of the rows above it, which an index would not.
 */
interface ObCat {
  key: string;
  name: string;
  budgetRaw: string;
}

/**
 * Stable ids, because the message element is always in the DOM: an input
 * points at it with `aria-describedby` only while it has something to say.
 */
const BALANCE_PROBLEM_ID = 'onboarding-balance-problem';
const PAY_PROBLEM_ID = 'onboarding-pay-problem';
const BILL_PROBLEM_ID = 'onboarding-bill-problem';
const CARD_PROBLEM_ID = 'onboarding-card-problem';
const CAT_PROBLEM_ID = 'onboarding-cat-problem';

/** Matches the font size of the hint line each of the balance and pay steps already has. */
const problemStyle = {fontSize: 12, color: 'var(--danger)', lineHeight: 1.45};

/** The bill and card rows sit over an 11.5px hint, so their messages match it. */
const rowProblemStyle = {fontSize: 11.5, color: 'var(--danger)', lineHeight: 1.45};

/** Six-step first-run flow (catalog §1.9). `onExit` present = launched from Settings. */
export function Onboarding({onExit}: {onExit?: () => void}) {
  const {user} = useUser();
  const [step, setStep] = useState(0);
  const [balanceRaw, setBalanceRaw] = useState('');
  const [balanceProblem, setBalanceProblem] = useState<string | null>(null);
  const [payRaw, setPayRaw] = useState('');
  const [payProblem, setPayProblem] = useState<string | null>(null);
  const [cadence, setCadence] = useState<Cadence>('biweekly');
  const [nextPay, setNextPay] = useState('');
  const [bills, setBills] = useState<ObBill[]>([]);
  const [billName, setBillName] = useState('');
  const [billAmountRaw, setBillAmountRaw] = useState('');
  const [billDueRaw, setBillDueRaw] = useState('');
  const [billProblem, setBillProblem] = useState<RowProblem | null>(null);
  const [cards, setCards] = useState<ObCard[]>([]);
  const [cardName, setCardName] = useState('');
  const [cardOweRaw, setCardOweRaw] = useState('');
  const [cardLimitRaw, setCardLimitRaw] = useState('');
  const [cardAprRaw, setCardAprRaw] = useState('');
  const [cardProblem, setCardProblem] = useState<RowProblem | null>(null);
  // The three presets step 5 has always pre-picked, carried as rows now that
  // every budget is editable and a row can be one the user named (#74).
  const [cats, setCats] = useState<ObCat[]>(() =>
    CAT_PRESETS.filter((p) => p.key === 'eat' || p.key === 'gro' || p.key === 'tra').map((p) => ({
      key: p.key,
      name: p.name,
      budgetRaw: String(p.budget),
    })),
  );
  const [catName, setCatName] = useState('');
  const [draftBudget, setDraftBudget] = useState('');
  const [attemptedAdd, setAttemptedAdd] = useState(false);
  const nextCustomCat = useRef(0);

  // `parseFloat` was reading a valid prefix and discarding the rest, so a
  // typeable `1.2.3` became 1.2 in the gate and again in the payload (#57).
  const balanceAmount = onboardingBalance(balanceRaw);
  const payAmount = onboardingPaycheck(payRaw);

  const {rows, total, draftProblem} = categoryPlan(cats, catName, draftBudget);
  const catProblem = draftProblem ?? (attemptedAdd ? catRowProblem(catName, draftBudget) : null);

  const finishing = useRef(false);
  const complete = useFlow<NonNullable<typeof rows>>((categories) => ({
    path: '/onboarding/complete',
    json: {
      // The value that was judged, not a second parse of the same string.
      balance: balanceAmount.status === 'ok' ? balanceAmount.value : 0,
      pay: payAmount.status === 'ok' ? payAmount.value : 0,
      cadence,
      nextPay,
      name: user?.fullName ?? undefined,
      email: user?.primaryEmailAddress?.emailAddress ?? undefined,
      bills,
      cards,
      cats: categories,
    },
  }));

  const billsSum = bills.reduce((s, b) => s + b.amount, 0);
  const monthly =
    total !== null && payAmount.status === 'ok'
      ? monthlyPlan(total, billsSum, payAmount.value, cadence)
      : null;
  const cardsOwed = cards.reduce((s, c) => s + c.balance, 0);

  // Soft, not a refusal (#74): a user whose plans outgrow their income is
  // exactly who the runway number is for. Only sayable when step 2's pay
  // field still reads as a paycheck.
  const overspendWarning =
    payAmount.status === 'ok' && total !== null
      ? budgetWarning(total, billsSum, payAmount.value, cadence)
      : null;

  // A refusal used to be a bare `return`, so a row with a field missing just
  // did not appear and nothing said why (#58). Name the field instead.
  const addBill = () => {
    const problem = billRowProblem(billName, billAmountRaw);
    if (problem) {
      setBillProblem(problem);
      return;
    }
    setBillProblem(null);
    const amount = parseFloat(billAmountRaw) || 0;
    const dueDay = Math.min(31, Math.max(1, parseInt(billDueRaw, 10) || 1));
    setBills([...bills, {name: billName.trim(), amount, dueDay, kind: 'survival'}]);
    setBillName('');
    setBillAmountRaw('');
    setBillDueRaw('');
  };

  const addCard = () => {
    const problem = cardRowProblem(cardName, cardLimitRaw);
    if (problem) {
      setCardProblem(problem);
      return;
    }
    setCardProblem(null);
    const owe = parseFloat(cardOweRaw) || 0;
    const limit = parseFloat(cardLimitRaw) || 0;
    // Guarded here and not only on the button: the APR input adds on Enter,
    // which a disabled button would not stop (#59).
    if (aprInput.status === 'invalid') return;
    setCards([...cards, {name: cardName.trim(), balance: owe, limit, apr: aprInput.value}]);
    setCardName('');
    setCardOweRaw('');
    setCardLimitRaw('');
    setCardAprRaw('');
  };

  const toggleSub = (preset: {name: string; amount: number}) => {
    const existing = bills.find((b) => b.kind === 'subscription' && b.name === preset.name);
    if (existing) {
      setBills(bills.filter((b) => b !== existing));
    } else {
      setBills([
        ...bills,
        {name: preset.name, amount: preset.amount, dueDay: 15, kind: 'subscription'},
      ]);
    }
  };

  // Picking a preset is toggling the same row list the chips render from, so
  // the chip and the editable row cannot disagree about what is picked (#74).
  const togglePreset = (preset: {key: string; name: string; budget: number}) => {
    const existing = cats.find((c) => c.name.toLowerCase() === preset.name.toLowerCase());
    if (existing) {
      setCats(cats.filter((c) => c !== existing));
    } else {
      setCats([...cats, {key: preset.key, name: preset.name, budgetRaw: String(preset.budget)}]);
    }
  };

  // The same rules `onboardingCompleteSchema` will apply at the far end of the
  // submit, said here at the row — the pattern `billRowProblem` set (#58).
  const addCat = () => {
    const problem = draftProblem ?? catRowProblem(catName, draftBudget);
    if (problem) {
      setAttemptedAdd(true);
      return;
    }
    setAttemptedAdd(false);
    nextCustomCat.current += 1;
    setCats([
      ...cats,
      {
        key: `custom-${nextCustomCat.current}`,
        name: catName.trim(),
        budgetRaw: draftBudget,
      },
    ]);
    setCatName('');
    setDraftBudget('');
  };

  // The same rule the API enforces, so the form explains the refusal here
  // instead of the request failing after five more steps of setup.
  const today = new Date();
  const payDateProblem = nextPay ? nextPayProblem(nextPay, cadence, today) : null;
  const payScheduleLine = payDateProblem
    ? payDateProblem
    : nextPay
      ? `${CADENCE_LABELS[cadence]} · next on ${new Date(nextPay + 'T00:00:00').toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric'})}. On payday the app asks whether it landed.`
      : 'Pick the date your next paycheck lands so Runway can count down to it.';
  // Step 4's APR rides in the same request and is capped by the same schema.
  const aprInput = parseAprInput(cardAprRaw);

  // A blank field leaves Next disabled, exactly as before. Text that cannot be
  // read as an amount now says so instead of advancing on a truncated number.
  const leaveBalance = () => {
    if (balanceAmount.status === 'problem') {
      setBalanceProblem(balanceAmount.message);
      return;
    }
    if (balanceAmount.status === 'ok') setStep(2);
  };

  const leavePay = () => {
    if (payAmount.status === 'problem') {
      setPayProblem(payAmount.message);
      return;
    }
    if (payAmount.status === 'ok' && nextPay && !payDateProblem) setStep(3);
  };

  // Nothing else reads the completion mutation's failure: `useFlow`'s `onError`
  // only rolls back an optimistic patch, and this call site passes none, so
  // every refusal was silent until it was rendered here (#54).
  const submitFailure = complete.isError ? describeOnboardingFailure(complete.error) : null;

  const stepCard = (heading: string, sub: string, body: React.ReactNode) => (
    <div
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 22,
        padding: 26,
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      <div style={{display: 'flex', alignItems: 'center', gap: 12}}>
        <button
          onClick={() => {
            // A refusal the user has gone back to fix must not still be sitting
            // under the button when they return to step 5.
            complete.reset();
            setStep(step - 1);
          }}
          disabled={complete.isPending}
          aria-label="Back"
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: 'var(--chip)',
            fontSize: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ‹
        </button>
        <div style={{fontSize: 12, fontWeight: 650, letterSpacing: '.6px', color: 'var(--muted)'}}>
          STEP {step} OF 5
        </div>
        <div style={{display: 'flex', gap: 4, marginLeft: 'auto'}}>
          {[1, 2, 3, 4, 5].map((n) => (
            <span
              key={n}
              style={{
                width: 22,
                height: 4,
                borderRadius: 3,
                background: n <= step ? 'var(--ink)' : 'var(--border-input)',
              }}
            />
          ))}
        </div>
      </div>
      <div>
        <div style={{fontSize: 20, fontWeight: 700, letterSpacing: '-.3px'}}>{heading}</div>
        <div style={{fontSize: 12.5, color: 'var(--muted)', marginTop: 4, lineHeight: 1.45}}>
          {sub}
        </div>
      </div>
      {body}
    </div>
  );

  const bigMoneyInput = (
    value: string,
    onChange: (v: string) => void,
    placeholder: string,
    onEnter: () => void,
    problem: string | null,
    problemId: string,
  ) => (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 8,
          borderBottom: '2px solid var(--ink)',
          paddingBottom: 8,
        }}
      >
        <span style={{fontSize: 22, fontWeight: 600, color: 'var(--muted)'}}>$</span>
        <input
          autoFocus
          inputMode="decimal"
          placeholder={placeholder}
          value={value}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? problemId : undefined}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && onEnter()}
          className="tnum"
          style={{
            fontSize: 30,
            fontWeight: 700,
            border: 'none',
            outline: 'none',
            background: 'transparent',
            width: '100%',
            color: 'var(--ink)',
          }}
        />
      </div>
      {/* Always mounted, so the text arriving is what gets announced. */}
      <div id={problemId} role="alert" style={{...problemStyle, marginTop: problem ? 8 : 0}}>
        {problem ?? ''}
      </div>
    </div>
  );

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--bg)',
        zIndex: 70,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: 24,
        overflowY: 'auto',
      }}
    >
      <div
        style={{
          width: 'min(440px,100%)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 16,
          marginTop: 'auto',
          marginBottom: 'auto',
          animation: 'fadeUp .25s ease-out',
        }}
      >
        {step === 0 && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 16,
              textAlign: 'center',
            }}
          >
            <BrandMark size={56} stroke={4} />
            <div style={{fontSize: 34, fontWeight: 700, letterSpacing: '-.8px'}}>Runway</div>
            <div
              style={{
                fontSize: 15.5,
                lineHeight: 1.55,
                color: 'var(--ink-2)',
                maxWidth: 300,
              }}
            >
              One number tells you what&apos;s safe to spend, every day — after bills, after goals.
            </div>
            <button
              className={ui.btnAccent}
              style={{width: 'auto', padding: '14px 44px', borderRadius: 14}}
              onClick={() => setStep(1)}
            >
              Get started
            </button>
            <div style={{fontSize: 12, color: 'var(--muted-2)'}}>
              Takes about 2 minutes · no bank login — ever
            </div>
          </div>
        )}

        {step === 1 &&
          stepCard(
            "What's in your account right now?",
            '',
            <>
              {bigMoneyInput(
                balanceRaw,
                (v) => {
                  setBalanceRaw(v);
                  setBalanceProblem(null);
                },
                '6,000',
                leaveBalance,
                balanceProblem,
                BALANCE_PROBLEM_ID,
              )}
              <div style={{fontSize: 12, color: 'var(--muted)'}}>
                Check your bank app. Close is fine, you can fix it later.
              </div>
              <button
                className={ui.btnPrimary}
                disabled={balanceAmount.status === 'blank'}
                onClick={leaveBalance}
              >
                Next
              </button>
            </>,
          )}

        {step === 2 &&
          stepCard(
            "What's your paycheck?",
            'Your take-home pay after taxes. This sets how long your runway lasts.',
            <>
              {bigMoneyInput(
                payRaw,
                (v) => {
                  setPayRaw(v);
                  setPayProblem(null);
                },
                '1,700',
                leavePay,
                payProblem,
                PAY_PROBLEM_ID,
              )}
              <div>
                <div className={ui.label}>HOW OFTEN</div>
                <div style={{display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 7}}>
                  {CADENCE_OPTIONS.map(([value, label]) => (
                    <button
                      key={value}
                      className={cadence === value ? ui.chipActive : ui.chip}
                      style={{textAlign: 'center'}}
                      onClick={() => setCadence(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className={ui.label}>NEXT PAYDAY</div>
                <input
                  type="date"
                  className={ui.input}
                  value={nextPay}
                  min={toIsoDate(today)}
                  max={toIsoDate(today, maxDaysToPayday(cadence))}
                  aria-invalid={payDateProblem !== null}
                  onChange={(e) => setNextPay(e.target.value)}
                />
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: payDateProblem ? 'var(--danger)' : 'var(--muted)',
                  lineHeight: 1.45,
                }}
              >
                {payScheduleLine}
              </div>
              <button
                className={ui.btnPrimary}
                disabled={payAmount.status === 'blank' || !nextPay || payDateProblem !== null}
                onClick={leavePay}
              >
                Next
              </button>
            </>,
          )}

        {step === 3 &&
          stepCard(
            'What has to get paid?',
            'Rent, utilities, subscriptions — add the big ones; the rest can wait.',
            <>
              {bills.length > 0 && (
                <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
                  {bills.map((b, i) => (
                    <div
                      key={`${b.name}-${i}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        border: '1px solid var(--border)',
                        borderRadius: 11,
                        padding: '9px 12px',
                      }}
                    >
                      <span style={{fontSize: 13.5, fontWeight: 600, flex: 1}}>{b.name}</span>
                      <span className="tnum" style={{fontSize: 12, color: 'var(--muted)'}}>
                        {b.kind === 'subscription'
                          ? `sub · ${formatMoney(b.amount)}`
                          : `due the ${b.dueDay}${ordinalSuffix(b.dueDay)} · ${formatMoney(b.amount)}`}
                      </span>
                      <button
                        className={ui.iconBtn}
                        style={{width: 22, height: 22}}
                        aria-label={`Remove ${b.name}`}
                        onClick={() => setBills(bills.filter((x) => x !== b))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div>
                <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                  <input
                    className={ui.input}
                    style={{flex: '2 1 120px'}}
                    placeholder="Rent, electric…"
                    value={billName}
                    aria-invalid={billProblem?.field === 'name'}
                    aria-describedby={billProblem?.field === 'name' ? BILL_PROBLEM_ID : undefined}
                    onChange={(e) => {
                      setBillName(e.target.value);
                      setBillProblem(null);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && addBill()}
                  />
                  <input
                    className={`${ui.input} tnum`}
                    style={{flex: '1 1 70px'}}
                    inputMode="decimal"
                    placeholder="950"
                    value={billAmountRaw}
                    aria-invalid={billProblem?.field === 'amount'}
                    aria-describedby={billProblem?.field === 'amount' ? BILL_PROBLEM_ID : undefined}
                    onChange={(e) => {
                      setBillAmountRaw(e.target.value.replace(/[^0-9.]/g, ''));
                      setBillProblem(null);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && addBill()}
                  />
                  <input
                    className={`${ui.input} tnum`}
                    style={{flex: '1 1 70px'}}
                    inputMode="numeric"
                    placeholder="due 15"
                    value={billDueRaw}
                    onChange={(e) => {
                      setBillDueRaw(e.target.value.replace(/[^0-9]/g, ''));
                      setBillProblem(null);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && addBill()}
                  />
                  <button className={ui.btnGhost} onClick={addBill}>
                    Add
                  </button>
                </div>
                {/* Always mounted, so the text arriving is what gets announced. */}
                <div
                  id={BILL_PROBLEM_ID}
                  role="alert"
                  style={{...rowProblemStyle, marginTop: billProblem ? 6 : 0}}
                >
                  {billProblem?.message ?? ''}
                </div>
              </div>
              <div>
                <div className={ui.label}>ONE-TAP SUBSCRIPTIONS</div>
                <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
                  {SUB_PRESETS.map((preset) => {
                    const on = bills.some(
                      (b) => b.kind === 'subscription' && b.name === preset.name,
                    );
                    return (
                      <button
                        key={preset.name}
                        className={on ? ui.chipActive : ui.chip}
                        onClick={() => toggleSub(preset)}
                      >
                        {on ? `${preset.name} ✓` : `${preset.name} $${preset.amount}`}
                      </button>
                    );
                  })}
                </div>
              </div>
              <button className={ui.btnPrimary} onClick={() => setStep(4)}>
                {bills.length > 0
                  ? `Next — ${bills.length} bill${bills.length === 1 ? '' : 's'} · ${formatMoney(billsSum)}`
                  : 'Next — skip for now'}
              </button>
            </>,
          )}

        {step === 4 &&
          stepCard(
            'Any credit cards?',
            "Add what you owe so Runway can plan payments and keep them off your safe-to-spend. Skip if you don't carry a balance.",
            <>
              {cards.length > 0 && (
                <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
                  {cards.map((card, i) => (
                    <div
                      key={`${card.name}-${i}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        border: '1px solid var(--border)',
                        borderRadius: 11,
                        padding: '9px 12px',
                      }}
                    >
                      <span style={{fontSize: 13.5, fontWeight: 600, flex: 1}}>{card.name}</span>
                      <span className="tnum" style={{fontSize: 12, color: 'var(--muted)'}}>
                        {formatMoney(card.balance)} / {formatMoney(card.limit)} · {card.apr}% APR
                      </span>
                      <button
                        className={ui.iconBtn}
                        style={{width: 22, height: 22}}
                        aria-label={`Remove ${card.name}`}
                        onClick={() => setCards(cards.filter((x) => x !== card))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                <input
                  className={ui.input}
                  style={{flex: '2 1 120px'}}
                  placeholder="Card nickname…"
                  value={cardName}
                  aria-invalid={cardProblem?.field === 'name'}
                  aria-describedby={cardProblem?.field === 'name' ? CARD_PROBLEM_ID : undefined}
                  onChange={(e) => {
                    setCardName(e.target.value);
                    setCardProblem(null);
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && addCard()}
                />
                <input
                  className={`${ui.input} tnum`}
                  style={{flex: '1 1 70px'}}
                  inputMode="decimal"
                  placeholder="owe"
                  value={cardOweRaw}
                  onChange={(e) => {
                    setCardOweRaw(e.target.value.replace(/[^0-9.]/g, ''));
                    setCardProblem(null);
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && addCard()}
                />
                <input
                  className={`${ui.input} tnum`}
                  style={{flex: '1 1 70px'}}
                  inputMode="decimal"
                  placeholder="limit"
                  value={cardLimitRaw}
                  aria-invalid={cardProblem?.field === 'limit'}
                  aria-describedby={cardProblem?.field === 'limit' ? CARD_PROBLEM_ID : undefined}
                  onChange={(e) => {
                    setCardLimitRaw(e.target.value.replace(/[^0-9.]/g, ''));
                    setCardProblem(null);
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && addCard()}
                />
                <input
                  className={`${ui.input} tnum`}
                  style={{flex: '1 1 60px'}}
                  inputMode="decimal"
                  placeholder="APR %"
                  value={cardAprRaw}
                  aria-invalid={aprInput.status === 'invalid'}
                  onChange={(e) => {
                    setCardAprRaw(e.target.value.replace(/[^0-9.]/g, ''));
                    setCardProblem(null);
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && addCard()}
                />
                <button
                  className={ui.btnGhost}
                  disabled={aprInput.status === 'invalid'}
                  onClick={addCard}
                >
                  Add
                </button>
              </div>
              <div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: aprInput.status === 'invalid' ? 'var(--danger)' : 'var(--muted)',
                  }}
                >
                  {aprInput.status === 'invalid'
                    ? aprInput.message
                    : 'Rough numbers are fine — you can fine-tune APR and due dates later.'}
                </div>
                {/* Its own node, not the hint's: an alert that starts out
                    holding the hint would announce the hint. */}
                <div
                  id={CARD_PROBLEM_ID}
                  role="alert"
                  style={{...rowProblemStyle, marginTop: cardProblem ? 4 : 0}}
                >
                  {cardProblem?.message ?? ''}
                </div>
              </div>
              <button className={ui.btnPrimary} onClick={() => setStep(5)}>
                {cards.length > 0
                  ? `Next — ${cards.length} card${cards.length === 1 ? '' : 's'} · ${formatMoney(cardsOwed)} owed`
                  : 'Next — no cards'}
              </button>
            </>,
          )}

        {step === 5 &&
          stepCard(
            'Where does the rest go?',
            'Pick what you spend on — start from the presets, tune any budget, or add your own.',
            <>
              <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
                {CAT_PRESETS.map((preset) => {
                  const on = cats.some((c) => c.name.toLowerCase() === preset.name.toLowerCase());
                  return (
                    <button
                      key={preset.key}
                      className={on ? ui.chipActive : ui.chip}
                      aria-pressed={on}
                      onClick={() => togglePreset(preset)}
                    >
                      {on ? `${preset.name} ✓` : `${preset.name} $${preset.budget}`}
                    </button>
                  );
                })}
              </div>
              {cats.length > 0 && (
                <div style={{display: 'flex', flexDirection: 'column', gap: 7}}>
                  {cats.map((cat, i) => {
                    // The row's name is fixed once added — the name field is
                    // the Add form's job — so the only live judgement here is
                    // the budget's, and `catRowProblem` already words it.
                    const problem = catRowProblem(cat.name, cat.budgetRaw);
                    const rowProblemId = `onboarding-cat-budget-problem-${cat.key}`;
                    return (
                      <div key={cat.key}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            border: '1px solid var(--border)',
                            borderRadius: 11,
                            padding: '9px 12px',
                          }}
                        >
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              flex: 1,
                              minWidth: 0,
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {cat.name}
                          </span>
                          <span style={{fontSize: 12, color: 'var(--muted)', flex: 'none'}}>$</span>
                          <input
                            className={`${ui.input} tnum`}
                            style={{flex: '0 1 90px'}}
                            inputMode="decimal"
                            placeholder="120"
                            value={cat.budgetRaw}
                            aria-label={`${cat.name} monthly budget`}
                            aria-invalid={problem ? true : undefined}
                            aria-describedby={problem ? rowProblemId : undefined}
                            onChange={(e) => {
                              const next = [...cats];
                              next[i] = {...cat, budgetRaw: e.target.value};
                              setCats(next);
                            }}
                          />
                          <span style={{fontSize: 11.5, color: 'var(--muted)', flex: 'none'}}>
                            per month
                          </span>
                          <button
                            className={ui.iconBtn}
                            style={{width: 22, height: 22}}
                            aria-label={`Remove ${cat.name}`}
                            onClick={() => setCats(cats.filter((_, j) => j !== i))}
                          >
                            ✕
                          </button>
                        </div>
                        {/* Always mounted, so the text arriving is what gets
                            announced — the pattern `bigMoneyInput` set. */}
                        <div
                          id={rowProblemId}
                          role="alert"
                          style={{...rowProblemStyle, margin: problem ? '4px 2px 0' : 0}}
                        >
                          {problem?.message ?? ''}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div>
                <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                  <input
                    className={ui.input}
                    style={{flex: '2 1 120px'}}
                    aria-label="Custom category name"
                    placeholder="Add a category…"
                    value={catName}
                    aria-invalid={catProblem?.field === 'name'}
                    aria-describedby={catProblem?.field === 'name' ? CAT_PROBLEM_ID : undefined}
                    onChange={(e) => {
                      setCatName(e.target.value);
                      setAttemptedAdd(false);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && addCat()}
                  />
                  <input
                    className={`${ui.input} tnum`}
                    style={{flex: '1 1 70px'}}
                    inputMode="decimal"
                    aria-label="Custom monthly budget"
                    placeholder="budget 120"
                    value={draftBudget}
                    aria-invalid={catProblem?.field === 'amount'}
                    aria-describedby={catProblem?.field === 'amount' ? CAT_PROBLEM_ID : undefined}
                    onChange={(e) => {
                      setDraftBudget(e.target.value);
                      setAttemptedAdd(false);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && addCat()}
                  />
                  <button className={ui.btnGhost} onClick={addCat}>
                    Add
                  </button>
                </div>
                {/* Always mounted, so the text arriving is what gets announced. */}
                <div
                  id={CAT_PROBLEM_ID}
                  role="alert"
                  style={{...rowProblemStyle, marginTop: catProblem ? 6 : 0}}
                >
                  {catProblem?.message ?? ''}
                </div>
              </div>
              {total !== null && rows?.length ? (
                <div style={{fontSize: 12, color: 'var(--muted)'}}>
                  Monthly category total: {formatMoney(total)}
                  {catName.trim() ? ' · Includes your new category' : ''}
                  {monthly && (
                    <>
                      <div>
                        About {formatMoney(monthly.perCycle)} per full pay cycle. Your first cycle
                        may be shorter.
                      </div>
                      <div>
                        Budgets + bills: {formatMoney(monthly.cost)}/month · Pay:{' '}
                        {formatMoney(monthly.income)}/month
                      </div>
                    </>
                  )}
                </div>
              ) : null}
              {/* A warning, not a gate (#74): the button below stays live. */}
              {overspendWarning && (
                <div role="alert" style={{fontSize: 12, color: 'var(--danger)', lineHeight: 1.45}}>
                  {overspendWarning}
                </div>
              )}
              <button
                className={ui.btnAccent}
                disabled={!rows?.length || complete.isPending}
                onClick={() => {
                  if (rows?.length && !complete.isPending)
                    submitOnce(finishing, (retry) =>
                      complete.mutate(rows, {onSuccess: onExit, onError: retry}),
                    );
                }}
              >
                {complete.isPending
                  ? 'Working out your number…'
                  : rows?.length === 0
                    ? 'Pick at least one'
                    : draftProblem
                      ? 'Complete or clear the custom category'
                      : !rows
                        ? 'Give every category a budget'
                        : 'Show me my number'}
              </button>
              {submitFailure && (
                <div role="alert" style={{fontSize: 12, color: 'var(--danger)', lineHeight: 1.45}}>
                  <div style={{fontWeight: 650}}>{submitFailure.headline}</div>
                  <div>{submitFailure.detail}</div>
                </div>
              )}
            </>,
          )}

        <div style={{fontSize: 12, color: 'var(--muted-2)'}}>
          Your answers are saved to your Runway account.
        </div>
        {onExit && (
          <button
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--muted)',
              textDecoration: 'underline',
            }}
            onClick={onExit}
          >
            ✕ Never mind — keep my data
          </button>
        )}
      </div>
    </div>
  );
}
