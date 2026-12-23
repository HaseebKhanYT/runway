'use client';

import {CAT_PALETTE, type AppState, type Category} from '@runway/shared';
import {useState} from 'react';
import {budgetPreview, categoryProblem} from '../../lib/category-ui';
import {formatMoney} from '../../lib/format';
import {catBudget} from '../../lib/onboarding-budgets';
import {useFlow} from '../../lib/queries';
import ui from '../ui/ui.module.css';
import {Modal, ModalTitle} from './modal';
import {useModals} from './modal-context';

export function CategoryModal({
  state,
  categoryId,
  onCreated,
}: {
  state: AppState;
  categoryId?: string;
  onCreated?: (id: string) => void;
}) {
  const {closeModal} = useModals();
  const editing: Category | undefined = state.cats.find((c) => c.id === categoryId);
  const usedColors = new Set(state.cats.map((c) => c.color));
  const firstUnused = CAT_PALETTE.find((c) => !usedColors.has(c)) ?? CAT_PALETTE[0];

  const [name, setName] = useState(editing?.name ?? '');
  const [color, setColor] = useState(editing?.color ?? firstUnused);
  const [budgetRaw, setBudgetRaw] = useState(
    editing && editing.budget > 0 ? String(editing.budget) : '',
  );

  const parsed = catBudget(budgetRaw);
  const budget = parsed.status === 'ok' ? parsed.value : 0;
  const problem =
    categoryProblem(state.cats, name, categoryId) ??
    (parsed.status === 'problem' ? parsed.message : null);
  const {plan, before, after} = budgetPreview(state, editing, budget, new Date());
  const save = useFlow<void>(() => ({
    path: editing ? `/categories/${editing.id}` : '/categories',
    method: editing ? 'PATCH' : 'POST',
    json: {name: name.trim(), color, budget},
  }));
  const remove = useFlow<void>(() => ({
    path: `/categories/${editing?.id}`,
    method: 'DELETE',
  }));

  const disabled =
    !name.trim() || !!problem || save.isPending || remove.isPending || (!!categoryId && !editing);
  const submit = () => {
    if (disabled) return;
    save.mutate(undefined, {
      onSuccess: (next) => {
        const created = next.cats.find((c) => c.name === name.trim());
        if (created) onCreated?.(created.id);
        closeModal();
      },
    });
  };

  return (
    <Modal onClose={closeModal} width="min(380px,100%)">
      <ModalTitle title={editing ? 'Edit category' : 'New category'} onClose={closeModal} />
      <div style={{display: 'flex', flexDirection: 'column', gap: 14}}>
        <div>
          <div className={ui.label}>NAME</div>
          <input
            autoFocus
            className={ui.input}
            placeholder="e.g. Groceries, Pets…"
            disabled={editing?.locked}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
        </div>
        <div>
          <div className={ui.label}>COLOR</div>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 11}}>
            {CAT_PALETTE.map((c) => (
              <button
                key={c}
                aria-label={`Color ${c}`}
                onClick={() => setColor(c)}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: '50%',
                  background: c,
                  boxShadow: color === c ? `0 0 0 2.5px var(--surface), 0 0 0 4.5px ${c}` : 'none',
                }}
              />
            ))}
          </div>
        </div>
        <div>
          <div className={ui.label}>MONTHLY BUDGET</div>
          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <span style={{fontSize: 15, fontWeight: 600, color: 'var(--muted)'}}>$</span>
            <input
              className={`${ui.input} tnum`}
              inputMode="decimal"
              placeholder="0 — leave blank for no limit"
              value={budgetRaw}
              onChange={(e) => setBudgetRaw(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </div>
        </div>
        {problem ? (
          <div role="alert">{problem}</div>
        ) : (
          <div className={ui.planDetail} aria-live="polite">
            {budget > 0 ? (
              <>
                {formatMoney(plan.allocation)} this cycle · {formatMoney(plan.remaining)} remaining
                · {formatMoney(plan.pending)} pending bills · {formatMoney(plan.reserve)} reserved
                beyond bills{plan.over > 0 && ` · ${formatMoney(plan.over)} over`}
              </>
            ) : (
              'Tracking only — no category reserve.'
            )}
            <div>
              Free per day: {formatMoney(before.effectivePerDay)} →{' '}
              {formatMoney(after.effectivePerDay)}
            </div>
            <div>
              Free this cycle: {formatMoney(before.safe)} → {formatMoney(after.safe)}
            </div>
            {after.safe < 0 && <strong>Plan short by {formatMoney(-after.safe)}</strong>}
          </div>
        )}
        {(save.isError || remove.isError) && (
          <div role="alert">Could not update category. Check the name and try again.</div>
        )}
        <button className={ui.btnPrimary} disabled={disabled} onClick={submit}>
          Save category
        </button>
        {editing && !editing.locked && (
          <button
            style={{fontSize: 13, fontWeight: 600, color: 'var(--danger)'}}
            onClick={() => remove.mutate(undefined, {onSuccess: closeModal})}
          >
            Delete category
          </button>
        )}
      </div>
    </Modal>
  );
}
