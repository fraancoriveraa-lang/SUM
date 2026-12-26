'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useGroupContext } from '../../../components/group/GroupContext';
import { InviteCard } from '../../../components/group/InviteCard';
import {
  calculateBalances,
  calculateMinimumTransfers,
  formatMoney,
  formatTimestampDate,
} from '../../../lib/money';

export default function GroupHomePage() {
  const {
    group,
    members,
    activeMembers,
    mySeat,
    expenses,
    settlements,
    draws,
    setError,
  } = useGroupContext();

  const totalSpentCents = useMemo(
    () => expenses.reduce((acc, exp) => acc + exp.amount_cents, 0),
    [expenses]
  );

  const { myNetCents, pendingTransfersCount } = useMemo(() => {
    const balances = calculateBalances(
      members.map((m) => m.id),
      expenses,
      settlements
    );
    const myBalance = mySeat
      ? balances.find((b) => b.member_id === mySeat.id)
      : undefined;
    return {
      myNetCents: myBalance?.net_cents ?? 0,
      pendingTransfersCount: calculateMinimumTransfers(balances).length,
    };
  }, [members, expenses, settlements, mySeat]);

  const latestDraw = draws[0] ?? null;
  const basePath = `/g/${group.id}`;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Gastos
            </p>
            <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-text">
              {formatMoney(totalSpentCents, group.currency)}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-text-muted">
              {expenses.length} {expenses.length === 1 ? 'gasto' : 'gastos'}
              {pendingTransfersCount > 0
                ? ` · ${pendingTransfersCount} por saldar`
                : expenses.length > 0
                  ? ' · Al día'
                  : ''}
            </p>
          </div>

          <Link
            href={`${basePath}/gastos?new=1`}
            className="shrink-0 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105"
          >
            + Gasto
          </Link>
        </div>

        {mySeat && (
          <div className="mt-3.5 flex items-center justify-between rounded-xl border border-border bg-bg/70 px-3 py-2.5 text-xs">
            <span className="text-text-muted">Tu saldo</span>
            {myNetCents > 0 ? (
              <span className="font-semibold tabular-nums text-positive">
                +{formatMoney(myNetCents, group.currency)}
              </span>
            ) : myNetCents < 0 ? (
              <span className="font-semibold tabular-nums text-negative">
                -{formatMoney(Math.abs(myNetCents), group.currency)}
              </span>
            ) : (
              <span className="font-medium text-text">Al día</span>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <Link
            href={`${basePath}/gastos`}
            className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-center text-xs font-semibold text-text transition hover:border-text-muted/50"
          >
            Movimientos
          </Link>
          <Link
            href={`${basePath}/gastos?view=saldos`}
            className="rounded-xl border border-border bg-transparent px-3 py-2 text-center text-xs font-medium text-text-muted transition hover:bg-surface-elevated hover:text-text"
          >
            Saldos
          </Link>
        </div>
      </section>

      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Sorteos
            </p>
            {latestDraw ? (
              <>
                <p className="mt-1 truncate font-display text-sm font-bold text-text">
                  {latestDraw.title}
                </p>
                <p className="mt-0.5 text-xs font-medium text-accent-bright">
                  {latestDraw.winners.map((w) => w.display_name).join(', ')}
                  <span className="font-normal text-text-muted">
                    {' '}
                    · {formatTimestampDate(latestDraw.created_at)}
                  </span>
                </p>
              </>
            ) : (
              <p className="mt-1 text-xs text-text-muted">
                Sin sorteos todavía.
              </p>
            )}
          </div>

          <Link
            href={`${basePath}/sorteos`}
            className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
          >
            {latestDraw ? 'Ver' : 'Sortear'}
          </Link>
        </div>
      </section>

      {activeMembers.length <= 3 && (
        <InviteCard group={group} onError={setError} />
      )}
    </div>
  );
}
