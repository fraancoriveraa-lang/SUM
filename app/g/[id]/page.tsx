'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useGroupContext } from '../../../components/group/GroupContext';
import { InviteCard } from '../../../components/group/InviteCard';
import {
  calculateBalances,
  calculateMinimumTransfers,
  formatEventDateRange,
  formatMoney,
  formatTimestampDate,
  getEventTimeStatus,
  getTodayLocalISO,
  isEventActiveStatus,
  sortEventsByPriority,
} from '../../../lib/money';

export default function GroupHomePage() {
  const {
    group,
    members,
    activeMembers,
    mySeat,
    expenses,
    events,
    settlements,
    draws,
    secretSantas,
    setError,
  } = useGroupContext();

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

  const todayStr = getTodayLocalISO();

  const activeEventRows = useMemo(() => {
    const totalsByEventId = new Map<string, number>();
    for (const exp of expenses) {
      if (!exp.event_id) continue;
      totalsByEventId.set(
        exp.event_id,
        (totalsByEventId.get(exp.event_id) ?? 0) + Math.trunc(exp.amount_cents)
      );
    }

    return sortEventsByPriority(events, todayStr)
      .map((ev) => ({
        event: ev,
        status: getEventTimeStatus(ev.event_date, ev.end_date, todayStr),
        totalCents: totalsByEventId.get(ev.id) ?? 0,
        dateLabel: formatEventDateRange(ev.event_date, ev.end_date),
      }))
      .filter((row) => isEventActiveStatus(row.status));
  }, [events, expenses, todayStr]);

  const visibleActiveEvents = activeEventRows.slice(0, 2);
  const extraActiveEventsCount = Math.max(0, activeEventRows.length - 2);

  const latestDraw = draws[0] ?? null;
  const latestSecretSanta = secretSantas[0] ?? null;
  const latestSecretSantaEvent = useMemo(() => {
    if (!latestSecretSanta?.event_id) return null;
    return events.find((ev) => ev.id === latestSecretSanta.event_id) ?? null;
  }, [latestSecretSanta, events]);
  const latestSecretSantaDateLabel = latestSecretSantaEvent
    ? formatEventDateRange(
        latestSecretSantaEvent.event_date,
        latestSecretSantaEvent.end_date
      )
    : null;
  const basePath = `/g/${group.id}`;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Gastos
            </p>
            {pendingTransfersCount > 0 ? (
              <p className="mt-1 font-display text-xl font-extrabold tabular-nums text-text">
                {pendingTransfersCount} por saldar
              </p>
            ) : (
              <p className="mt-1 font-display text-lg font-bold text-positive">
                Todo saldado
              </p>
            )}
          </div>

          <Link
            href={`${basePath}/gastos?new=1`}
            className="shrink-0 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105"
          >
            + Gasto
          </Link>
        </div>

        {pendingTransfersCount > 0 && mySeat && (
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

        {visibleActiveEvents.length > 0 && (
          <div className="mt-3 space-y-2">
            {visibleActiveEvents.map(
              ({ event, status, totalCents, dateLabel }) => {
                const isOngoing = status === 'ongoing';
                return (
                  <Link
                    key={event.id}
                    href={`${basePath}/gastos`}
                    className={`flex items-center justify-between gap-3 rounded-xl border bg-surface-elevated/70 px-3 py-2.5 transition hover:bg-surface-elevated ${
                      isOngoing
                        ? 'border-border border-l-2 border-l-accent-bright'
                        : 'border-border'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <span
                          className={
                            isOngoing
                              ? 'font-semibold text-accent-bright'
                              : 'font-medium text-text-muted'
                          }
                        >
                          {isOngoing ? 'En curso' : 'Próximo'}
                        </span>
                        {dateLabel && (
                          <span className="tabular-nums text-text-muted">
                            · {dateLabel}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs font-semibold text-text">
                        {event.title}
                      </p>
                    </div>

                    <span
                      className={`shrink-0 text-xs tabular-nums ${
                        totalCents > 0
                          ? 'font-semibold text-text'
                          : 'font-medium text-text-muted'
                      }`}
                    >
                      {totalCents > 0
                        ? formatMoney(totalCents, group.currency)
                        : 'Sin gastos'}
                    </span>
                  </Link>
                );
              }
            )}

            {extraActiveEventsCount > 0 && (
              <Link
                href={`${basePath}/gastos`}
                className="block pt-0.5 text-right text-[11px] font-medium text-text-muted transition hover:text-text"
              >
                Ver {extraActiveEventsCount} más
              </Link>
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
                <div className="mt-1 flex items-center gap-1.5">
                  <p className="truncate font-display text-sm font-bold text-text">
                    {latestDraw.title}
                  </p>
                  {latestDraw.draw_type === 'items' && (
                    <span className="shrink-0 rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                      Opciones
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs font-medium text-accent-bright">
                  {latestDraw.winners
                    .map((w) =>
                      latestDraw.draw_type === 'members' && w.member_id === null
                        ? `${w.display_name} (invitado)`
                        : w.display_name
                    )
                    .join(', ')}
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

      {latestSecretSanta && (
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                Amigo Invisible
              </p>
              <p className="mt-1 truncate font-display text-sm font-bold text-text">
                {latestSecretSanta.title}
              </p>
              {(latestSecretSanta.budget_label ||
                latestSecretSantaDateLabel) && (
                <p className="mt-0.5 truncate text-xs tabular-nums text-text-muted">
                  {[
                    latestSecretSanta.budget_label,
                    latestSecretSantaDateLabel,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>

            <Link
              href={`${basePath}/amigo-invisible`}
              className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
            >
              Ver
            </Link>
          </div>
        </section>
      )}

      {activeMembers.length <= 3 && (
        <InviteCard group={group} onError={setError} />
      )}
    </div>
  );
}
