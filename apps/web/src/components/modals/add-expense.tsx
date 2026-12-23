'use client';

import {useAuth} from '@clerk/nextjs';
import {submitExpense, usePendingExpense, type ExpenseInput} from '../../lib/expense-request';
import {categoryFields} from '../../lib/category-ui';
import {spendingPreview, computeRunway, type AppState} from '@runway/shared';
import {formatMoney} from '../../lib/format';
import {useState} from 'react';
import {useFlow} from '../../lib/queries';
import ui from '../ui/ui.module.css';
import {Modal, ModalTitle} from './modal';
import {useModals} from './modal-context';

const INCOME_KINDS = ['Side gig', 'Refund', 'Gift', 'Sold something', 'Other'] as const;

export function AddExpenseModal({
  state,
  initialMode = 'expense',
  initialCategory,
}: {
  state: AppState;
  initialMode?: 'expense' | 'income';
  initialCategory?: string;
}) {
  const {closeModal, openModal} = useModals();
  const [mode, setMode] = useState<'expense' | 'income'>(initialMode);
  const [amountRaw, setAmountRaw] = useState('');
  const [categoryId, setCategoryId] = useState(
    initialCategory ?? state.cats.find((c) => !c.locked)?.id ?? state.cats[0]?.id,
  );
  const [incomeKind, setIncomeKind] = useState<(typeof INCOME_KINDS)[number]>('Side gig');
  const [source, setSource] = useState('checking');
  const [goalId, setGoalId] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const amount = parseFloat(amountRaw) || 0;
  const cat = state.cats.find((c) => c.id === categoryId);
  const {userId} = useAuth();
  const pending = usePendingExpense(userId ?? '');
  const save = useFlow<ExpenseInput>((json) => ({path: '/expenses', json}));
  const [storageError, setStorageError] = useState(false);
  const post = (json: ExpenseInput) => save.mutateAsync(json, {onSuccess: closeModal});
  const expense = (input: Extract<ExpenseInput, {kind: 'expense'}>) => {
    if (!userId || save.isPending) return;
    setStorageError(false);
    void submitExpense(userId, input, post).catch(() => setStorageError(true));
  };

  // Never rebuild an uncertain submission from live category data or a new draft.
  if (mode === 'expense' && pending) {
    const from =
      pending.source === 'checking'
        ? state.profile.primaryName
        : [...state.accounts, ...state.cards].find((item) => item.id === pending.source)?.name;
    return (
      <Modal onClose={closeModal}>
        <ModalTitle title="Pending expense" onClose={closeModal} />
        <p>
          {formatMoney(pending.amount)} · {pending.category} · {from ?? 'Original source'}
        </p>
        {pending.note && <p style={{overflowWrap: 'anywhere'}}>{pending.note}</p>}
        {save.isPending ? (
          <p>Saving…</p>
        ) : (
          <p role="alert">Retry this expense to confirm it before adding another.</p>
        )}
        <button
          className={ui.btnAccent}
          disabled={!userId || save.isPending}
          onClick={() => expense(pending)}
        >
          Retry same expense
        </button>
      </Modal>
    );
  }

  const goal = state.goals.find((g) => g.id === goalId);
  const runway = computeRunway(state, new Date());
  const plan = runway.categories.find((p) => p.id === categoryId);
  const preview = mode === 'expense' && cat?.budget && plan ? spendingPreview(plan, amount) : null;
  const overBudget = preview && preview.over > 0;
  const disabled = amount <= 0 || save.isPending || (mode === 'expense' && (!cat || !userId));
  const saveLabel =
    amount <= 0
      ? 'Enter an amount'
      : mode === 'expense'
        ? `Add ${formatMoney(amount)}`
        : goal
          ? `Add ${formatMoney(amount)} → ${goal.name}`
          : `Add ${formatMoney(amount)} — spendable`;
  const btnClass =
    amount <= 0
      ? ui.btnPrimary
      : mode === 'income'
        ? ui.btnSuccess
        : overBudget
          ? ui.btnDangerFill
          : ui.btnAccent;

  const submit = () => {
    if (disabled) return;
    if (mode === 'expense') {
      expense({kind: 'expense', amount, ...categoryFields(cat!), source, note: note || undefined});
    } else {
      save.mutate(
        {kind: 'income', amount, incomeKind, goalId, note: note || undefined},
        {onSuccess: closeModal},
      );
    }
  };

  const unfundedGoals = state.goals.filter((g) => g.saved < g.target && !g.paused);

  return (
    <Modal onClose={closeModal}>
      <ModalTitle title={mode === 'expense' ? 'Add expense' : 'Money in'} onClose={closeModal} />
      <div style={{display: 'flex', flexDirection: 'column', gap: 14}}>
        <div className={ui.segWrap}>
          <button
            className={mode === 'expense' ? ui.segBtnActive : ui.segBtn}
            onClick={() => setMode('expense')}
          >
            expense
          </button>
          <button
            className={mode === 'income' ? ui.segBtnActiveSuccess : ui.segBtn}
            onClick={() => setMode('income')}
          >
            money in
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            gap: 6,
            borderBottom: '2px solid var(--ink)',
            paddingBottom: 6,
          }}
        >
          <span style={{fontSize: 30, fontWeight: 700, color: 'var(--muted)'}}>$</span>
          <input
            autoFocus
            inputMode="decimal"
            placeholder="0"
            value={amountRaw}
            onChange={(e) => setAmountRaw(e.target.value.replace(/[^0-9.]/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
            className="tnum"
            style={{
              fontSize: 40,
              fontWeight: 700,
              letterSpacing: '-1px',
              border: 'none',
              outline: 'none',
              background: 'transparent',
              width: '100%',
              color: 'var(--ink)',
            }}
          />
        </div>

        {mode === 'expense' ? (
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
            {state.cats.map((c) => (
              <button
                key={c.id}
                className={categoryId === c.id ? ui.chipActive : ui.chip}
                onClick={() => setCategoryId(c.id)}
              >
                {c.name}
              </button>
            ))}
            <button
              className={ui.chipDashed}
              onClick={() => openModal('category', {onCreated: setCategoryId})}
            >
              + New
            </button>
          </div>
        ) : (
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
            {INCOME_KINDS.map((k) => (
              <button
                key={k}
                className={incomeKind === k ? ui.chipActive : ui.chip}
                onClick={() => setIncomeKind(k)}
              >
                {k}
              </button>
            ))}
          </div>
        )}

        {mode === 'expense' ? (
          <div>
            <div className={ui.label}>PAYING FROM</div>
            <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
              <button
                className={source === 'checking' ? ui.chipActive : ui.chip}
                onClick={() => setSource('checking')}
              >
                {state.profile.primaryName}
              </button>
              {state.accounts.map((a) => (
                <button
                  key={a.id}
                  className={source === a.id ? ui.chipActive : ui.chip}
                  onClick={() => setSource(a.id)}
                >
                  {a.name}
                </button>
              ))}
              {state.cards.map((c) => (
                <button
                  key={c.id}
                  className={source === c.id ? ui.chipActive : ui.chip}
                  onClick={() => setSource(c.id)}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          unfundedGoals.length > 0 && (
            <div>
              <div className={ui.label}>WHAT&apos;S IT FOR?</div>
              <div style={{display: 'flex', flexWrap: 'wrap', gap: 7}}>
                <button
                  className={goalId === null ? ui.chipActive : ui.chip}
                  onClick={() => setGoalId(null)}
                >
                  Keep it spendable
                </button>
                {unfundedGoals.map((g) => (
                  <button
                    key={g.id}
                    className={goalId === g.id ? ui.chipActive : ui.chip}
                    onClick={() => setGoalId(g.id)}
                  >
                    → {g.name}
                  </button>
                ))}
              </div>
            </div>
          )
        )}

        <input
          className={ui.input}
          placeholder={
            mode === 'expense'
              ? 'Note (optional) — coffee, tickets…'
              : 'Note (optional) — dog-sitting, refund…'
          }
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />

        {preview && plan && (
          <div className={ui.planDetail} aria-live="polite">
            {formatMoney(plan.allocation)} this cycle · {formatMoney(plan.pending)} pending bills
            <div>
              After purchase: {formatMoney(preview.remaining)} remaining ·{' '}
              {formatMoney(preview.reserve)} reserved beyond bills
            </div>
            {overBudget && <strong>{formatMoney(preview.over)} over budget. </strong>}
            {amount > 0 &&
              (preview.outside > 0
                ? `${formatMoney(preview.outside)} outside the reserve.`
                : 'Already budgeted.')}
            {runway.safe < 0 && (
              <div>Plan short by {formatMoney(-runway.safe)} before purchase.</div>
            )}
          </div>
        )}
        {mode === 'expense' && !cat && <div role="alert">Choose a category.</div>}
        {(save.isError || storageError) && (
          <div role="alert">Could not save. Check your entries and try again.</div>
        )}
        <button
          style={{overflowWrap: 'anywhere'}}
          className={btnClass}
          disabled={disabled}
          onClick={submit}
        >
          {saveLabel}
        </button>
      </div>
    </Modal>
  );
}
