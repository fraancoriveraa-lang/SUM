'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { BalancesTab } from '../../../../components/expenses/BalancesTab';
import { ExpensesTab } from '../../../../components/expenses/ExpensesTab';
import { useGroupContext } from '../../../../components/group/GroupContext';
import {
  calculateBalances,
  calculateMinimumTransfers,
} from '../../../../lib/money';

type ExpensesSubTab = 'movimientos' | 'saldos';

function GroupExpensesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    group,
    userId,
    isAdmin,
    mySeat,
    members,
    expenses,
    events,
    eventsUnavailable,
    settlements,
    onEventCreated,
    reload,
    setError,
  } = useGroupContext();

  const initialTab: ExpensesSubTab =
    searchParams.get('view') === 'saldos' ? 'saldos' : 'movimientos';
  const initialOpenCreate = searchParams.get('new') === '1';

  const [subTab, setSubTab] = useState<ExpensesSubTab>(initialTab);

  const pendingTransfersCount = useMemo(() => {
    const balances = calculateBalances(
      members.map((m) => m.id),
      expenses,
      settlements
    );
    return calculateMinimumTransfers(balances).length;
  }, [members, expenses, settlements]);

  return (
    <div className="space-y-5">
      <nav
        aria-label="Vistas de gastos"
        className="grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-surface p-1.5"
      >
        <button
          type="button"
          onClick={() => {
            setError(null);
            setSubTab('movimientos');
          }}
          className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            subTab === 'movimientos'
              ? 'border-border bg-surface-elevated text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Movimientos
          {expenses.length > 0 && (
            <span className="ml-1 tabular-nums opacity-75">
              ({expenses.length})
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setError(null);
            setSubTab('saldos');
          }}
          className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            subTab === 'saldos'
              ? 'border-border bg-surface-elevated text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Saldos
          {pendingTransfersCount > 0 && (
            <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
          )}
        </button>
      </nav>

      {subTab === 'movimientos' ? (
        <ExpensesTab
          groupId={group.id}
          currency={group.currency}
          userId={userId}
          isAdmin={isAdmin}
          mySeatId={mySeat?.id ?? null}
          members={members}
          expenses={expenses}
          events={events}
          eventsUnavailable={eventsUnavailable}
          initialOpenCreate={initialOpenCreate}
          onEventCreated={onEventCreated}
          onReload={reload}
          onError={setError}
          onGoToGroupTab={() => router.push(`/g/${group.id}/grupo`)}
        />
      ) : (
        <BalancesTab
          groupId={group.id}
          currency={group.currency}
          userId={userId}
          isAdmin={isAdmin}
          mySeatId={mySeat?.id ?? null}
          members={members}
          expenses={expenses}
          settlements={settlements}
          onReload={reload}
          onError={setError}
        />
      )}
    </div>
  );
}

export default function GroupExpensesPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando gastos...
        </p>
      }
    >
      <GroupExpensesContent />
    </Suspense>
  );
}
