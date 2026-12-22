'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useGroupContext } from '../../../../components/group/GroupContext';
import {
  calculateBalances,
  calculateMinimumTransfers,
  formatMoney,
} from '../../../../lib/money';

export default function GroupActivitiesPage() {
  const { group, members, expenses, settlements, draws } = useGroupContext();

  const totalSpentCents = useMemo(
    () => expenses.reduce((acc, exp) => acc + exp.amount_cents, 0),
    [expenses]
  );

  const pendingTransfersCount = useMemo(() => {
    const balances = calculateBalances(
      members.map((m) => m.id),
      expenses,
      settlements
    );
    return calculateMinimumTransfers(balances).length;
  }, [members, expenses, settlements]);

  const latestDraw = draws[0] ?? null;
  const basePath = `/g/${group.id}`;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-zinc-200">Actividades</h2>
        <p className="mt-0.5 text-xs text-zinc-500">
          Elegí una herramienta para organizar el grupo.
        </p>
      </div>

      <div className="space-y-3">
        <Link
          href={`${basePath}/gastos`}
          className="block rounded-2xl border border-zinc-800 bg-zinc-900 p-4 transition hover:border-zinc-700 hover:bg-zinc-900/80 active:scale-[0.99]"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-sm font-bold text-emerald-300">
                  $
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-100">Gastos</p>
                  <p className="text-xs text-zinc-400">
                    Dividí cuentas, saldos mínimos y pagos
                  </p>
                </div>
              </div>

              <p className="mt-3 text-xs text-zinc-500 tabular-nums">
                {expenses.length > 0 ? (
                  <>
                    Total {formatMoney(totalSpentCents, group.currency)} ·{' '}
                    {expenses.length}{' '}
                    {expenses.length === 1 ? 'gasto' : 'gastos'}
                    {pendingTransfersCount > 0
                      ? ` · ${pendingTransfersCount} por saldar`
                      : ' · Al día'}
                  </>
                ) : (
                  'Todavía no cargaron gastos'
                )}
              </p>
            </div>

            <span aria-hidden="true" className="text-zinc-500">
              →
            </span>
          </div>
        </Link>

        <Link
          href={`${basePath}/sorteos`}
          className="block rounded-2xl border border-zinc-800 bg-zinc-900 p-4 transition hover:border-zinc-700 hover:bg-zinc-900/80 active:scale-[0.99]"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-sm font-bold text-amber-300">
                  ◎
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-100">Sorteos</p>
                  <p className="text-xs text-zinc-400">
                    Ruleta y sorteos aleatorios con historial
                  </p>
                </div>
              </div>

              <p className="mt-3 truncate text-xs text-zinc-500">
                {latestDraw ? (
                  <>
                    {draws.length}{' '}
                    {draws.length === 1 ? 'sorteo' : 'sorteos'} · Último:{' '}
                    {latestDraw.winners.map((w) => w.display_name).join(', ')}
                  </>
                ) : (
                  'Todavía no hicieron sorteos'
                )}
              </p>
            </div>

            <span aria-hidden="true" className="text-zinc-500">
              →
            </span>
          </div>
        </Link>
      </div>
    </div>
  );
}
