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

function ChevronRightIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 shrink-0 text-text-muted/70"
    >
      <path d="M8 5l5 5-5 5" />
    </svg>
  );
}

const PAST_EVENTS_INITIAL_LIMIT = 3;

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
  const [showAllPastEvents, setShowAllPastEvents] = useState(false);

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

  const hasActiveEvents = !eventsUnavailable && activeEventRows.length > 0;
  const visiblePastEvents = showAllPastEvents
    ? pastEventRows
    : pastEventRows.slice(0, PAST_EVENTS_INITIAL_LIMIT);
  const hiddenPastCount = Math.max(
    0,
    pastEventRows.length - PAST_EVENTS_INITIAL_LIMIT
  );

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

  const accountsCard = (
    <section className="rounded-2xl border border-border/80 bg-surface px-4 pt-4 pb-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
            Cuentas
          </p>

          {pendingTransfersCount > 0 ? (
            mySeat ? (
              <>
                <p
                  className={`mt-1.5 font-display text-2xl font-extrabold tabular-nums ${
                    myNetCents > 0
                      ? 'text-positive'
                      : myNetCents < 0
                        ? 'text-negative'
                        : 'text-text'
                  }`}
                >
                  {myNetCents > 0
                    ? `+${formatMoney(myNetCents, group.currency)}`
                    : myNetCents < 0
                      ? `-${formatMoney(Math.abs(myNetCents), group.currency)}`
                      : formatMoney(0, group.currency)}
                </p>
                <p className="mt-0.5 text-xs tabular-nums text-text-muted">
                  {pendingTransfersCount} por saldar
                </p>
              </>
            ) : (
              <p className="mt-1.5 font-display text-xl font-extrabold tabular-nums text-text">
                {pendingTransfersCount} por saldar
              </p>
            )
          ) : (
            <p className="mt-1.5 font-display text-xl font-bold text-positive">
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

      <div className="mt-4 grid grid-cols-2 divide-x divide-border/50 border-t border-border/60 pt-1">
        <Link
          href={`${basePath}/gastos`}
          className="flex min-h-[40px] items-center justify-center text-xs font-semibold text-text transition hover:text-accent-bright"
        >
          Movimientos
        </Link>
        <Link
          href={`${basePath}/gastos?view=saldos`}
          className="flex min-h-[40px] items-center justify-center text-xs font-semibold text-text-muted transition hover:text-text"
        >
          Saldos
        </Link>
      </div>
    </section>
  );

  const pastEventsList = (
    <>
      <ul className="divide-y divide-border/60">
        {visiblePastEvents.map(({ event, totalCents, dateLabel }) => (
          <li key={event.id}>
            <Link
              href={`${basePath}/eventos/${event.id}`}
              className="flex items-center justify-between gap-3 py-2.5 transition hover:opacity-80"
            >
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-sm font-medium text-text">
                  {event.title}
                </span>
                {dateLabel && (
                  <span className="shrink-0 text-xs tabular-nums text-text-muted">
                    · {dateLabel}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <span className="text-xs tabular-nums text-text-muted">
                  {totalCents > 0
                    ? formatMoney(totalCents, group.currency)
                    : 'Sin gastos'}
                </span>
                <ChevronRightIcon />
              </div>
            </Link>
          </li>
        ))}
      </ul>

      {hiddenPastCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllPastEvents((prev) => !prev)}
          className="mt-1 py-1 text-xs font-medium text-text-muted transition hover:text-text"
        >
          {showAllPastEvents ? 'Ver menos' : `Ver ${hiddenPastCount} más`}
        </button>
      )}
    </>
  );

  const activitiesCards = (
    <>
      {latestDraw && (
        <Link
          href={`${basePath}/sorteos`}
          className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface px-4 py-3.5 transition hover:bg-surface-elevated/60 active:scale-[0.99]"
        >
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Sorteos
            </p>
            <div className="mt-1 flex items-center gap-1.5">
              <p className="truncate font-display text-sm font-semibold text-text">
                {latestDraw.title}
              </p>
              {latestDraw.draw_type === 'items' && (
                <span className="shrink-0 text-[11px] text-text-muted">
                  · Opciones
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs font-medium text-accent-bright">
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
          </div>
          <ChevronRightIcon />
        </Link>
      )}

      {latestSecretSanta && (
        <Link
          href={`${basePath}/amigo-invisible`}
          className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface px-4 py-3.5 transition hover:bg-surface-elevated/60 active:scale-[0.99]"
        >
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Amigo Invisible
            </p>
            <p className="mt-1 truncate font-display text-sm font-semibold text-text">
              {latestSecretSanta.title}
            </p>
            {(latestSecretSanta.budget_label || latestSecretSantaDateLabel) && (
              <p className="mt-0.5 truncate text-xs tabular-nums text-text-muted">
                {[latestSecretSanta.budget_label, latestSecretSantaDateLabel]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          <ChevronRightIcon />
        </Link>
      )}
    </>
  );

  const inviteSection =
    activeMembers.length <= 3 ? (
      <InviteCard group={group} onError={setError} />
    ) : null;

  return (
    <div className="space-y-5 pb-8">
      {hasActiveEvents ? (
        /* Caso 1: Hay eventos activos */
        <>
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                Eventos
              </h2>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setCreateEventOpen(true);
                }}
                className="py-0.5 text-xs font-medium text-accent-bright transition hover:brightness-110"
              >
                + Nuevo
              </button>
            </div>

            <div className="space-y-2">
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
                  const extras: string[] = [];
                  if (dateLabel) extras.push(dateLabel);
                  if (secretSantasCount > 0) extras.push('Amigo Invisible');
                  if (drawsCount > 0) {
                    extras.push(
                      `${drawsCount} ${drawsCount === 1 ? 'sorteo' : 'sorteos'}`
                    );
                  }

                  return (
                    <Link
                      key={event.id}
                      href={`${basePath}/eventos/${event.id}`}
                      className={`block rounded-2xl bg-surface-elevated px-4 py-3.5 transition hover:brightness-105 active:scale-[0.99] ${
                        isOngoing
                          ? 'border border-border/50 border-l-[3px] border-l-accent-bright'
                          : 'border border-border/60'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="truncate font-display text-base font-semibold text-text">
                          {event.title}
                        </p>
                        <div className="flex shrink-0 items-center gap-1">
                          <span
                            className={`tabular-nums ${
                              totalCents > 0
                                ? 'font-display text-base font-semibold text-text'
                                : 'text-xs font-medium text-text-muted'
                            }`}
                          >
                            {totalCents > 0
                              ? formatMoney(totalCents, group.currency)
                              : 'Sin gastos'}
                          </span>
                          <ChevronRightIcon />
                        </div>
                      </div>

                      <p className="mt-1 truncate text-xs tabular-nums text-text-muted">
                        <span
                          className={
                            isOngoing
                              ? 'font-medium text-accent-bright'
                              : 'text-text-muted'
                          }
                        >
                          • {isOngoing ? 'En curso' : 'Próximo'}
                        </span>
                        {extras.length > 0 && ` · ${extras.join(' · ')}`}
                      </p>
                    </Link>
                  );
                }
              )}
            </div>
          </section>

          {accountsCard}
          {activitiesCards}
          {inviteSection}

          {pastEventRows.length > 0 && (
            <section>
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                  Eventos anteriores
                </h2>
              </div>
              {pastEventsList}
            </section>
          )}
        </>
      ) : !eventsUnavailable && pastEventRows.length > 0 ? (
        /* Caso 2: Sin activos, pero con eventos anteriores */
        <>
          {accountsCard}
          {activitiesCards}
          {inviteSection}

          <section>
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                Eventos
              </h2>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setCreateEventOpen(true);
                }}
                className="py-0.5 text-xs font-medium text-accent-bright transition hover:brightness-110"
              >
                + Nuevo
              </button>
            </div>
            {pastEventsList}
          </section>
        </>
      ) : (
        /* Caso 3: 0 eventos en total */
        <>
          {accountsCard}

          {!eventsUnavailable && (
            <section className="space-y-2">
              <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                Eventos
              </h2>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setCreateEventOpen(true);
                }}
                className="block w-full rounded-2xl border border-dashed border-border bg-surface/40 px-4 py-3.5 text-left transition hover:border-text-muted/50 hover:bg-surface/70 active:scale-[0.99]"
              >
                <p className="text-sm font-semibold text-text">
                  + Creá tu primer evento
                </p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Viajes, cenas o cumpleaños
                </p>
              </button>
            </section>
          )}

          {activitiesCards}
          {inviteSection}
        </>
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
