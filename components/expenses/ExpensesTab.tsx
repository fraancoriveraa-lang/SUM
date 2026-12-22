'use client';

import { useMemo, useState } from 'react';
import {
  formatExpressionForDisplay,
  hasMathOperator,
} from '../../lib/math-input';
import { formatMoney, formatShortDate } from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { ExpenseWithSplits, Member } from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { ExpenseForm } from './ExpenseForm';

type ExpensesTabProps = {
  groupId: string;
  currency: string;
  userId: string | null;
  isAdmin: boolean;
  mySeatId: string | null;
  members: Member[];
  expenses: ExpenseWithSplits[];
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
  onGoToGroupTab: () => void;
};

export function ExpensesTab({
  groupId,
  currency,
  userId,
  isAdmin,
  mySeatId,
  members,
  expenses,
  onReload,
  onError,
  onGoToGroupTab,
}: ExpensesTabProps) {
  const [creating, setCreating] = useState(false);
  const [editingExpense, setEditingExpense] =
    useState<ExpenseWithSplits | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const activeMembersCount = useMemo(
    () => members.filter((m) => m.status === 'active').length,
    [members]
  );

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of members) {
      map.set(
        member.id,
        member.status === 'archived'
          ? `${member.display_name} (archivado)`
          : member.display_name
      );
    }
    return map;
  }, [members]);

  const totalSpentCents = useMemo(
    () => expenses.reduce((sum, exp) => sum + exp.amount_cents, 0),
    [expenses]
  );

  function canManageExpense(expense: ExpenseWithSplits): boolean {
    if (isAdmin) return true;
    return userId !== null && expense.created_by_user_id === userId;
  }

  async function handleSaved() {
    setCreating(false);
    setEditingExpense(null);
    onError(null);
    await onReload();
  }

  async function handleDeleteExpense(expenseId: string) {
    if (!supabase) return;

    try {
      setDeletingId(expenseId);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_expense', {
        p_expense_id: expenseId,
      });

      if (rpcError) throw rpcError;

      setConfirmDeleteId(null);
      if (expandedId === expenseId) setExpandedId(null);
      await onReload();
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo eliminar el gasto.'));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs text-zinc-400">Total gastado</p>
            <p className="mt-0.5 text-2xl font-bold tabular-nums text-zinc-100">
              {formatMoney(totalSpentCents, currency)}
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              {expenses.length}{' '}
              {expenses.length === 1 ? 'gasto cargado' : 'gastos cargados'}
            </p>
          </div>

          {!creating && !editingExpense && (
            <button
              type="button"
              disabled={activeMembersCount === 0}
              onClick={() => {
                onError(null);
                setConfirmDeleteId(null);
                setCreating(true);
              }}
              className="shrink-0 rounded-xl bg-zinc-100 px-3.5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
            >
              + Cargar gasto
            </button>
          )}
        </div>
      </section>

      {creating && (
        <ExpenseForm
          key="new-expense"
          groupId={groupId}
          currency={currency}
          members={members}
          mySeatId={mySeatId}
          onSaved={handleSaved}
          onCancel={() => setCreating(false)}
        />
      )}

      {editingExpense && (
        <ExpenseForm
          key={editingExpense.id}
          groupId={groupId}
          currency={currency}
          members={members}
          mySeatId={mySeatId}
          initialExpense={editingExpense}
          onSaved={handleSaved}
          onCancel={() => setEditingExpense(null)}
        />
      )}

      {expenses.length === 0 ? (
        <section className="rounded-2xl border border-dashed border-zinc-800 px-4 py-8 text-center">
          <p className="text-sm text-zinc-300">
            Todavía no cargaron ningún gasto.
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            {activeMembersCount <= 1
              ? 'Podés sumar más personas desde la pestaña Grupo o cargar el primer gasto ahora.'
              : 'Tocá "+ Cargar gasto" para empezar a dividir las cuentas.'}
          </p>
          {activeMembersCount <= 1 && (
            <button
              type="button"
              onClick={onGoToGroupTab}
              className="mt-4 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
            >
              Invitar o sumar integrantes
            </button>
          )}
        </section>
      ) : (
        <ul className="space-y-2.5">
          {expenses.map((expense) => {
            const isExpanded = expandedId === expense.id;
            const canManage = canManageExpense(expense);
            const payerName =
              memberNameById.get(expense.paid_by_member_id) ?? 'Integrante';

            return (
              <li
                key={expense.id}
                className="rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-3.5"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedId(isExpanded ? null : expense.id)
                  }
                  className="flex w-full items-start justify-between gap-3 text-left"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-zinc-100">
                      {expense.title}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Pagó {payerName} · {formatShortDate(expense.expense_date)}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-sm font-bold tabular-nums text-zinc-100">
                      {formatMoney(expense.amount_cents, currency)}
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      {expense.split_type === 'equal'
                        ? `Igual (${expense.splits.length})`
                        : `Exacto (${expense.splits.length})`}
                    </p>
                  </div>
                </button>

                {isExpanded && (
                  <div className="mt-3 border-t border-zinc-800 pt-3">
                    <p className="mb-2 text-[11px] font-medium tracking-wide text-zinc-500 uppercase">
                      División del gasto
                    </p>
                    <ul className="space-y-1.5">
                      {expense.splits.map((split) => {
                        const showExpression =
                          split.expression !== null &&
                          hasMathOperator(split.expression);

                        return (
                          <li
                            key={split.member_id}
                            className="flex items-start justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-zinc-300">
                                {memberNameById.get(split.member_id) ??
                                  'Integrante'}
                              </p>
                              {showExpression && (
                                <p className="truncate font-mono text-[11px] text-zinc-500">
                                  {formatExpressionForDisplay(split.expression!)}
                                </p>
                              )}
                            </div>
                            <span className="shrink-0 font-medium tabular-nums text-zinc-200">
                              {formatMoney(split.owed_cents, currency)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>

                    {canManage && (
                      <div className="mt-3.5 border-t border-zinc-800/80 pt-3">
                        {confirmDeleteId === expense.id ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-red-300">
                              ¿Borrar este gasto?
                            </span>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={deletingId === expense.id}
                                onClick={() => handleDeleteExpense(expense.id)}
                                className="rounded-lg bg-red-500/20 px-2.5 py-1 text-xs font-semibold text-red-200 transition hover:bg-red-500/30 disabled:opacity-50"
                              >
                                {deletingId === expense.id
                                  ? 'Borrando...'
                                  : 'Sí, borrar'}
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === expense.id}
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
                              >
                                No
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                onError(null);
                                setCreating(false);
                                setConfirmDeleteId(null);
                                setEditingExpense(expense);
                              }}
                              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(expense.id)}
                              className="rounded-lg border border-red-900/60 bg-red-950/30 px-3 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-950/60"
                            >
                              Borrar
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
