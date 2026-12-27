'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useGroupContext } from '../../../../components/group/GroupContext';
import {
  formatMatchResultSummary,
  getTournamentActiveStatusLabel,
  getTournamentChampionSummary,
  sortTournaments,
} from '../../../../lib/games';
import {
  calculateBalances,
  calculateMinimumTransfers,
  formatEventDateRange,
  formatMoney,
  getEventTimeStatus,
  getTodayLocalISO,
  isEventActiveStatus,
  sortEventsByPriority,
} from '../../../../lib/money';
import type { Member } from '../../../../lib/types';

export default function GroupActivitiesPage() {
  const {
    group,
    members,
    mySeat,
    expenses,
    events,
    settlements,
    draws,
    secretSantas,
    gameMatches,
    tournaments,
    tournamentMatches,
  } = useGroupContext();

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
  }, [members, mySeat, expenses, settlements]);

  const todayStr = getTodayLocalISO();

  const topActiveEvent = useMemo(() => {
    const ordered = sortEventsByPriority(events, todayStr);
    const first = ordered.find((ev) =>
      isEventActiveStatus(
        getEventTimeStatus(ev.event_date, ev.end_date, todayStr)
      )
    );
    if (!first) return null;

    const status = getEventTimeStatus(
      first.event_date,
      first.end_date,
      todayStr
    );
    const totalCents = expenses.reduce(
      (acc, exp) =>
        exp.event_id === first.id ? acc + Math.trunc(exp.amount_cents) : acc,
      0
    );
    const dateLabel = formatEventDateRange(first.event_date, first.end_date);

    return {
      event: first,
      status,
      totalCents,
      dateLabel,
    };
  }, [events, expenses, todayStr]);

  const latestDraw = draws[0] ?? null;
  const latestSecretSanta = secretSantas[0] ?? null;
  const latestGameMatch = gameMatches[0] ?? null;
  const topTournament = useMemo(
    () => sortTournaments(tournaments)[0] ?? null,
    [tournaments]
  );
  const topTournamentChamp = topTournament
    ? getTournamentChampionSummary(topTournament, memberById)
    : null;
  const topTournamentActiveLabel = topTournament
    ? getTournamentActiveStatusLabel(topTournament, tournamentMatches)
    : 'En curso';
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
                  {pendingTransfersCount > 0 ? (
                    <>
                      {pendingTransfersCount} por saldar
                      {mySeat && myNetCents !== 0 && (
                        <>
                          {' · '}
                          <span
                            className={
                              myNetCents > 0
                                ? 'font-medium text-positive'
                                : 'font-medium text-negative'
                            }
                          >
                            {myNetCents > 0 ? '+' : '-'}
                            {formatMoney(Math.abs(myNetCents), group.currency)}
                          </span>
                        </>
                      )}
                    </>
                  ) : expenses.length > 0 ? (
                    'Todo saldado'
                  ) : (
                    'Sin gastos todavía.'
                  )}
                </p>
                {topActiveEvent && (
                  <p className="mt-1 truncate text-[11px] tabular-nums text-text-muted">
                    <span
                      className={
                        topActiveEvent.status === 'ongoing'
                          ? 'font-medium text-accent-bright'
                          : 'font-medium text-text'
                      }
                    >
                      {topActiveEvent.status === 'ongoing'
                        ? 'En curso'
                        : 'Próximo'}
                    </span>
                    : {topActiveEvent.event.title}
                    {topActiveEvent.totalCents > 0
                      ? ` · ${formatMoney(topActiveEvent.totalCents, group.currency)}`
                      : topActiveEvent.dateLabel
                        ? ` · ${topActiveEvent.dateLabel}`
                        : ''}
                  </p>
                )}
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

      <Link
        href={`${basePath}/amigo-invisible`}
        className="block rounded-2xl border border-border bg-surface p-4 transition hover:border-text-muted/40 hover:bg-surface-elevated/70 active:scale-[0.99]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-warning/15 font-display text-sm font-bold text-warning">
                ✦
              </span>
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-text">
                  Amigo Invisible
                </p>
                <p className="mt-0.5 truncate text-xs text-text-muted">
                  {latestSecretSanta
                    ? latestSecretSanta.title
                    : 'Sin juegos todavía'}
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
        href={`${basePath}/juegos`}
        className="block rounded-2xl border border-border bg-surface p-4 transition hover:border-text-muted/40 hover:bg-surface-elevated/70 active:scale-[0.99]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-elevated font-display text-sm font-bold text-text">
                ★
              </span>
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-text">
                  Torneos
                </p>
                <p className="mt-0.5 truncate text-xs text-text-muted">
                  {topTournament ? (
                    topTournament.status === 'active' ? (
                      <>
                        <span className="font-medium text-accent-bright">
                          {topTournamentActiveLabel}
                        </span>
                        : {topTournament.name} · {topTournament.game_name}
                      </>
                    ) : (
                      <>
                        {topTournament.name}
                        {topTournamentChamp
                          ? ` · ${topTournamentChamp.label}: ${topTournamentChamp.names}`
                          : ` · ${topTournament.game_name}`}
                      </>
                    )
                  ) : latestGameMatch ? (
                    `${latestGameMatch.game_name} · ${formatMatchResultSummary(latestGameMatch, memberById)}`
                  ) : (
                    'Sin torneos todavía'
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
