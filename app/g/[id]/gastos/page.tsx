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
    settlements,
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
        className="grid grid-cols-2 gap-1.5 rounded-2xl border border-zinc-800 bg-zinc-900 p-1.5"
      >
        <button
          type="button"
          onClick={() => {
            setError(null);
            setSubTab('movimientos');
          }}
          className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
            subTab === 'movimientos'
              ? 'bg-zinc-100 text-zinc-950'
              : 'text-zinc-400 hover:text-zinc-100'
          }`}
        >
          Movimientos
          {expenses.length > 0 && (
            <span className="ml-1 opacity-70">({expenses.length})</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setError(null);
            setSubTab('saldos');
          }}
          className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
            subTab === 'saldos'
              ? 'bg-zinc-100 text-zinc-950'
              : 'text-zinc-400 hover:text-zinc-100'
          }`}
        >
          Saldos
          {pendingTransfersCount > 0 && (
            <span
              className={`ml-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${
                subTab === 'saldos' ? 'bg-emerald-600' : 'bg-emerald-400'
              }`}
            />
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
          initialOpenCreate={initialOpenCreate}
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
        <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
          Cargando gastos...
        </p>
      }
    >
      <GroupExpensesContent />
    </Suspense>
  );
}
