'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { EventFormModal } from '../../../components/expenses/EventFormModal';
import { useGroupContext } from '../../../components/group/GroupContext';
import { InviteCard } from '../../../components/group/InviteCard';
import { MemberAvatar } from '../../../components/ui/MemberAvatar';
import {
  calculateTitleRanking,
  formatMatchResultSummary,
  getTournamentActiveStatusLabel,
  getTournamentChampionSummary,
  getTournamentShortTag,
  sortTournaments,
} from '../../../lib/games';
import {
  calculateBalances,
  calculateMinimumTransfers,
  formatEventDateRange,
  formatMoney,
  formatShortDate,
  formatTimestampDate,
  getEventTimeStatus,
  getTodayLocalISO,
  isEventActiveStatus,
  sortEventsByPriority,
} from '../../../lib/money';
import type { GroupEvent, Member } from '../../../lib/types';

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
    gameMatches,
    tournaments,
    tournamentMatches,
    onEventCreated,
    reload,
    setError,
  } = useGroupContext();

  const [createEventOpen, setCreateEventOpen] = useState(false);
  const [showAllPastEvents, setShowAllPastEvents] = useState(false);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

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

    const tournamentsCountByEventId = new Map<string, number>();
    for (const t of tournaments) {
      if (!t.event_id) continue;
      tournamentsCountByEventId.set(
        t.event_id,
        (tournamentsCountByEventId.get(t.event_id) ?? 0) + 1
      );
    }

    const matchesCountByEventId = new Map<string, number>();
    for (const m of gameMatches) {
      if (!m.event_id) continue;
      matchesCountByEventId.set(
        m.event_id,
        (matchesCountByEventId.get(m.event_id) ?? 0) + 1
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
      tournamentsCount: number;
      matchesCount: number;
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
          tournamentsCount: tournamentsCountByEventId.get(ev.id) ?? 0,
          matchesCount: matchesCountByEventId.get(ev.id) ?? 0,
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
  }, [events, expenses, draws, secretSantas, tournaments, gameMatches, todayStr]);

  const orderedTournaments = useMemo(
    () => sortTournaments(tournaments),
    [tournaments]
  );
  const topTournament = orderedTournaments[0] ?? null;
  const topTournamentChamp = topTournament
    ? getTournamentChampionSummary(topTournament, memberById)
    : null;
  const topTournamentTag = topTournament
    ? getTournamentShortTag(topTournament)
    : null;
  const topTournamentActiveLabel = topTournament
    ? getTournamentActiveStatusLabel(topTournament, tournamentMatches)
    : 'En curso';
  const topTitles = useMemo(
    () => calculateTitleRanking(tournaments, members, 'all').slice(0, 3),
    [tournaments, members]
  );

  const latestDraw = draws[0] ?? null;
  const latestSecretSanta = secretSantas[0] ?? null;
  const latestGameMatch = gameMatches[0] ?? null;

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

  const hasActiveEvents = !eventsUnavailable && activeEventRows.length > 0;
  const hasPendingDebts = pendingTransfersCount > 0;
  const hasExpenses = expenses.length > 0;
  const hasGamesActivity = tournaments.length > 0 || gameMatches.length > 0;
  const hasDraws = draws.length > 0;
  const hasSecretSanta = secretSantas.length > 0;
  const hasPastEvents = !eventsUnavailable && pastEventRows.length > 0;

  const isFreshGroup =
    !hasActiveEvents &&
    !hasPendingDebts &&
    !hasExpenses &&
    !hasGamesActivity &&
    !hasDraws &&
    !hasSecretSanta &&
    !hasPastEvents;

  const isGamesHeroMode = !hasPendingDebts && hasGamesActivity;

  const visiblePastEvents = showAllPastEvents
    ? pastEventRows
    : pastEventRows.slice(0, PAST_EVENTS_INITIAL_LIMIT);
  const hiddenPastCount = Math.max(
    0,
    pastEventRows.length - PAST_EVENTS_INITIAL_LIMIT
  );

  const basePath = `/g/${group.id}`;

  async function handleEventSaved(saved: GroupEvent) {
    setCreateEventOpen(false);
    onEventCreated(saved);
    await reload();
  }

  const activeEventsBlock = hasActiveEvents && (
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
            tournamentsCount,
            matchesCount,
          }) => {
            const isOngoing = status === 'ongoing';
            const extras: string[] = [];
            if (dateLabel) extras.push(dateLabel);
            if (tournamentsCount > 0) {
              extras.push(
                `${tournamentsCount} ${
                  tournamentsCount === 1 ? 'torneo' : 'torneos'
                }`
              );
            }
            if (secretSantasCount > 0) extras.push('Amigo Invisible');
            if (drawsCount > 0) {
              extras.push(
                `${drawsCount} ${drawsCount === 1 ? 'sorteo' : 'sorteos'}`
              );
            }
            if (matchesCount > 0) {
              extras.push(
                `${matchesCount} ${matchesCount === 1 ? 'partida' : 'partidas'}`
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
  );

  const accountsHeroCard = (
    <section className="rounded-2xl border border-border/80 bg-surface px-4 pt-4 pb-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
            Cuentas
          </p>

          {hasPendingDebts ? (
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

  const accountsCompactRow = (
    <div className="flex items-center justify-between gap-3 border-y border-border/60 py-3">
      <Link
        href={`${basePath}/gastos`}
        className="flex min-w-0 flex-1 items-center gap-2 text-xs transition hover:opacity-80"
      >
        <span className="font-semibold text-text">Cuentas</span>
        <span className="text-text-muted">·</span>
        <span className={hasExpenses ? 'text-positive' : 'text-text-muted'}>
          {hasExpenses ? 'Todo saldado' : 'Sin gastos'}
        </span>
      </Link>
      <Link
        href={`${basePath}/gastos?new=1`}
        className="shrink-0 text-xs font-medium text-text-muted transition hover:text-text"
      >
        + Gasto
      </Link>
    </div>
  );

  const gamesHeroCard = (
    <section className="rounded-2xl border border-border/80 bg-surface px-4 pt-4 pb-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
            Torneos
          </p>

          {topTournament ? (
            <Link
              href={`${basePath}/juegos/torneos/${topTournament.id}`}
              className="mt-1.5 block transition hover:opacity-85"
            >
              <p className="truncate font-display text-lg font-bold text-text">
                {topTournament.name}
              </p>
              <p className="mt-0.5 truncate text-xs text-text-muted">
                <span>{topTournament.game_name}</span>
                {topTournamentTag ? ` · ${topTournamentTag}` : ''}
                {' · '}
                {topTournament.status === 'active' ? (
                  <span className="font-medium text-accent-bright">
                    {topTournamentActiveLabel}
                  </span>
                ) : topTournamentChamp ? (
                  <span>
                    {topTournamentChamp.label}:{' '}
                    <strong className="font-semibold text-text">
                      {topTournamentChamp.names}
                    </strong>
                  </span>
                ) : (
                  <span>Finalizado</span>
                )}
              </p>
            </Link>
          ) : latestGameMatch ? (
            <Link
              href={`${basePath}/juegos`}
              className="mt-1.5 block transition hover:opacity-85"
            >
              <p className="truncate font-display text-lg font-bold text-text">
                {latestGameMatch.game_name}
              </p>
              <p className="mt-0.5 truncate text-xs text-text-muted">
                <span
                  className={
                    latestGameMatch.outcome === 'win'
                      ? 'font-medium text-accent-bright'
                      : 'font-medium text-text'
                  }
                >
                  {formatMatchResultSummary(latestGameMatch, memberById)}
                </span>
                <span className="tabular-nums">
                  {' '}
                  · {formatShortDate(latestGameMatch.played_at)}
                </span>
              </p>
            </Link>
          ) : null}
        </div>

        <Link
          href={`${basePath}/juegos?new=tournament`}
          className="shrink-0 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105"
        >
          + Torneo
        </Link>
      </div>

      {topTitles.length > 0 && (
        <div className="mt-3.5 border-t border-border/60 pt-3">
          <div className="mb-2 flex items-center justify-between text-[10px] font-semibold tracking-wide text-text-muted uppercase">
            <span>Títulos</span>
            <Link
              href={`${basePath}/juegos`}
              className="font-medium normal-case text-text-muted transition hover:text-text"
            >
              Ver todos
            </Link>
          </div>
          <ul className="space-y-1.5">
            {topTitles.map((row) => (
              <li
                key={row.identityKey}
                className="flex items-center justify-between gap-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`w-3.5 shrink-0 text-center font-display text-[11px] font-bold tabular-nums ${
                      row.rank === 1 ? 'text-accent-bright' : 'text-text-muted'
                    }`}
                  >
                    {row.rank}
                  </span>
                  <MemberAvatar
                    name={row.displayName}
                    seed={row.memberId ?? row.displayName}
                    size="xs"
                    claimed={row.claimed}
                  />
                  <span className="truncate font-medium text-text">
                    {row.displayName}
                  </span>
                </div>
                <span className="shrink-0 font-display text-xs font-bold tabular-nums text-text">
                  {row.titles}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {topTitles.length === 0 && (
        <div className="mt-3 border-t border-border/60 pt-2 text-right">
          <Link
            href={`${basePath}/juegos`}
            className="text-xs font-medium text-text-muted transition hover:text-text"
          >
            Ver todos →
          </Link>
        </div>
      )}
    </section>
  );

  const gamesCompactCard = hasGamesActivity && (
    <Link
      href={
        topTournament
          ? `${basePath}/juegos/torneos/${topTournament.id}`
          : `${basePath}/juegos`
      }
      className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-surface px-4 py-3.5 transition hover:bg-surface-elevated/60 active:scale-[0.99]"
    >
      <div className="min-w-0">
        <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
          Torneos
        </p>
        {topTournament ? (
          <>
            <p className="mt-1 truncate font-display text-sm font-semibold text-text">
              {topTournament.name}
            </p>
            <p className="mt-0.5 truncate text-xs text-text-muted">
              <span>{topTournament.game_name}</span>
              {topTournamentTag ? ` · ${topTournamentTag}` : ''}
              {' · '}
              {topTournament.status === 'active' ? (
                <span className="font-medium text-accent-bright">
                  {topTournamentActiveLabel}
                </span>
              ) : topTournamentChamp ? (
                <span className="font-medium text-text">
                  {topTournamentChamp.label}: {topTournamentChamp.names}
                </span>
              ) : (
                <span>Finalizado</span>
              )}
            </p>
          </>
        ) : latestGameMatch ? (
          <>
            <p className="mt-1 truncate font-display text-sm font-semibold text-text">
              {latestGameMatch.game_name}
            </p>
            <p className="mt-0.5 truncate text-xs text-text-muted">
              <span
                className={
                  latestGameMatch.outcome === 'win'
                    ? 'font-medium text-accent-bright'
                    : 'font-medium text-text'
                }
              >
                {formatMatchResultSummary(latestGameMatch, memberById)}
              </span>
              <span className="tabular-nums">
                {' '}
                · {formatShortDate(latestGameMatch.played_at)}
              </span>
            </p>
          </>
        ) : null}
      </div>
      <ChevronRightIcon />
    </Link>
  );

  const secondaryActivitiesCards = (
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
      <InviteCard
        group={group}
        subtle={!isFreshGroup}
        onError={setError}
      />
    ) : null;

  const bottomEventsBlock =
    !isFreshGroup && !eventsUnavailable ? (
      hasPastEvents ? (
        <section>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              {hasActiveEvents ? 'Eventos anteriores' : 'Eventos'}
            </h2>
            {!hasActiveEvents && (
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
            )}
          </div>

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
        </section>
      ) : !hasActiveEvents ? (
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
      ) : null
    ) : null;

  return (
    <div className="space-y-5 pb-8">
      {isFreshGroup ? (
        /* Caso 5: Grupo recién creado, todo en 0 */
        <>
          <section className="space-y-2.5">
            <h2 className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Empezá con algo
            </h2>
            <div className="grid grid-cols-2 gap-2">
              <Link
                href={`${basePath}/gastos?new=1`}
                className="rounded-2xl border border-border bg-surface px-4 py-3.5 text-left transition hover:bg-surface-elevated/70 active:scale-[0.99]"
              >
                <p className="text-sm font-semibold text-text">+ Gasto</p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Dividir cuentas
                </p>
              </Link>
              <Link
                href={`${basePath}/juegos?new=tournament`}
                className="rounded-2xl border border-border bg-surface px-4 py-3.5 text-left transition hover:bg-surface-elevated/70 active:scale-[0.99]"
              >
                <p className="text-sm font-semibold text-text">+ Torneo</p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Llave o campeón
                </p>
              </Link>
              <Link
                href={`${basePath}/sorteos`}
                className="rounded-2xl border border-border bg-surface px-4 py-3.5 text-left transition hover:bg-surface-elevated/70 active:scale-[0.99]"
              >
                <p className="text-sm font-semibold text-text">+ Sorteo</p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Ruleta rápida
                </p>
              </Link>
              {!eventsUnavailable && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setCreateEventOpen(true);
                  }}
                  className="rounded-2xl border border-border bg-surface px-4 py-3.5 text-left transition hover:bg-surface-elevated/70 active:scale-[0.99]"
                >
                  <p className="text-sm font-semibold text-text">+ Evento</p>
                  <p className="mt-0.5 text-xs text-text-muted">
                    Viaje o juntada
                  </p>
                </button>
              )}
            </div>
          </section>

          {inviteSection}
        </>
      ) : (
        <>
          {/* 1. Eventos activos arriba si existen */}
          {activeEventsBlock}

          {/* 2/3/4. Protagonista adaptativo según deudas / juegos / gastos */}
          {hasPendingDebts ? (
            <>
              {accountsHeroCard}
              {gamesCompactCard}
              {secondaryActivitiesCards}
              {inviteSection}
            </>
          ) : isGamesHeroMode ? (
            <>
              {gamesHeroCard}
              {accountsCompactRow}
              {secondaryActivitiesCards}
              {inviteSection}
            </>
          ) : (
            <>
              {accountsHeroCard}
              {secondaryActivitiesCards}
              {inviteSection}
            </>
          )}

          {/* 6. Al final de todo: Eventos anteriores o CTA primer evento */}
          {bottomEventsBlock}
        </>
      )}

      <EventFormModal
        open={createEventOpen}
        groupId={group.id}
        activeMembers={activeMembers}
        onSaved={handleEventSaved}
        onClose={() => setCreateEventOpen(false)}
      />
    </div>
  );
}
