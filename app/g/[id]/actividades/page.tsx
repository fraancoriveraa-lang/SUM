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
    <div className="space-y-3">
      <Link
        href={`${basePath}/gastos`}
        className="block rounded-2xl border border-border bg-surface p-4 transition hover:border-text-muted/40 hover:bg-surface-elevated/70 active:scale-[0.99]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-positive/15 font-display text-sm font-bold text-positive">
                $
              </span>
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-text">
                  Gastos
                </p>
                <p className="mt-0.5 text-xs tabular-nums text-text-muted">
                  {expenses.length > 0 ? (
                    <>
                      {formatMoney(totalSpentCents, group.currency)} ·{' '}
                      {expenses.length}{' '}
                      {expenses.length === 1 ? 'gasto' : 'gastos'}
                      {pendingTransfersCount > 0
                        ? ` · ${pendingTransfersCount} por saldar`
                        : ' · Al día'}
                    </>
                  ) : (
                    'Sin gastos todavía.'
                  )}
                </p>
              </div>
            </div>
          </div>

          <span aria-hidden="true" className="text-text-muted">
            →
          </span>
        </div>
      </Link>

      <Link
        href={`${basePath}/sorteos`}
        className="block rounded-2xl border border-border bg-surface p-4 transition hover:border-text-muted/40 hover:bg-surface-elevated/70 active:scale-[0.99]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/15 font-display text-sm font-bold text-accent-bright">
                ◎
              </span>
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-text">
                  Sorteos
                </p>
                <p className="mt-0.5 truncate text-xs tabular-nums text-text-muted">
                  {latestDraw ? (
                    <>
                      {draws.length}{' '}
                      {draws.length === 1 ? 'sorteo' : 'sorteos'} · Último:{' '}
                      {latestDraw.winners.map((w) => w.display_name).join(', ')}
                    </>
                  ) : (
                    'Sin sorteos todavía.'
                  )}
                </p>
              </div>
            </div>
          </div>

          <span aria-hidden="true" className="text-text-muted">
            →
          </span>
        </div>
      </Link>
    </div>
  );
}
