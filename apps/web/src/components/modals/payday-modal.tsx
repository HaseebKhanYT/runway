'use client';

import {type AppState} from '@runway/shared';
import {submitOnce} from '../../lib/category-ui';
import {useRef, useState} from 'react';
import {formatMoney} from '../../lib/format';
import {useFlow} from '../../lib/queries';
import {buildViewModel} from '../../lib/view-model';
import ui from '../ui/ui.module.css';
import {Modal, ModalTitle} from './modal';
import {useModals} from './modal-context';

/** Payday confirm (catalog §1.11). */
export function PaydayModal({state}: {state: AppState}) {
  const {closeModal} = useModals();
  const vm = buildViewModel(state, new Date());
  const [editing, setEditing] = useState(false);
  // With no paycheck on record the stored amount is 0, and seeding the field
  // with it would only make the user clear it before they can type.
  const [amountRaw, setAmountRaw] = useState(vm.noIncome ? '' : String(state.profile.payAmount));

  const confirming = useRef(false);
  const [expectedCycle] = useState(state.profile.cycleIndex);
  const confirm = useFlow<number>((amount) => ({
    path: '/payday/confirm',
    json: {amount, expectedCycle},
  }));

  const run = (amount: number) => {
    if (amount <= 0 || confirm.isPending) return;
    submitOnce(confirming, (retry) =>
      confirm.mutate(amount, {onSuccess: closeModal, onError: retry}),
    );
  };

  return (
    <Modal onClose={closeModal} width="min(380px,100%)">
      <ModalTitle title="Payday" onClose={closeModal} />
      <div style={{fontSize: 12.5, color: 'var(--muted)', marginBottom: 14}}>
        Runway can&apos;t see your bank — did the paycheck land? Confirming starts a new spending
        cycle.
      </div>
      {confirm.isError && (
        <p role="alert">Could not confirm payday. Refresh to check your cycle before retrying.</p>
      )}
      {!editing ? (
        <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
          {/*
            There is nothing to confirm when no paycheck is on record: the
            stored amount is 0, which `run` refuses. So the primary becomes the
            entry path itself rather than an enabled button over a handler that
            returns immediately (#155).
          */}
          <button
            className={ui.btnAccent}
            onClick={vm.noIncome ? () => setEditing(true) : () => run(state.profile.payAmount)}
            disabled={!vm.noIncome && confirm.isPending}
          >
            {vm.noIncome
              ? 'Enter what landed'
              : `Yes — ${formatMoney(state.profile.payAmount)} landed`}
          </button>
          {!vm.noIncome && (
            <button
              style={{
                padding: 13,
                borderRadius: 13,
                border: '1.5px solid var(--ink)',
                fontSize: 14,
                fontWeight: 650,
                transition: 'background .15s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--hover-soft)')}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              onClick={() => setEditing(true)}
            >
              A different amount…
            </button>
          )}
          <button
            style={{
              padding: 11,
              borderRadius: 13,
              fontSize: 13.5,
              fontWeight: 600,
              color: 'var(--muted)',
              transition: 'background .15s',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--chip)')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            onClick={closeModal}
          >
            Not yet — ask me later
          </button>
        </div>
      ) : (
        <div style={{display: 'flex', flexDirection: 'column', gap: 10}}>
          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <span style={{fontSize: 18, fontWeight: 700, color: 'var(--muted)'}}>$</span>
            <input
              autoFocus
              className={`${ui.inputStrong} tnum`}
              style={{borderColor: 'var(--ink)'}}
              inputMode="decimal"
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value.replace(/[^0-9.]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && run(parseFloat(amountRaw) || 0)}
            />
          </div>
          <div style={{fontSize: 11.5, color: 'var(--muted)'}}>
            {vm.noIncome
              ? 'no paycheck on record — enter what actually landed'
              : 'fewer shifts, overtime — the cycle plans around the real number'}
          </div>
          <button
            className={ui.btnAccent}
            disabled={(parseFloat(amountRaw) || 0) <= 0 || confirm.isPending}
            onClick={() => run(parseFloat(amountRaw) || 0)}
          >
            Confirm
          </button>
        </div>
      )}
      <div
        style={{
          marginTop: 14,
          paddingTop: 12,
          borderTop: '1px dashed var(--border-input)',
          fontSize: 11.5,
          color: 'var(--muted)',
          lineHeight: 1.5,
        }}
      >
        What happens next: goals get {vm.setAsideF} first · bills reset for the new cycle · fresh
        safe/day
      </div>
    </Modal>
  );
}
