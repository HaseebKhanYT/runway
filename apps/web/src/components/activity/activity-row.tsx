'use client';

import {type AppState, type Txn} from '@runway/shared';
import {pendingRefund, submitRefund, type RefundRequest} from '../../lib/refund-request';
import {canRefile, refundable} from '../../lib/history';
import {catHue} from '../../lib/category-colors';
import {formatShortDate, formatMoney} from '../../lib/format';
import {useEffect, useRef, useState} from 'react';
import {useFlow} from '../../lib/queries';

function whenLabel(off: number, today: Date): string {
  if (off === 0) return 'Today';
  if (off === -1) return 'Yesterday';
  return formatShortDate(off, today);
}

/** Shared activity row + expand panel (catalog §1.13). */
export function ActivityRow({
  txn,
  state,
  today = new Date(),
  last = false,
}: {
  txn: Txn;
  state: AppState;
  today?: Date;
  last?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const hue = state.cats.find((c) => c.id === txn.categoryId)?.color ?? catHue(txn.cat, state.cats);

  const recat = useFlow<string>((categoryId) => ({
    path: `/transactions/${txn.id}/category`,
    method: 'PATCH',
    json: {categoryId},
  }));
  const remove = useFlow<void>(() => ({
    path: `/transactions/${txn.id}`,
    method: 'DELETE',
  }));

  // Deleting a transaction is a two-tap arm-and-confirm, as in Reset app data.
  const [armed, setArmed] = useState(false);
  const disarmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);

  /** Clearing the pending timer matters: otherwise a stale timer disarms a re-arm. */
  const disarm = () => {
    if (disarmTimer.current) clearTimeout(disarmTimer.current);
    disarmTimer.current = null;
    setArmed(false);
  };

  const arm = () => {
    if (disarmTimer.current) clearTimeout(disarmTimer.current);
    setArmed(true);
    disarmTimer.current = setTimeout(() => {
      disarmTimer.current = null;
      setArmed(false);
    }, 4000);
  };

  useEffect(
    () => () => {
      if (disarmTimer.current) clearTimeout(disarmTimer.current);
    },
    [],
  );

  const positive = txn.amount > 0;

  return (
    <div>
      <div
        onClick={() => {
          disarm();
          setOpen(!open);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '9px 0',
          cursor: 'pointer',
          borderBottom: open || last ? 'none' : '1px solid var(--divider)',
        }}
      >
        <span
          style={{
            width: 34,
            height: 34,
            borderRadius: 11,
            background: `${hue}1f`,
            color: hue,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            fontWeight: 700,
            flex: 'none',
          }}
        >
          {txn.cat.slice(0, 2).toUpperCase()}
        </span>
        <span style={{flex: 1, minWidth: 0}}>
          <span
            style={{
              display: 'block',
              fontSize: 14,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {txn.needsReview && 'Needs review · '}
            {txn.label}
          </span>
          <span
            style={{
              display: 'block',
              fontSize: 11.5,
              color: 'var(--muted)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {whenLabel(txn.off, today)} · {txn.cat} · {txn.src ?? 'Main checking'}
          </span>
        </span>
        <span
          className="tnum"
          style={{
            fontSize: 14,
            fontWeight: 650,
            color: positive ? 'var(--success)' : 'var(--ink)',
          }}
        >
          {positive ? `+${formatMoney(txn.amount)}` : formatMoney(txn.amount)}
        </span>
        <span
          style={{
            fontSize: 17,
            color: 'var(--chevron)',
            transform: open ? 'rotate(90deg)' : 'none',
            transition: 'transform .18s',
          }}
        >
          ›
        </span>
      </div>

      {open && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '13px 22px',
            padding: '12px 14px',
            background: `${hue}14`,
            borderRadius: 13,
            margin: '0 0 10px',
            alignItems: 'center',
          }}
        >
          {(
            [
              ['CATEGORY', txn.cat, hue],
              ['TYPE', txn.kind ?? 'other', 'var(--ink)'],
              ['ACCOUNT', txn.src ?? 'Main checking', 'var(--ink)'],
              ['DATE', whenLabel(txn.off, today), 'var(--ink)'],
            ] as const
          ).map(([label, value, color]) => (
            <span key={label}>
              <span
                style={{
                  display: 'block',
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '.9px',
                  color: 'var(--muted-2)',
                }}
              >
                {label}
              </span>
              <span
                style={{
                  display: 'block',
                  fontSize: 13,
                  color,
                  fontWeight: label === 'CATEGORY' ? 700 : 400,
                }}
              >
                {value}
              </span>
            </span>
          ))}
          <span style={{display: 'flex', gap: 8, marginLeft: 'auto'}}>
            {canRefile(txn) && (
              <button
                onClick={() => setPicking(!picking)}
                style={{
                  border: '1px solid var(--border-dash)',
                  borderRadius: 10,
                  padding: '6px 10px',
                  fontSize: 12,
                  fontWeight: 650,
                  background: 'var(--surface)',
                }}
              >
                {picking ? 'Pick one below…' : 'Change category'}
              </button>
            )}
            <button
              onClick={() => {
                if (!armed) {
                  arm();
                  return;
                }
                if (inFlight.current) return;
                inFlight.current = true;
                remove.mutate(undefined, {
                  onSuccess: disarm,
                  onSettled: () => {
                    inFlight.current = false;
                  },
                });
              }}
              disabled={remove.isPending}
              style={{
                borderRadius: 10,
                padding: '6px 10px',
                fontSize: 12,
                fontWeight: 650,
                ...(armed
                  ? {
                      border: '1px solid var(--danger)',
                      color: '#fff',
                      background: 'var(--danger)',
                    }
                  : {
                      border: '1px solid #e2cfc0',
                      color: 'var(--danger)',
                      background: 'var(--surface)',
                    }),
              }}
            >
              {armed ? 'Tap again to confirm' : 'Delete'}
            </button>
          </span>
          {armed && (
            <small>Delete hides this record only. It doesn’t reverse spending or balances.</small>
          )}
          {recat.isError && <small role="alert">Couldn’t change category. Try again.</small>}
          {!txn.sourceId && txn.amount < 0 && (txn.kind === 'legacy' || txn.kind === 'expense') && (
            <small>Refund unavailable: this purchase has no recorded payment source.</small>
          )}
          {refundable(txn) > 0 && <Refund key={txn.refunded} txn={txn} />}
          {picking && (
            <span style={{display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%'}}>
              {state.cats.map((c) => {
                const active = c.id === txn.categoryId;
                return (
                  <button
                    key={c.id}
                    disabled={recat.isPending}
                    onClick={() => {
                      recat.mutate(c.id, {onSuccess: () => setPicking(false)});
                    }}
                    style={{
                      padding: '5px 11px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 600,
                      border: `1.5px solid ${active ? c.color : 'var(--border-input)'}`,
                      background: active ? `${c.color}1f` : 'var(--surface)',
                      color: active ? c.color : 'var(--ink-2)',
                    }}
                  >
                    {c.name}
                  </button>
                );
              })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
function Refund({txn}: {txn: Txn}) {
  const max = refundable(txn);
  const [pending, setPending] = useState(() => pendingRefund(txn.id));
  const [amount, setAmount] = useState(() => (pending?.amount ?? max).toFixed(2));
  const refund = useFlow<RefundRequest>((json) => ({
    path: `/transactions/${txn.id}/refund`,
    json,
  }));
  return (
    <details style={{width: '100%', fontSize: 13}}>
      <summary style={{cursor: 'pointer'}}>
        {pending ? 'Retry pending refund' : `Record refund · up to ${formatMoney(max)}`}
      </summary>
      <form
        style={{display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8}}
        onSubmit={(e) => {
          e.preventDefault();
          if (refund.isPending) return;
          void submitRefund(txn.id, Number(amount), refund.mutateAsync, pending).then(
            () => setPending(null),
            () => setPending(pendingRefund(txn.id)),
          );
        }}
      >
        <small>
          Record money returned to {txn.src ?? 'the original source'}. This changes your balance.
        </small>
        <input
          aria-label="Refund amount"
          type="number"
          step="0.01"
          min="0.01"
          max={pending?.amount ?? max}
          readOnly={!!pending}
          required
          value={amount}
          disabled={refund.isPending}
          onChange={(e) => setAmount(e.target.value)}
        />
        <button type="submit" disabled={refund.isPending}>
          {pending ? 'Retry same refund' : 'Confirm refund'}
        </button>
        {refund.isError && (
          <span role="alert">Couldn’t confirm the refund. Check activity before retrying.</span>
        )}
      </form>
    </details>
  );
}
