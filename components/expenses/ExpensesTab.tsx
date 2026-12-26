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
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { ExpenseForm } from './ExpenseForm';

type ExpensesTabProps = {
  groupId: string;
  currency: string;
  userId: string | null;
  isAdmin: boolean;
  mySeatId: string | null;
  members: Member[];
  expenses: ExpenseWithSplits[];
  initialOpenCreate?: boolean;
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
  initialOpenCreate = false,
  onReload,
  onError,
  onGoToGroupTab,
}: ExpensesTabProps) {
  const [creating, setCreating] = useState(initialOpenCreate);
  const [editingExpense, setEditingExpense] =
    useState<ExpenseWithSplits | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expenseToDelete, setExpenseToDelete] =
    useState<ExpenseWithSplits | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);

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

  const totalSpentCents = useMemo(
    () => expenses.reduce((sum, exp) => sum + exp.amount_cents, 0),
    [expenses]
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

  async function handleSaved() {
    setCreating(false);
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

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs text-text-muted">Total</p>
            <p className="mt-0.5 font-display text-2xl font-extrabold tabular-nums text-text">
              {formatMoney(totalSpentCents, currency)}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-text-muted">
              {expenses.length} {expenses.length === 1 ? 'gasto' : 'gastos'}
            </p>
          </div>

          {!creating && !editingExpense && (
            <button
              type="button"
              disabled={activeMembersCount === 0}
              onClick={() => {
                onError(null);
                setExpenseToDelete(null);
                setCreating(true);
              }}
              className="shrink-0 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
            >
              + Gasto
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
          {expenses.map((expense) => {
            const isExpanded = expandedId === expense.id;
            const canManage = canManageExpense(expense);
            const payerMember = memberById.get(expense.paid_by_member_id);
            const payerName = getMemberLabel(expense.paid_by_member_id);

            return (
              <li
                key={expense.id}
                className="rounded-2xl border border-border bg-surface px-4 py-3.5"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedId(isExpanded ? null : expense.id)
                  }
                  className="flex w-full items-center justify-between gap-3 text-left"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <MemberAvatar
                      name={payerMember?.display_name ?? payerName}
                      seed={expense.paid_by_member_id}
                      size="sm"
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
          })}
        </ul>
      )}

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
