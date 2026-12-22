'use client';

import {type Txn} from '@runway/shared';
import {formatShortDate, formatMoney} from '../../../lib/format';
import {useSearchParams, useRouter} from 'next/navigation';
import {Suspense, useState, useDeferredValue} from 'react';
import {ActivityRow} from '../../../components/activity/activity-row';
import ui from '../../../components/ui/ui.module.css';
import {useAppState, useFlow, useHistory} from '../../../lib/queries';
import {FILTERS} from '../../../lib/history';
type Filter = (typeof FILTERS)[number];

function dayLabel(off: number, today: Date): string {
  if (off === 0) return 'TODAY';
  if (off === -1) return 'YESTERDAY';
  return formatShortDate(off, today).toUpperCase();
}

export default function ActivityPage() {
  return (
    <Suspense fallback={<p>Loading activity…</p>}>
      <Activity />
    </Suspense>
  );
}
function Activity() {
  const params = useSearchParams();
  const router = useRouter();
  const categoryId = params.get('categoryId') || undefined;
  const current = !!categoryId || params.get('cycle') === 'current';
  const {data: state} = useAppState();
  const [filter, setFilter] = useState<Filter>('All');
  const [query, setQuery] = useState('');

  const [trashOpen, setTrashOpen] = useState(false);

  const search = useDeferredValue(query.trim());
  const history = useHistory({filter, q: search, categoryId, current}, !!state);
  const trash = useHistory({trash: true}, trashOpen && !!state?.deletedTxns.length);
  const restore = useFlow<string>((id) => ({path: `/transactions/${id}/restore`}));
  const purge = useFlow<string>((id) => ({path: `/transactions/${id}/purge`, method: 'DELETE'}));
  const clearTrash = useFlow<void>(() => ({path: '/transactions/trash/clear'}));

  if (!state) return null;
  const today = new Date();

  const category = state.cats.find((c) => c.id === categoryId);
  const totals = history.data?.pages[0].totals;
  const windowLabel = `All activity · last ${totals?.days} days`;
  const visible = history.data?.pages.flatMap((page) => page.txns) ?? [];
  const deleted = trash.data?.pages.flatMap((page) => page.txns) ?? [];
  const groups: {off: number; txns: Txn[]}[] = [];
  for (const t of visible) {
    const last = groups[groups.length - 1];
    if (last && last.off === t.off) last.txns.push(t);
    else groups.push({off: t.off, txns: [t]});
  }

  const stat = (label: string, value: string, color: string, foot: string) => (
    <div
      style={{
        flex: 1,
        minWidth: 120,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 16,
        padding: '14px 16px',
      }}
    >
      <div style={{fontSize: 11, fontWeight: 600, letterSpacing: '.8px', color: 'var(--muted)'}}>
        {label}
      </div>
      <div className="tnum" style={{fontSize: 22, fontWeight: 700, color, marginTop: 2}}>
        {value}
      </div>
      <div style={{fontSize: 11.5, color: 'var(--muted)', marginTop: 2}}>{foot}</div>
    </div>
  );

  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: 16}}>
      {totals && (
        <div style={{display: 'flex', gap: 12, flexWrap: 'wrap'}}>
          {stat('MONEY IN', `+${formatMoney(totals.moneyIn)}`, 'var(--success)', windowLabel)}
          {stat(
            'MONEY OUT',
            `−${formatMoney(totals.moneyOut).replace('−', '')}`,
            'var(--ink)',
            windowLabel,
          )}
          {stat(
            'NET',
            formatMoney(totals.net),
            totals.net >= 0 ? 'var(--success)' : 'var(--danger)',
            windowLabel,
          )}
        </div>
      )}
      <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
        <select
          className={ui.chip}
          aria-label="Activity period and category"
          value={categoryId ? `cat:${categoryId}` : current ? 'current' : 'all'}
          onChange={(e) => {
            const value = e.target.value;
            setFilter('All');
            setQuery('');
            router.push(
              value === 'all'
                ? '/activity'
                : value === 'current'
                  ? '/activity?cycle=current'
                  : `/activity?categoryId=${encodeURIComponent(value.slice(4))}`,
            );
          }}
        >
          <option value="all">All periods</option>
          <option value="current">This cycle · all categories</option>
          {categoryId && !category && (
            <option value={`cat:${categoryId}`}>Category unavailable</option>
          )}
          {state.cats.map((c) => (
            <option key={c.id} value={`cat:${c.id}`}>
              This cycle · {c.name}
            </option>
          ))}
        </select>
      </div>
      {current && state.profile.cycleStart && (
        <small>
          Cycle started {new Date(state.profile.cycleStart).toLocaleDateString()}. Older records
          marked “Needs review” may be incomplete.
        </small>
      )}
      {category && (
        <div style={{padding: 16, borderRadius: 16, background: 'var(--surface)'}}>
          <strong>
            {category.name} · {formatMoney(category.spent)} spent this cycle
          </strong>
          <div>
            Visible {formatMoney(category.spent - (category.hiddenSpent ?? 0))} · Hidden{' '}
            {formatMoney(category.hiddenSpent ?? 0)}
          </div>
          <small>
            Includes all matching cycle postings before search and filters. Deleting a record hides
            it without refunding it.
          </small>
        </div>
      )}

      <div style={{display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center'}}>
        {FILTERS.map((f) => (
          <button
            key={f}
            className={filter === f ? ui.chipActive : ui.chip}
            onClick={() => {
              setFilter(f);
            }}
          >
            {f}
          </button>
        ))}
        <input
          className={ui.chip}
          style={{flex: 1, minWidth: 150, cursor: 'text', background: 'var(--surface)'}}
          maxLength={200}
          aria-label="Search activity"
          placeholder="Search activity…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
      </div>

      {history.isError && (
        <button onClick={() => history.refetch()}>Couldn’t load activity. Retry</button>
      )}
      {history.isPending ? (
        <p role="status">Loading activity…</p>
      ) : groups.length === 0 ? (
        history.isError ? null : (
          <div
            style={{
              border: '1.5px dashed var(--border-dash-2)',
              borderRadius: 20,
              padding: 28,
              textAlign: 'center',
              fontSize: 13.5,
              color: 'var(--muted)',
            }}
          >
            {/* An empty ledger and an over-narrow filter look identical here, but
              only one of them is the user's to fix (#153). */}
            {state.txns.length === 0 && !current
              ? 'No activity yet — spending and income will show up here as you log it.'
              : 'Nothing matches — try a different filter or search.'}
          </div>
        )
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill,minmax(min(340px,100%),1fr))',
            gap: 16,
            alignItems: 'start',
          }}
        >
          {groups.map((group, index) => {
            const dayNet = group.txns.reduce((s, t) => s + t.amount, 0);
            return (
              <div
                key={group.off}
                style={{
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: 20,
                  padding: '14px 20px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingBottom: 6,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      letterSpacing: '1px',
                      color: 'var(--muted)',
                    }}
                  >
                    {dayLabel(group.off, today)}
                  </span>
                  {(!history.hasNextPage || index < groups.length - 1) && (
                    <span
                      className="tnum"
                      style={{
                        fontSize: 12,
                        fontWeight: 650,
                        color: dayNet > 0 ? 'var(--success)' : 'var(--muted)',
                      }}
                    >
                      {dayNet > 0 ? `+${formatMoney(dayNet)}` : formatMoney(dayNet)}
                    </span>
                  )}
                </div>
                {group.txns.map((t, i) => (
                  <ActivityRow
                    key={t.id}
                    txn={t}
                    state={state}
                    last={i === group.txns.length - 1}
                  />
                ))}
              </div>
            );
          })}
        </div>
      )}

      {history.hasNextPage && (
        <button
          className={ui.chip}
          disabled={history.isFetching}
          onClick={() => history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? 'Loading…' : 'View older activity'}
        </button>
      )}
      {state.deletedTxns.length > 0 && (
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 20,
            overflow: 'hidden',
          }}
        >
          <button
            onClick={() => setTrashOpen(!trashOpen)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '14px 20px',
              textAlign: 'left',
            }}
          >
            <span style={{fontSize: 12}}>{trashOpen ? '▾' : '▸'}</span>
            <span style={{fontSize: 13.5, fontWeight: 700}}>Recently deleted</span>
          </button>
          {trashOpen && (
            <div style={{padding: '0 20px 16px', display: 'flex', flexDirection: 'column', gap: 8}}>
              <div style={{fontSize: 12, color: 'var(--muted)'}}>
                All periods. Restoring or permanently hiding a record does not change balances or
                spending.
              </div>
              {trash.isPending && 'Loading…'}
              {trash.isError && (
                <button onClick={() => trash.refetch()}>Retry loading deleted entries</button>
              )}
              {deleted.map((t) => (
                <div
                  key={t.id}
                  style={{display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0'}}
                >
                  <span style={{flex: 1, minWidth: 0}}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: 'var(--ink-2)',
                      }}
                    >
                      {t.label}
                    </span>
                    <span style={{display: 'block', fontSize: 11.5, color: 'var(--muted-2)'}}>
                      {t.cat} · {formatMoney(t.amount)}
                    </span>
                  </span>
                  <button
                    onClick={() => restore.mutate(t.id)}
                    style={{
                      fontSize: 12,
                      fontWeight: 650,
                      color: 'var(--success)',
                      border: '1px solid var(--restore-border)',
                      borderRadius: 9,
                      padding: '5px 11px',
                      transition: 'background .15s',
                    }}
                    onMouseEnter={(e) =>
                      (e.currentTarget.style.background = 'var(--restore-hover)')
                    }
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    Restore
                  </button>
                  <button
                    title="Delete forever"
                    className={ui.iconBtn}
                    style={{width: 24, height: 24}}
                    onClick={() => purge.mutate(t.id)}
                  >
                    ✕
                  </button>
                </div>
              ))}
              {trash.hasNextPage && (
                <button
                  className={ui.chip}
                  disabled={trash.isFetching}
                  onClick={() => trash.fetchNextPage()}
                >
                  More deleted entries
                </button>
              )}
              <button
                style={{
                  fontSize: 12.5,
                  fontWeight: 650,
                  color: 'var(--danger)',
                  alignSelf: 'flex-start',
                }}
                onClick={() => clearTrash.mutate()}
              >
                Empty recently deleted
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
