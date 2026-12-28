'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatExpressionForDisplay,
  hasMathOperator,
} from '../../lib/math-input';
import {
  calculateEventMemberSummaries,
  formatEventDateRange,
  formatMoney,
  formatShortDate,
  getEventTimeStatus,
  getTodayLocalISO,
  isEventActiveStatus,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { ExpenseWithSplits, GroupEvent, Member } from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { EventFormModal } from './EventFormModal';
import { ExpenseForm } from './ExpenseForm';

type ExpensesTabProps = {
  groupId: string;
  currency: string;
  userId: string | null;
  isAdmin: boolean;
  mySeatId: string | null;
  members: Member[];
  expenses: ExpenseWithSplits[];
  events: GroupEvent[];
  eventsUnavailable?: boolean;
  initialOpenCreate?: boolean;
  onEventCreated: (event: GroupEvent) => void;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
  onGoToGroupTab: () => void;
};

const UNGROUPED_KEY = '__ungrouped__';

function buildDefaultOpenAccordions(
  orderedEvents: GroupEvent[],
  todayStr: string
): Record<string, boolean> {
  if (orderedEvents.length === 0) return {};

  const active = orderedEvents.filter((ev) =>
    isEventActiveStatus(
      getEventTimeStatus(ev.event_date, ev.end_date, todayStr)
    )
  );

  if (active.length === 1 || active.length === 2) {
    const map: Record<string, boolean> = {};
    for (const ev of active) {
      map[ev.id] = true;
    }
    return map;
  }

  if (active.length > 2) {
    return { [active[0].id]: true };
  }

  return { [orderedEvents[0].id]: true };
}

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

export function ExpensesTab({
  groupId,
  currency,
  userId,
  isAdmin,
  mySeatId,
  members,
  expenses,
  events,
  eventsUnavailable = false,
  initialOpenCreate = false,
  onEventCreated,
  onReload,
  onError,
  onGoToGroupTab,
}: ExpensesTabProps) {
  const [creating, setCreating] = useState(initialOpenCreate);
  const [createDefaultEventId, setCreateDefaultEventId] = useState<
    string | null
  >(null);
  const [editingExpense, setEditingExpense] =
    useState<ExpenseWithSplits | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expenseToDelete, setExpenseToDelete] =
    useState<ExpenseWithSplits | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);

  // Eventos (modales y acordeones)
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<GroupEvent | null>(null);
  const [eventToDelete, setEventToDelete] = useState<GroupEvent | null>(null);
  const [deletingEvent, setDeletingEvent] = useState(false);

  const todayStr = getTodayLocalISO();

  const sortedEvents = useMemo(
    () => sortEventsByPriority(events, todayStr),
    [events, todayStr]
  );

  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>(
    () => buildDefaultOpenAccordions(sortedEvents, todayStr)
  );
  const [openEventSummaries, setOpenEventSummaries] = useState<
    Record<string, boolean>
  >({});
  const initializedDefaultAccordionRef = useRef(sortedEvents.length > 0);

  // Si los eventos llegan después del primer render, aplicar el estado inicial por prioridad
  useEffect(() => {
    if (!initializedDefaultAccordionRef.current && sortedEvents.length > 0) {
      initializedDefaultAccordionRef.current = true;
      setOpenAccordions(buildDefaultOpenAccordions(sortedEvents, todayStr));
    }
  }, [sortedEvents, todayStr]);

  const activeMembersCount = useMemo(
    () => members.filter((m) => m.status === 'active').length,
    [members]
  );

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const member of members) {
      map.set(member.id, member);
    }
    return map;
  }, [members]);

  const { expensesByEventId, ungroupedExpenses } = useMemo(() => {
    const validEventIds = new Set(sortedEvents.map((ev) => ev.id));
    const grouped = new Map<string, ExpenseWithSplits[]>();
    const ungrouped: ExpenseWithSplits[] = [];

    for (const exp of expenses) {
      if (exp.event_id && validEventIds.has(exp.event_id)) {
        const list = grouped.get(exp.event_id) ?? [];
        list.push(exp);
        grouped.set(exp.event_id, list);
      } else {
        ungrouped.push(exp);
      }
    }

    return { expensesByEventId: grouped, ungroupedExpenses: ungrouped };
  }, [expenses, sortedEvents]);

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

  function canDeleteEvent(event: GroupEvent): boolean {
    if (isAdmin) return true;
    return userId !== null && event.created_by_user_id === userId;
  }

  function toggleAccordion(key: string) {
    setOpenAccordions((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function toggleEventSummary(key: string) {
    setOpenEventSummaries((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function openCreateExpense(defaultEventId: string | null) {
    onError(null);
    setExpenseToDelete(null);
    setEditingExpense(null);
    setCreateDefaultEventId(defaultEventId);
    setCreating(true);
    if (defaultEventId) {
      setOpenAccordions((prev) => ({ ...prev, [defaultEventId]: true }));
    }
  }

  async function handleSavedExpense() {
    setCreating(false);
    setCreateDefaultEventId(null);
    setEditingExpense(null);
    onError(null);
    await onReload();
  }

  async function handleConfirmDeleteExpense() {
    if (!supabase || !expenseToDelete) return;

    const expenseId = expenseToDelete.id;
    try {
      setDeletingExpense(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_expense', {
        p_expense_id: expenseId,
      });

      if (rpcError) throw rpcError;

      setExpenseToDelete(null);
      if (expandedId === expenseId) setExpandedId(null);
      await onReload();
    } catch (err) {
      setExpenseToDelete(null);
      onError(getErrorMessage(err, 'No se pudo eliminar el gasto.'));
    } finally {
      setDeletingExpense(false);
    }
  }

  async function handleSavedEvent(saved: GroupEvent) {
    const wasNew = !editingEvent;
    setEventModalOpen(false);
    setEditingEvent(null);
    onError(null);
    if (wasNew) {
      initializedDefaultAccordionRef.current = true;
      setOpenAccordions((prev) => ({ ...prev, [saved.id]: true }));
    }
    await onReload();
  }

  function handleInlineEventCreated(created: GroupEvent) {
    onEventCreated(created);
    initializedDefaultAccordionRef.current = true;
    setOpenAccordions((prev) => ({ ...prev, [created.id]: true }));
  }

  async function handleConfirmDeleteEvent() {
    if (!supabase || !eventToDelete) return;

    const targetId = eventToDelete.id;
    try {
      setDeletingEvent(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_group_event', {
        p_event_id: targetId,
      });

      if (rpcError) throw rpcError;

      setEventToDelete(null);
      await onReload();
    } catch (err) {
      setEventToDelete(null);
      onError(getErrorMessage(err, 'No se pudo eliminar el evento.'));
    } finally {
      setDeletingEvent(false);
    }
  }

  function renderExpenseItem(expense: ExpenseWithSplits, nested = false) {
    const isExpanded = expandedId === expense.id;
    const canManage = canManageExpense(expense);
    const payerMember = memberById.get(expense.paid_by_member_id);
    const payerName = getMemberLabel(expense.paid_by_member_id);

    return (
      <li
        key={expense.id}
        className={
          nested
            ? 'rounded-xl border border-border/80 bg-bg/60 px-3.5 py-3'
            : 'rounded-2xl border border-border bg-surface px-4 py-3.5'
        }
      >
        <button
          type="button"
          onClick={() => setExpandedId(isExpanded ? null : expense.id)}
          className="flex w-full items-center justify-between gap-3 text-left"
        >
          <div className="flex min-w-0 items-center gap-3">
            <MemberAvatar
              name={payerMember?.display_name ?? payerName}
              seed={expense.paid_by_member_id}
              size="sm"
              claimed={payerMember ? payerMember.user_id !== null : true}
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
              {formatMoney(expense.amount_cents, currency)}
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
                        name={splitMember?.display_name ?? 'Integrante'}
                        seed={split.member_id}
                        size="xs"
                        claimed={
                          splitMember ? splitMember.user_id !== null : true
                        }
                      />
                      <div className="min-w-0">
                        <p className="truncate text-text">
                          {getMemberLabel(split.member_id)}
                        </p>
                        {showExpression && (
                          <p className="truncate font-mono text-[11px] text-text-muted">
                            {formatExpressionForDisplay(split.expression!)}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-medium tabular-nums text-text">
                      {formatMoney(split.owed_cents, currency)}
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
                      onError(null);
                      setCreating(false);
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
                      onError(null);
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
  }

  function renderEventSummary(
    summaryKey: string,
    subsetExpenses: ExpenseWithSplits[]
  ) {
    const summaries = calculateEventMemberSummaries(subsetExpenses);
    if (summaries.length === 0) return null;

    summaries.sort((a, b) => {
      if (b.paid_cents !== a.paid_cents) return b.paid_cents - a.paid_cents;
      if (b.owed_cents !== a.owed_cents) return b.owed_cents - a.owed_cents;
      const nameA = memberById.get(a.member_id)?.display_name ?? '';
      const nameB = memberById.get(b.member_id)?.display_name ?? '';
      return nameA.localeCompare(nameB);
    });

    const isSummaryOpen = Boolean(openEventSummaries[summaryKey]);

    return (
      <div className="mb-3 overflow-hidden rounded-xl border border-border/80 bg-bg/50">
        <button
          type="button"
          aria-expanded={isSummaryOpen}
          onClick={() => toggleEventSummary(summaryKey)}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-surface-elevated/40"
        >
          <span className="text-xs font-semibold text-text-muted">
            Resumen del evento
            <span className="ml-1.5 font-normal tabular-nums opacity-80">
              ({summaries.length})
            </span>
          </span>
          <ChevronIcon open={isSummaryOpen} />
        </button>

        {isSummaryOpen && (
          <ul className="space-y-2 border-t border-border/70 px-3 py-2.5">
            {summaries.map((item) => {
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
                      {formatMoney(item.paid_cents, currency)}
                    </p>
                    <p className="text-[11px] text-text-muted">
                      Su parte {formatMoney(item.owed_cents, currency)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  }

  const deleteEventExpenseCount = eventToDelete
    ? (expensesByEventId.get(eventToDelete.id)?.length ?? 0)
    : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs tabular-nums text-text-muted">
          {expenses.length} {expenses.length === 1 ? 'gasto' : 'gastos'}
        </p>

        <div className="flex shrink-0 items-center gap-2">
          {!eventsUnavailable && (
            <button
              type="button"
              onClick={() => {
                onError(null);
                setEditingEvent(null);
                setEventModalOpen(true);
              }}
              className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
            >
              + Nuevo evento
            </button>
          )}
          <button
            type="button"
            disabled={activeMembersCount === 0}
            onClick={() => openCreateExpense(null)}
            className="rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
          >
            + Gasto
          </button>
        </div>
      </div>

      {creating && (
        <ExpenseForm
          key={`new-expense-${createDefaultEventId ?? 'none'}`}
          groupId={groupId}
          currency={currency}
          members={members}
          events={sortedEvents}
          eventsUnavailable={eventsUnavailable}
          defaultEventId={createDefaultEventId}
          mySeatId={mySeatId}
          onEventCreated={handleInlineEventCreated}
          onSaved={handleSavedExpense}
          onCancel={() => {
            setCreating(false);
            setCreateDefaultEventId(null);
          }}
        />
      )}

      {editingExpense && (
        <ExpenseForm
          key={editingExpense.id}
          groupId={groupId}
          currency={currency}
          members={members}
          events={sortedEvents}
          eventsUnavailable={eventsUnavailable}
          mySeatId={mySeatId}
          initialExpense={editingExpense}
          onEventCreated={handleInlineEventCreated}
          onSaved={handleSavedExpense}
          onCancel={() => setEditingExpense(null)}
        />
      )}

      {/* Sin eventos: lista plana exacta como antes */}
      {sortedEvents.length === 0 ? (
        expenses.length === 0 ? (
          <section className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
            <p className="text-sm text-text-muted">Sin gastos todavía.</p>
            {activeMembersCount <= 1 && (
              <button
                type="button"
                onClick={onGoToGroupTab}
                className="mt-4 rounded-xl border border-border bg-surface-elevated px-3.5 py-2 text-xs font-medium text-text transition hover:border-text-muted/50"
              >
                Sumar integrantes
              </button>
            )}
          </section>
        ) : (
          <ul className="space-y-2.5">
            {expenses.map((expense) => renderExpenseItem(expense, false))}
          </ul>
        )
      ) : (
        /* Con 1 o más eventos: acordeones por evento + bloque opcional Sin evento */
        <div className="space-y-3">
          {sortedEvents.map((ev) => {
            const evExpenses = expensesByEventId.get(ev.id) ?? [];
            const evTotalCents = evExpenses.reduce(
              (acc, exp) => acc + Math.trunc(exp.amount_cents),
              0
            );
            const isOpen = Boolean(openAccordions[ev.id]);
            const status = getEventTimeStatus(
              ev.event_date,
              ev.end_date,
              todayStr
            );
            const isActive = isEventActiveStatus(status);
            const dateRangeLabel = formatEventDateRange(
              ev.event_date,
              ev.end_date
            );

            if (isActive) {
              const isOngoing = status === 'ongoing';

              return (
                <section
                  key={ev.id}
                  className={`overflow-hidden rounded-2xl border bg-surface-elevated ${
                    isOngoing
                      ? 'border-border/90 border-l-[3px] border-l-accent-bright'
                      : 'border-text-muted/35'
                  }`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    onClick={() => toggleAccordion(ev.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleAccordion(ev.id);
                      }
                    }}
                    className="cursor-pointer px-4 py-4 transition hover:bg-surface/40"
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
                        {dateRangeLabel && (
                          <span className="text-xs tabular-nums text-text-muted">
                            {dateRangeLabel}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          aria-label={`Agregar gasto a ${ev.title}`}
                          disabled={activeMembersCount === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            openCreateExpense(ev.id);
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded-xl border border-border bg-surface text-base font-semibold text-text transition hover:border-accent-bright hover:text-accent-bright disabled:opacity-40"
                        >
                          +
                        </button>
                        <ChevronIcon open={isOpen} />
                      </div>
                    </div>

                    <h3 className="mt-2 truncate font-display text-lg font-semibold leading-snug text-text">
                      {ev.title}
                    </h3>

                    <div className="mt-2 flex items-baseline justify-between gap-2">
                      {evTotalCents > 0 ? (
                        <span className="font-display text-xl font-semibold tabular-nums text-text">
                          {formatMoney(evTotalCents, currency)}
                        </span>
                      ) : (
                        <span className="text-sm font-medium text-text-muted">
                          Sin gastos
                        </span>
                      )}
                      <span className="text-xs tabular-nums text-text-muted">
                        {evExpenses.length}{' '}
                        {evExpenses.length === 1 ? 'gasto' : 'gastos'}
                      </span>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="border-t border-border bg-surface/75 px-3.5 py-3">
                      {evExpenses.length === 0 ? (
                        <p className="py-3 text-center text-xs text-text-muted">
                          Sin gastos todavía.
                        </p>
                      ) : (
                        <>
                          {renderEventSummary(ev.id, evExpenses)}
                          <ul className="space-y-2">
                            {evExpenses.map((expense) =>
                              renderExpenseItem(expense, true)
                            )}
                          </ul>
                        </>
                      )}

                      <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/70 pt-2.5">
                        <Link
                          href={`/g/${groupId}/eventos/${ev.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-xs font-medium text-accent-bright transition hover:brightness-110"
                        >
                          Ver evento →
                        </Link>

                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              onError(null);
                              setEditingEvent(ev);
                              setEventModalOpen(true);
                            }}
                            className="text-xs font-medium text-text-muted transition hover:text-text"
                          >
                            Editar evento
                          </button>

                          {canDeleteEvent(ev) && (
                            <button
                              type="button"
                              onClick={() => {
                                onError(null);
                                setEventToDelete(ev);
                              }}
                              className="text-xs font-medium text-text-muted transition hover:text-text"
                            >
                              Eliminar
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              );
            }

            return (
              <section
                key={ev.id}
                className="overflow-hidden rounded-2xl border border-border bg-surface/80"
              >
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() => toggleAccordion(ev.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggleAccordion(ev.id);
                    }
                  }}
                  className="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 transition hover:bg-surface-elevated/35"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <h3 className="truncate text-sm font-medium text-text">
                        {ev.title}
                      </h3>
                      {dateRangeLabel && (
                        <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                          · {dateRangeLabel}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                      {evExpenses.length}{' '}
                      {evExpenses.length === 1 ? 'gasto' : 'gastos'}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-sm font-medium tabular-nums text-text-muted">
                      {evTotalCents > 0
                        ? formatMoney(evTotalCents, currency)
                        : 'Sin gastos'}
                    </span>

                    <button
                      type="button"
                      aria-label={`Agregar gasto a ${ev.title}`}
                      disabled={activeMembersCount === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        openCreateExpense(ev.id);
                      }}
                      className="flex h-6 w-6 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text-muted transition hover:border-text-muted/60 hover:text-text disabled:opacity-40"
                    >
                      +
                    </button>

                    <ChevronIcon open={isOpen} />
                  </div>
                </div>

                {isOpen && (
                  <div className="border-t border-border px-3.5 py-3">
                    {evExpenses.length === 0 ? (
                      <p className="py-3 text-center text-xs text-text-muted">
                        Sin gastos todavía.
                      </p>
                    ) : (
                      <>
                        {renderEventSummary(ev.id, evExpenses)}
                        <ul className="space-y-2">
                          {evExpenses.map((expense) =>
                            renderExpenseItem(expense, true)
                          )}
                        </ul>
                      </>
                    )}

                    <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/70 pt-2.5">
                      <Link
                        href={`/g/${groupId}/eventos/${ev.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-xs font-medium text-accent-bright transition hover:brightness-110"
                      >
                        Ver evento →
                      </Link>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            onError(null);
                            setEditingEvent(ev);
                            setEventModalOpen(true);
                          }}
                          className="text-xs font-medium text-text-muted transition hover:text-text"
                        >
                          Editar evento
                        </button>

                        {canDeleteEvent(ev) && (
                          <button
                            type="button"
                            onClick={() => {
                              onError(null);
                              setEventToDelete(ev);
                            }}
                            className="text-xs font-medium text-text-muted transition hover:text-text"
                          >
                            Eliminar
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            );
          })}

          {ungroupedExpenses.length > 0 && (
            <section className="overflow-hidden rounded-2xl border border-border bg-surface/75">
              <div
                role="button"
                tabIndex={0}
                aria-expanded={Boolean(openAccordions[UNGROUPED_KEY])}
                onClick={() => toggleAccordion(UNGROUPED_KEY)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleAccordion(UNGROUPED_KEY);
                  }
                }}
                className="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 transition hover:bg-surface-elevated/35"
              >
                <div className="min-w-0">
                  <h3 className="text-sm font-medium text-text-muted">
                    Sin evento
                  </h3>
                  <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                    {ungroupedExpenses.length}{' '}
                    {ungroupedExpenses.length === 1 ? 'gasto' : 'gastos'}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-medium tabular-nums text-text-muted">
                    {formatMoney(
                      ungroupedExpenses.reduce(
                        (acc, exp) => acc + Math.trunc(exp.amount_cents),
                        0
                      ),
                      currency
                    )}
                  </span>
                  <ChevronIcon open={Boolean(openAccordions[UNGROUPED_KEY])} />
                </div>
              </div>

              {Boolean(openAccordions[UNGROUPED_KEY]) && (
                <div className="border-t border-border px-3.5 py-3">
                  {renderEventSummary(UNGROUPED_KEY, ungroupedExpenses)}
                  <ul className="space-y-2">
                    {ungroupedExpenses.map((expense) =>
                      renderExpenseItem(expense, true)
                    )}
                  </ul>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      <EventFormModal
        open={eventModalOpen}
        groupId={groupId}
        activeMembers={members.filter((m) => m.status === 'active')}
        initialEvent={editingEvent}
        onSaved={handleSavedEvent}
        onClose={() => {
          setEventModalOpen(false);
          setEditingEvent(null);
        }}
      />

      <ConfirmDialog
        open={eventToDelete !== null}
        title="Eliminar evento"
        description={
          eventToDelete
            ? deleteEventExpenseCount > 0
              ? `Se elimina el evento "${eventToDelete.title}". Sus ${deleteEventExpenseCount} ${
                  deleteEventExpenseCount === 1
                    ? 'gasto queda'
                    : 'gastos quedan'
                } en Sin evento.`
              : `¿Eliminar el evento "${eventToDelete.title}"?`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingEvent}
        onConfirm={handleConfirmDeleteEvent}
        onClose={() => setEventToDelete(null)}
      />

      <ConfirmDialog
        open={expenseToDelete !== null}
        title="Eliminar gasto"
        description={
          expenseToDelete
            ? `¿Seguro que quieres eliminar "${expenseToDelete.title}" (${formatMoney(expenseToDelete.amount_cents, currency)})? Los saldos del grupo se recalcularán.`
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
