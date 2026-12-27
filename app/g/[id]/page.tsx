'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { EventFormModal } from '../../../components/expenses/EventFormModal';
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
import type { GroupEvent } from '../../../lib/types';

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 shrink-0 text-text-muted transition-transform ${
        open ? 'rotate-180' : ''
      }`}
    >
      <path d="M5 8l5 5 5-5" />
    </svg>
  );
}

export default function GroupHomePage() {
  const {
    group,
    members,
    activeMembers,
    mySeat,
    expenses,
    events,
    eventsUnavailable,
    settlements,
    draws,
    secretSantas,
    onEventCreated,
    reload,
    setError,
  } = useGroupContext();

  const [createEventOpen, setCreateEventOpen] = useState(false);
  const [showPastEvents, setShowPastEvents] = useState(false);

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

  const { activeEventRows, pastEventRows } = useMemo(() => {
    const totalsByEventId = new Map<string, number>();
    for (const exp of expenses) {
      if (!exp.event_id) continue;
      totalsByEventId.set(
        exp.event_id,
        (totalsByEventId.get(exp.event_id) ?? 0) + Math.trunc(exp.amount_cents)
      );
    }

    const drawsCountByEventId = new Map<string, number>();
    for (const draw of draws) {
      if (!draw.event_id) continue;
      drawsCountByEventId.set(
        draw.event_id,
        (drawsCountByEventId.get(draw.event_id) ?? 0) + 1
      );
    }

    const secretSantaCountByEventId = new Map<string, number>();
    for (const ss of secretSantas) {
      if (!ss.event_id) continue;
      secretSantaCountByEventId.set(
        ss.event_id,
        (secretSantaCountByEventId.get(ss.event_id) ?? 0) + 1
      );
    }

    const ordered = sortEventsByPriority(events, todayStr);
    const active: {
      event: GroupEvent;
      status: 'ongoing' | 'upcoming';
      totalCents: number;
      dateLabel: string | null;
      drawsCount: number;
      secretSantasCount: number;
    }[] = [];
    const past: {
      event: GroupEvent;
      totalCents: number;
      dateLabel: string | null;
    }[] = [];

    for (const ev of ordered) {
      const status = getEventTimeStatus(ev.event_date, ev.end_date, todayStr);
      const totalCents = totalsByEventId.get(ev.id) ?? 0;
      const dateLabel = formatEventDateRange(ev.event_date, ev.end_date);

      if (isEventActiveStatus(status)) {
        active.push({
          event: ev,
          status: status as 'ongoing' | 'upcoming',
          totalCents,
          dateLabel,
          drawsCount: drawsCountByEventId.get(ev.id) ?? 0,
          secretSantasCount: secretSantaCountByEventId.get(ev.id) ?? 0,
        });
      } else {
        past.push({
          event: ev,
          totalCents,
          dateLabel,
        });
      }
    }

    return { activeEventRows: active, pastEventRows: past };
  }, [events, expenses, draws, secretSantas, todayStr]);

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

  async function handleEventSaved(saved: GroupEvent) {
    setCreateEventOpen(false);
    onEventCreated(saved);
    await reload();
  }

  return (
    <div className="space-y-4">
      {/* 1. Eventos (protagonista arriba) */}
      {!eventsUnavailable && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-text-muted">
              Eventos
            </h2>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setCreateEventOpen(true);
              }}
              className="rounded-xl border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50"
            >
              + Nuevo evento
            </button>
          </div>

          {activeEventRows.length > 0 ? (
            <div className="space-y-2.5">
              {activeEventRows.map(
                ({
                  event,
                  status,
                  totalCents,
                  dateLabel,
                  drawsCount,
                  secretSantasCount,
                }) => {
                  const isOngoing = status === 'ongoing';
                  return (
                    <Link
                      key={event.id}
                      href={`${basePath}/eventos/${event.id}`}
                      className={`block rounded-2xl border bg-surface-elevated p-4 transition hover:brightness-105 active:scale-[0.99] ${
                        isOngoing
                          ? 'border-border/90 border-l-[3px] border-l-accent-bright'
                          : 'border-text-muted/35'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              isOngoing
                                ? 'bg-accent/15 text-accent-bright'
                                : 'border border-border bg-surface text-text'
                            }`}
                          >
                            {isOngoing ? 'En curso' : 'Próximo'}
                          </span>
                          {dateLabel && (
                            <span className="text-xs tabular-nums text-text-muted">
                              {dateLabel}
                            </span>
                          )}
                        </div>
                        <span aria-hidden="true" className="text-text-muted">
                          →
                        </span>
                      </div>

                      <p className="mt-2 truncate font-display text-lg font-semibold leading-snug text-text">
                        {event.title}
                      </p>

                      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                        {totalCents > 0 ? (
                          <span className="font-display text-lg font-semibold tabular-nums text-text">
                            {formatMoney(totalCents, group.currency)}
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-text-muted">
                            Sin gastos
                          </span>
                        )}

                        {(secretSantasCount > 0 || drawsCount > 0) && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {secretSantasCount > 0 && (
                              <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                                Amigo Invisible
                              </span>
                            )}
                            {drawsCount > 0 && (
                              <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-text-muted">
                                {drawsCount}{' '}
                                {drawsCount === 1 ? 'sorteo' : 'sorteos'}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </Link>
                  );
                }
              )}
            </div>
          ) : (
            <p className="rounded-2xl border border-dashed border-border px-4 py-3.5 text-xs text-text-muted">
              {pastEventRows.length > 0
                ? 'Sin eventos próximos'
                : 'Sin eventos todavía'}
            </p>
          )}

          {pastEventRows.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border bg-surface/80">
              <button
                type="button"
                aria-expanded={showPastEvents}
                onClick={() => setShowPastEvents((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition hover:bg-surface-elevated/40"
              >
                <span className="text-xs font-semibold text-text-muted">
                  Eventos anteriores{' '}
                  <span className="font-normal tabular-nums">
                    ({pastEventRows.length})
                  </span>
                </span>
                <ChevronIcon open={showPastEvents} />
              </button>

              {showPastEvents && (
                <ul className="divide-y divide-border/70 border-t border-border">
                  {pastEventRows.map(({ event, totalCents, dateLabel }) => (
                    <li key={event.id}>
                      <Link
                        href={`${basePath}/eventos/${event.id}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-surface-elevated/40"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-text">
                            {event.title}
                          </p>
                          {dateLabel && (
                            <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                              {dateLabel}
                            </p>
                          )}
                        </div>
                        <span className="shrink-0 text-xs tabular-nums text-text-muted">
                          {totalCents > 0
                            ? formatMoney(totalCents, group.currency)
                            : 'Sin gastos'}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2. Cuentas (compacto, sin eventos duplicados) */}
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Cuentas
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

      {/* 3. Cards compactas de Sorteos y Amigo Invisible */}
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

      <EventFormModal
        open={createEventOpen}
        groupId={group.id}
        onSaved={handleEventSaved}
        onClose={() => setCreateEventOpen(false)}
      />
    </div>
  );
}
