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
      {/* Card de Gastos */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">
              Gastos
            </p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-zinc-100">
              {formatMoney(totalSpentCents, group.currency)}
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              {expenses.length}{' '}
              {expenses.length === 1 ? 'gasto cargado' : 'gastos cargados'}
              {pendingTransfersCount > 0
                ? ` · ${pendingTransfersCount} ${pendingTransfersCount === 1 ? 'pago pendiente' : 'pagos pendientes'}`
                : expenses.length > 0
                  ? ' · Todo saldado'
                  : ''}
            </p>
          </div>

          <Link
            href={`${basePath}/gastos?new=1`}
            className="shrink-0 rounded-xl bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white"
          >
            + Gasto
          </Link>
        </div>

        {mySeat && (
          <div className="mt-3.5 flex items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2.5 text-xs">
            <span className="text-zinc-400">Tu saldo</span>
            {myNetCents > 0 ? (
              <span className="font-semibold tabular-nums text-emerald-300">
                Te deben {formatMoney(myNetCents, group.currency)}
              </span>
            ) : myNetCents < 0 ? (
              <span className="font-semibold tabular-nums text-rose-300">
                Debés {formatMoney(Math.abs(myNetCents), group.currency)}
              </span>
            ) : (
              <span className="font-medium text-zinc-300">Estás al día</span>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <Link
            href={`${basePath}/gastos`}
            className="rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2 text-center text-xs font-semibold text-zinc-100 transition hover:bg-zinc-800"
          >
            Ver gastos
          </Link>
          <Link
            href={`${basePath}/gastos?view=saldos`}
            className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-center text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
          >
            Ver saldos
          </Link>
        </div>
      </section>

      {/* Card de Sorteos */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">
              Sorteos
            </p>
            {latestDraw ? (
              <>
                <p className="mt-1 truncate text-sm font-semibold text-zinc-100">
                  {latestDraw.title}
                </p>
                <p className="mt-0.5 text-xs text-emerald-300">
                  {latestDraw.winners.length === 1 ? 'Ganó ' : 'Ganaron '}
                  <strong className="font-semibold">
                    {latestDraw.winners.map((w) => w.display_name).join(', ')}
                  </strong>
                  <span className="text-zinc-500">
                    {' '}
                    · {formatTimestampDate(latestDraw.created_at)}
                  </span>
                </p>
              </>
            ) : (
              <p className="mt-1 text-xs text-zinc-400">
                ¿No se ponen de acuerdo? Sorteen entre integrantes en segundos.
              </p>
            )}
          </div>

          <Link
            href={`${basePath}/sorteos`}
            className="shrink-0 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-700"
          >
            {latestDraw ? 'Ir a sorteos' : 'Sortear'}
          </Link>
        </div>
      </section>

      {/* Invitación rápida cuando el grupo todavía tiene pocos integrantes */}
      {activeMembers.length <= 3 && (
        <InviteCard group={group} onError={setError} />
      )}
    </div>
  );
}
