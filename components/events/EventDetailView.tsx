'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  formatMatchResultSummary,
  getTournamentActiveStatusLabel,
  getTournamentChampionSummary,
  getTournamentShortTag,
  sortTournaments,
} from '../../lib/games';
import {
  formatExpressionForDisplay,
  hasMathOperator,
} from '../../lib/math-input';
import {
  calculateEventMemberSummaries,
  formatEventDateRange,
  formatMoney,
  formatShortDate,
  formatTimestampDate,
  getEventTimeStatus,
  getTodayLocalISO,
  isEventActiveStatus,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { ExpenseWithSplits, GroupEvent, Member } from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { EventFormModal } from '../expenses/EventFormModal';
import { ExpenseForm } from '../expenses/ExpenseForm';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';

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

function buildUnlinkDescription(
  title: string,
  expensesCount: number,
  drawsCount: number,
  secretSantasCount: number,
  matchesCount: number,
  tournamentsCount: number
): string {
  const parts: string[] = [];
  if (expensesCount > 0) {
    parts.push(
      `${expensesCount} ${expensesCount === 1 ? 'gasto' : 'gastos'}`
    );
  }
  if (drawsCount > 0) {
    parts.push(`${drawsCount} ${drawsCount === 1 ? 'sorteo' : 'sorteos'}`);
  }
  if (secretSantasCount > 0) {
    parts.push(
      `${secretSantasCount} ${
        secretSantasCount === 1 ? 'Amigo Invisible' : 'juegos de Amigo Invisible'
      }`
    );
  }
  if (tournamentsCount > 0) {
    parts.push(
      `${tournamentsCount} ${tournamentsCount === 1 ? 'torneo' : 'torneos'}`
    );
  }
  if (matchesCount > 0) {
    parts.push(
      `${matchesCount} ${matchesCount === 1 ? 'partida' : 'partidas'}`
    );
  }

  if (parts.length === 0) {
    return `¿Eliminar el evento "${title}"?`;
  }

  const joined =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;

  return `Se elimina el evento "${title}". Quedarán sin evento: ${joined}.`;
}

export function EventDetailView({ eventId }: { eventId: string }) {
  const router = useRouter();
  const {
    group,
    userId,
    isAdmin,
    mySeat,
    members,
    activeMembers,
    expenses,
    events,
    eventsUnavailable,
    draws,
    secretSantas,
    gameMatches,
    tournaments,
    tournamentMatches,
    onEventCreated,
    reload,
    setError,
  } = useGroupContext();

  const [creatingExpense, setCreatingExpense] = useState(false);
  const [editingExpense, setEditingExpense] =
    useState<ExpenseWithSplits | null>(null);
  const [expandedExpenseId, setExpandedExpenseId] = useState<string | null>(
    null
  );
  const [expenseToDelete, setExpenseToDelete] =
    useState<ExpenseWithSplits | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);

  const [summaryOpen, setSummaryOpen] = useState(false);

  const [editEventOpen, setEditEventOpen] = useState(false);
  const [deleteEventOpen, setDeleteEventOpen] = useState(false);
  const [deletingEvent, setDeletingEvent] = useState(false);

  const basePath = `/g/${group.id}`;

  const event = useMemo(
    () => events.find((ev) => ev.id === eventId) ?? null,
    [events, eventId]
  );

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const eventExpenses = useMemo(
    () => expenses.filter((exp) => exp.event_id === eventId),
    [expenses, eventId]
  );

  const eventTotalCents = useMemo(
    () =>
      eventExpenses.reduce(
        (acc, exp) => acc + Math.trunc(exp.amount_cents),
        0
      ),
    [eventExpenses]
  );

  const eventSummaries = useMemo(() => {
    const list = calculateEventMemberSummaries(eventExpenses);
    return list.sort((a, b) => {
      if (b.paid_cents !== a.paid_cents) return b.paid_cents - a.paid_cents;
      if (b.owed_cents !== a.owed_cents) return b.owed_cents - a.owed_cents;
      const nameA = memberById.get(a.member_id)?.display_name ?? '';
      const nameB = memberById.get(b.member_id)?.display_name ?? '';
      return nameA.localeCompare(nameB);
    });
  }, [eventExpenses, memberById]);

  const eventDraws = useMemo(
    () => draws.filter((d) => d.event_id === eventId),
    [draws, eventId]
  );

  const eventSecretSantas = useMemo(
    () => secretSantas.filter((ss) => ss.event_id === eventId),
    [secretSantas, eventId]
  );

  const eventMatches = useMemo(
    () => gameMatches.filter((m) => m.event_id === eventId),
    [gameMatches, eventId]
  );

  const eventTournaments = useMemo(
    () => sortTournaments(tournaments.filter((t) => t.event_id === eventId)),
    [tournaments, eventId]
  );

  function getMemberLabel(memberId: string): string {
    const member = memberById.get(memberId);
    if (!member) return 'Integrante';
    return member.status === 'archived'
      ? `${member.display_name} (archivado)`
      : member.display_name;
  }

  function canManageExpense(expense: ExpenseWithSplits): boolean {
    if (isAdmin) return true;
    return userId !== null && expense.created_by_user_id === userId;
  }

  function canDeleteEvent(ev: GroupEvent): boolean {
    if (isAdmin) return true;
    return userId !== null && ev.created_by_user_id === userId;
  }

  async function handleSavedExpense() {
    setCreatingExpense(false);
    setEditingExpense(null);
    setError(null);
    await reload();
  }

  async function handleConfirmDeleteExpense() {
    if (!supabase || !expenseToDelete) return;
    const targetId = expenseToDelete.id;
    try {
      setDeletingExpense(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_expense', {
        p_expense_id: targetId,
      });

      if (rpcError) throw rpcError;

      setExpenseToDelete(null);
      if (expandedExpenseId === targetId) setExpandedExpenseId(null);
      await reload();
    } catch (err) {
      setExpenseToDelete(null);
      setError(getErrorMessage(err, 'No se pudo eliminar el gasto.'));
    } finally {
      setDeletingExpense(false);
    }
  }

  async function handleSavedEvent() {
    setEditEventOpen(false);
    setError(null);
    await reload();
  }

  async function handleConfirmDeleteEvent() {
    if (!supabase || !event) return;
    try {
      setDeletingEvent(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_group_event', {
        p_event_id: event.id,
      });

      if (rpcError) throw rpcError;

      setDeleteEventOpen(false);
      await reload();
      router.replace(basePath);
    } catch (err) {
      setDeleteEventOpen(false);
      setError(getErrorMessage(err, 'No se pudo eliminar el evento.'));
    } finally {
      setDeletingEvent(false);
    }
  }

  if (!event) {
    return (
      <div className="space-y-4">
        <Link
          href={basePath}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted transition hover:text-text"
        >
          <span aria-hidden="true">←</span>
          Inicio
        </Link>

        <section className="rounded-2xl border border-border bg-surface p-6 text-center">
          <p className="text-sm font-medium text-text">
            No se encontró este evento.
          </p>
          <Link
            href={basePath}
            className="mt-4 inline-flex rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
          >
            ← Inicio
          </Link>
        </section>
      </div>
    );
  }

  const todayStr = getTodayLocalISO();
  const status = getEventTimeStatus(event.event_date, event.end_date, todayStr);
  const isActive = isEventActiveStatus(status);
  const isOngoing = status === 'ongoing';
  const dateRangeLabel = formatEventDateRange(event.event_date, event.end_date);

  return (
    <div className="space-y-5">
      <div>
        <Link
          href={basePath}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted transition hover:text-text"
        >
          <span aria-hidden="true">←</span>
          Inicio
        </Link>
      </div>

      {/* Encabezado del evento */}
      <section
        className={`rounded-2xl border p-4 ${
          isOngoing
            ? 'border-border/90 border-l-[3px] border-l-accent-bright bg-surface-elevated'
            : isActive
              ? 'border-text-muted/35 bg-surface-elevated'
              : 'border-border bg-surface'
        }`}
      >
        {(isActive || dateRangeLabel) && (
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            {isActive && (
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  isOngoing
                    ? 'bg-accent/15 text-accent-bright'
                    : 'border border-border bg-surface text-text'
                }`}
              >
                {isOngoing ? 'En curso' : 'Próximo'}
              </span>
            )}
            {dateRangeLabel && (
              <span className="text-xs tabular-nums text-text-muted">
                {dateRangeLabel}
              </span>
            )}
          </div>
        )}

        <h2 className="font-display text-xl font-bold leading-snug text-text">
          {event.title}
        </h2>

        <div className="mt-3 flex items-center justify-end gap-3 border-t border-border/70 pt-2.5">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setEditEventOpen(true);
            }}
            className="text-xs font-medium text-text-muted transition hover:text-text"
          >
            Editar
          </button>
          {canDeleteEvent(event) && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setDeleteEventOpen(true);
              }}
              className="text-xs font-medium text-text-muted transition hover:text-text"
            >
              Eliminar
            </button>
          )}
        </div>
      </section>

      {/* Bloque 1: Gastos del evento */}
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Gastos
            </p>
            {eventTotalCents > 0 ? (
              <p className="mt-1 font-display text-xl font-bold tabular-nums text-text">
                {formatMoney(eventTotalCents, group.currency)}
              </p>
            ) : (
              <p className="mt-1 text-sm font-medium text-text-muted">
                Sin gastos
              </p>
            )}
            {eventExpenses.length > 0 && (
              <p className="mt-0.5 text-xs tabular-nums text-text-muted">
                {eventExpenses.length}{' '}
                {eventExpenses.length === 1 ? 'gasto' : 'gastos'}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <button
              type="button"
              disabled={activeMembers.length === 0}
              onClick={() => {
                setError(null);
                setEditingExpense(null);
                setCreatingExpense(true);
              }}
              className="rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
            >
              + Gasto
            </button>
            <Link
              href={`${basePath}/gastos?view=saldos`}
              className="text-[11px] font-medium text-text-muted transition hover:text-text"
            >
              Saldos del grupo →
            </Link>
          </div>
        </div>

        {eventExpenses.length > 0 && (
          <div className="mt-4 space-y-3 border-t border-border pt-3.5">
            {eventSummaries.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-border/80 bg-bg/50">
                <button
                  type="button"
                  aria-expanded={summaryOpen}
                  onClick={() => setSummaryOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface-elevated/40"
                >
                  <span className="text-xs font-semibold text-text-muted">
                    Resumen del evento
                    <span className="ml-1.5 font-normal tabular-nums opacity-80">
                      ({eventSummaries.length})
                    </span>
                  </span>
                  <ChevronIcon open={summaryOpen} />
                </button>

                {summaryOpen && (
                  <ul className="space-y-2 border-t border-border/70 px-3 py-2.5">
                    {eventSummaries.map((item) => {
                      const member = memberById.get(item.member_id);
                      return (
                        <li
                          key={item.member_id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <MemberAvatar
                              name={member?.display_name ?? 'Integrante'}
                              seed={item.member_id}
                              size="xs"
                              claimed={member ? member.user_id !== null : true}
                            />
                            <span className="truncate font-medium text-text">
                              {getMemberLabel(item.member_id)}
                            </span>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <p className="text-text">
                              <span className="text-text-muted">Pagó </span>
                              {formatMoney(item.paid_cents, group.currency)}
                            </p>
                            <p className="text-[11px] text-text-muted">
                              Su parte{' '}
                              {formatMoney(item.owed_cents, group.currency)}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            <ul className="space-y-2">
              {eventExpenses.map((expense) => {
                const isExpanded = expandedExpenseId === expense.id;
                const canManage = canManageExpense(expense);
                const payerMember = memberById.get(expense.paid_by_member_id);
                const payerName = getMemberLabel(expense.paid_by_member_id);

                return (
                  <li
                    key={expense.id}
                    className="rounded-xl border border-border/80 bg-bg/60 px-3.5 py-3"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedExpenseId(isExpanded ? null : expense.id)
                      }
                      className="flex w-full items-center justify-between gap-3 text-left"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <MemberAvatar
                          name={payerMember?.display_name ?? payerName}
                          seed={expense.paid_by_member_id}
                          size="sm"
                          claimed={
                            payerMember ? payerMember.user_id !== null : true
                          }
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-text">
                            {expense.title}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-text-muted">
                            {payerName} · {formatShortDate(expense.expense_date)}
                          </p>
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <p className="font-display text-sm font-bold tabular-nums text-text">
                          {formatMoney(expense.amount_cents, group.currency)}
                        </p>
                        <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                          {expense.split_type === 'equal'
                            ? `Igual (${expense.splits.length})`
                            : `Exacto (${expense.splits.length})`}
                        </p>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="mt-3 border-t border-border pt-3">
                        <p className="mb-2 text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                          División
                        </p>
                        <ul className="space-y-2">
                          {expense.splits.map((split) => {
                            const splitMember = memberById.get(split.member_id);
                            const showExpression =
                              split.expression !== null &&
                              hasMathOperator(split.expression);

                            return (
                              <li
                                key={split.member_id}
                                className="flex items-start justify-between gap-2 text-xs"
                              >
                                <div className="flex min-w-0 items-start gap-2">
                                  <MemberAvatar
                                    name={
                                      splitMember?.display_name ?? 'Integrante'
                                    }
                                    seed={split.member_id}
                                    size="xs"
                                    claimed={
                                      splitMember
                                        ? splitMember.user_id !== null
                                        : true
                                    }
                                  />
                                  <div className="min-w-0">
                                    <p className="truncate text-text">
                                      {getMemberLabel(split.member_id)}
                                    </p>
                                    {showExpression && (
                                      <p className="truncate font-mono text-[11px] text-text-muted">
                                        {formatExpressionForDisplay(
                                          split.expression!
                                        )}
                                      </p>
                                    )}
                                  </div>
                                </div>
                                <span className="shrink-0 font-medium tabular-nums text-text">
                                  {formatMoney(split.owed_cents, group.currency)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>

                        {canManage && (
                          <div className="mt-3.5 border-t border-border/80 pt-3">
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setCreatingExpense(false);
                                  setExpenseToDelete(null);
                                  setEditingExpense(expense);
                                }}
                                className="flex-1 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setExpenseToDelete(expense);
                                }}
                                className="rounded-lg border border-border bg-transparent px-3 py-1.5 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                              >
                                Eliminar
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {/* Bloque 2: Amigo Invisible vinculado (solo si hay al menos 1) */}
      {eventSecretSantas.length > 0 && (
        <section className="rounded-2xl border border-border bg-surface p-4">
          <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
            Amigo Invisible
          </p>
          <ul className="mt-2.5 space-y-2">
            {eventSecretSantas.map((game) => (
              <li
                key={game.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-border/80 bg-bg/60 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-bold text-text">
                    {game.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs tabular-nums text-text-muted">
                    {game.participants.length} participantes
                    {game.budget_label ? ` · ${game.budget_label}` : ''}
                  </p>
                </div>
                <Link
                  href={`${basePath}/amigo-invisible?eventId=${event.id}`}
                  className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-text transition hover:border-text-muted/50"
                >
                  Ver
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Bloque 3: Sorteos vinculados (solo si hay al menos 1) */}
      {eventDraws.length > 0 && (
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Sorteos
            </p>
            <Link
              href={`${basePath}/sorteos?eventId=${event.id}`}
              className="text-[11px] font-medium text-text-muted transition hover:text-text"
            >
              Ver todos →
            </Link>
          </div>
          <ul className="mt-2.5 space-y-2">
            {eventDraws.map((draw) => (
              <li key={draw.id}>
                <Link
                  href={`${basePath}/sorteos`}
                  className="block rounded-xl border border-border/80 bg-bg/60 px-3.5 py-2.5 transition hover:border-text-muted/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="truncate font-display text-sm font-semibold text-text">
                        {draw.title}
                      </p>
                      {draw.draw_type === 'items' && (
                        <span className="shrink-0 rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                          Opciones
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                      {formatTimestampDate(draw.created_at)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs font-medium text-accent-bright">
                    {draw.winners
                      .map((w) =>
                        draw.draw_type === 'members' && w.member_id === null
                          ? `${w.display_name} (invitado)`
                          : w.display_name
                      )
                      .join(', ')}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Bloque 4: Torneos y partidas vinculados (solo si hay al menos 1) */}
      {(eventTournaments.length > 0 || eventMatches.length > 0) && (
        <section className="rounded-2xl border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
              Juegos
            </p>
            <Link
              href={`${basePath}/juegos?eventId=${event.id}`}
              className="text-[11px] font-medium text-text-muted transition hover:text-text"
            >
              Ver todos →
            </Link>
          </div>
          <ul className="mt-2.5 space-y-2">
            {eventTournaments.map((t) => {
              const champ = getTournamentChampionSummary(t, memberById);
              const tDate = formatEventDateRange(t.played_at, null);
              const tTag = getTournamentShortTag(t);
              const tActiveLabel = getTournamentActiveStatusLabel(
                t,
                tournamentMatches
              );
              return (
                <li key={t.id}>
                  <Link
                    href={`${basePath}/juegos/torneos/${t.id}`}
                    className="block rounded-xl border border-border/80 bg-bg/60 px-3.5 py-2.5 transition hover:border-text-muted/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-display text-sm font-semibold text-text">
                        {t.name}
                      </p>
                      {tDate && (
                        <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                          {tDate}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-text-muted">
                      <span>{t.game_name}</span>
                      {tTag ? ` · ${tTag}` : ''}
                      {' · '}
                      {t.status === 'active' ? (
                        <span className="font-medium text-accent-bright">
                          {tActiveLabel}
                        </span>
                      ) : champ ? (
                        <span className="font-medium text-text">
                          {champ.label}: {champ.names}
                        </span>
                      ) : (
                        <span>Finalizado</span>
                      )}
                    </p>
                  </Link>
                </li>
              );
            })}

            {eventMatches.map((match) => (
              <li key={match.id}>
                <Link
                  href={`${basePath}/juegos?eventId=${event.id}`}
                  className="block rounded-xl border border-border/80 bg-bg/60 px-3.5 py-2.5 transition hover:border-text-muted/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate font-display text-sm font-semibold text-text">
                      {match.game_name}
                    </p>
                    <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                      {formatShortDate(match.played_at)}
                    </span>
                  </div>
                  <p
                    className={`mt-0.5 truncate text-xs font-medium ${
                      match.outcome === 'win'
                        ? 'text-accent-bright'
                        : 'text-text-muted'
                    }`}
                  >
                    {formatMatchResultSummary(match, memberById)}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Bloque 5: Acciones discretas para sumar actividades al evento */}
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`${basePath}/juegos?new=tournament&eventId=${event.id}`}
          className="rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
        >
          + Torneo
        </Link>
        <Link
          href={`${basePath}/juegos?new=1&eventId=${event.id}`}
          className="rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
        >
          + Partida
        </Link>
        <Link
          href={`${basePath}/sorteos?eventId=${event.id}`}
          className="rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
        >
          + Sorteo
        </Link>
        <Link
          href={`${basePath}/amigo-invisible?new=1&eventId=${event.id}`}
          className="rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
        >
          + Amigo Invisible
        </Link>
      </div>

      {creatingExpense && (
        <ExpenseForm
          key={`event-expense-${event.id}`}
          groupId={group.id}
          currency={group.currency}
          members={members}
          events={events}
          eventsUnavailable={eventsUnavailable}
          defaultEventId={event.id}
          mySeatId={mySeat?.id ?? null}
          onEventCreated={onEventCreated}
          onSaved={handleSavedExpense}
          onCancel={() => setCreatingExpense(false)}
        />
      )}

      {editingExpense && (
        <ExpenseForm
          key={editingExpense.id}
          groupId={group.id}
          currency={group.currency}
          members={members}
          events={events}
          eventsUnavailable={eventsUnavailable}
          mySeatId={mySeat?.id ?? null}
          initialExpense={editingExpense}
          onEventCreated={onEventCreated}
          onSaved={handleSavedExpense}
          onCancel={() => setEditingExpense(null)}
        />
      )}

      <EventFormModal
        open={editEventOpen}
        groupId={group.id}
        initialEvent={event}
        onSaved={handleSavedEvent}
        onClose={() => setEditEventOpen(false)}
      />

      <ConfirmDialog
        open={deleteEventOpen}
        title="Eliminar evento"
        description={buildUnlinkDescription(
          event.title,
          eventExpenses.length,
          eventDraws.length,
          eventSecretSantas.length,
          eventMatches.length,
          eventTournaments.length
        )}
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingEvent}
        onConfirm={handleConfirmDeleteEvent}
        onClose={() => setDeleteEventOpen(false)}
      />

      <ConfirmDialog
        open={expenseToDelete !== null}
        title="Eliminar gasto"
        description={
          expenseToDelete
            ? `¿Seguro que quieres eliminar "${expenseToDelete.title}" (${formatMoney(expenseToDelete.amount_cents, group.currency)})? Los saldos del grupo se recalcularán.`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingExpense}
        onConfirm={handleConfirmDeleteExpense}
        onClose={() => setExpenseToDelete(null)}
      />
    </div>
  );
}
