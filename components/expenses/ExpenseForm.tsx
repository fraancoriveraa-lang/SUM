'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  centsToInputValue,
  formatMoney,
  getTodayLocalISO,
  parseMoneyToCents,
  splitEqually,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  ExpenseWithSplits,
  Member,
  SplitInput,
  SplitType,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';

type ExpenseFormProps = {
  groupId: string;
  currency: string;
  members: Member[];
  mySeatId: string | null;
  initialExpense?: ExpenseWithSplits | null;
  onSaved: () => Promise<void>;
  onCancel: () => void;
};

export function ExpenseForm({
  groupId,
  currency,
  members,
  mySeatId,
  initialExpense = null,
  onSaved,
  onCancel,
}: ExpenseFormProps) {
  const isEditing = Boolean(initialExpense);

  // Al crear: solo integrantes activos.
  // Al editar: activos + archivados que ya participaban en el gasto.
  const selectableMembers = useMemo(() => {
    if (!initialExpense) {
      return members.filter((m) => m.status === 'active');
    }

    const involvedIds = new Set<string>([
      initialExpense.paid_by_member_id,
      ...initialExpense.splits.map((s) => s.member_id),
    ]);

    return members.filter(
      (m) => m.status === 'active' || involvedIds.has(m.id)
    );
  }, [members, initialExpense]);

  const [title, setTitle] = useState(initialExpense?.title ?? '');
  const [amountRaw, setAmountRaw] = useState(
    initialExpense ? centsToInputValue(initialExpense.amount_cents) : ''
  );
  const [expenseDate, setExpenseDate] = useState(
    initialExpense?.expense_date ?? getTodayLocalISO()
  );
  const [paidByMemberId, setPaidByMemberId] = useState(
    initialExpense?.paid_by_member_id ??
      mySeatId ??
      selectableMembers[0]?.id ??
      ''
  );
  const [splitType, setSplitType] = useState<SplitType>(
    initialExpense?.split_type ?? 'equal'
  );

  const [equalSelectedIds, setEqualSelectedIds] = useState<string[]>(() => {
    if (initialExpense) {
      return initialExpense.splits.map((s) => s.member_id);
    }
    return selectableMembers.map((m) => m.id);
  });

  const [exactDrafts, setExactDrafts] = useState<Record<string, string>>(() => {
    if (!initialExpense) return {};
    const initial: Record<string, string> = {};
    for (const split of initialExpense.splits) {
      initial[split.member_id] = centsToInputValue(split.owed_cents);
    }
    return initial;
  });

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const parsedTotalCents = useMemo(
    () => parseMoneyToCents(amountRaw),
    [amountRaw]
  );

  const orderedEqualIds = useMemo(() => {
    const selectedSet = new Set(equalSelectedIds);
    return selectableMembers
      .filter((m) => selectedSet.has(m.id))
      .map((m) => m.id);
  }, [selectableMembers, equalSelectedIds]);

  const equalPreviewMap = useMemo(() => {
    const map = new Map<string, number>();
    if (
      parsedTotalCents === null ||
      parsedTotalCents <= 0 ||
      orderedEqualIds.length === 0
    ) {
      return map;
    }
    for (const item of splitEqually(parsedTotalCents, orderedEqualIds)) {
      map.set(item.member_id, item.owed_cents);
    }
    return map;
  }, [parsedTotalCents, orderedEqualIds]);

  const exactSummary = useMemo(() => {
    let sumCents = 0;
    let hasInvalid = false;
    const splits: SplitInput[] = [];

    for (const member of selectableMembers) {
      const raw = (exactDrafts[member.id] ?? '').trim();
      if (!raw) continue;
      const cents = parseMoneyToCents(raw);
      if (cents === null) {
        hasInvalid = true;
        continue;
      }
      sumCents += cents;
      if (cents > 0) {
        splits.push({ member_id: member.id, owed_cents: cents });
      }
    }

    const diffCents =
      parsedTotalCents !== null ? parsedTotalCents - sumCents : null;

    return { sumCents, hasInvalid, splits, diffCents };
  }, [selectableMembers, exactDrafts, parsedTotalCents]);

  function toggleEqualMember(memberId: string) {
    setEqualSelectedIds((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId]
    );
  }

  function handleSelectAllEqual() {
    setEqualSelectedIds(selectableMembers.map((m) => m.id));
  }

  function handleSwitchSplitType(nextType: SplitType) {
    setFormError(null);
    if (nextType === 'exact' && splitType === 'equal') {
      const hasAnyDraft = Object.values(exactDrafts).some(
        (val) => val.trim() !== ''
      );
      if (
        !hasAnyDraft &&
        parsedTotalCents !== null &&
        parsedTotalCents > 0 &&
        orderedEqualIds.length > 0
      ) {
        const prefilled: Record<string, string> = {};
        for (const item of splitEqually(parsedTotalCents, orderedEqualIds)) {
          prefilled[item.member_id] = centsToInputValue(item.owed_cents);
        }
        setExactDrafts(prefilled);
      }
    }
    setSplitType(nextType);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Escribí un título para el gasto.');
      return;
    }

    if (parsedTotalCents === null || parsedTotalCents <= 0) {
      setFormError(
        'Ingresá un monto válido mayor a cero (ej. 15.000 o 15.000,50).'
      );
      return;
    }

    if (!paidByMemberId) {
      setFormError('Elegí quién pagó el gasto.');
      return;
    }

    let finalSplits: SplitInput[] = [];

    if (splitType === 'equal') {
      if (orderedEqualIds.length === 0) {
        setFormError('Elegí al menos un integrante para dividir el gasto.');
        return;
      }
      finalSplits = splitEqually(parsedTotalCents, orderedEqualIds);
    } else {
      if (exactSummary.hasInvalid) {
        setFormError('Revisá los montos exactos: hay uno con formato inválido.');
        return;
      }
      if (exactSummary.splits.length === 0) {
        setFormError('Cargá al menos un monto mayor a cero en la división.');
        return;
      }
      if (exactSummary.sumCents !== parsedTotalCents) {
        setFormError(
          `La suma de los montos (${formatMoney(exactSummary.sumCents, currency)}) tiene que coincidir con el total (${formatMoney(parsedTotalCents, currency)}).`
        );
        return;
      }
      finalSplits = exactSummary.splits;
    }

    try {
      setSubmitting(true);
      setFormError(null);

      await ensureAnonymousSession();

      if (initialExpense) {
        const { error: rpcError } = await supabase.rpc(
          'update_expense_with_splits',
          {
            p_expense_id: initialExpense.id,
            p_paid_by_member_id: paidByMemberId,
            p_title: trimmedTitle,
            p_amount_cents: parsedTotalCents,
            p_split_type: splitType,
            p_expense_date: expenseDate || getTodayLocalISO(),
            p_splits: finalSplits,
          }
        );
        if (rpcError) throw rpcError;
      } else {
        const { error: rpcError } = await supabase.rpc(
          'create_expense_with_splits',
          {
            p_group_id: groupId,
            p_paid_by_member_id: paidByMemberId,
            p_title: trimmedTitle,
            p_amount_cents: parsedTotalCents,
            p_split_type: splitType,
            p_expense_date: expenseDate || getTodayLocalISO(),
            p_splits: finalSplits,
          }
        );
        if (rpcError) throw rpcError;
      }

      await onSaved();
    } catch (err) {
      setFormError(
        getErrorMessage(
          err,
          isEditing
            ? 'No se pudo actualizar el gasto.'
            : 'No se pudo guardar el gasto.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-2xl border border-zinc-700 bg-zinc-900 p-4">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-zinc-100">
          {isEditing ? 'Editar gasto' : 'Nuevo gasto'}
        </h2>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs font-medium text-zinc-400 transition hover:text-zinc-100"
        >
          Cancelar
        </button>
      </div>

      {formError && (
        <div className="mb-4 rounded-xl border border-red-900/60 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
          {formError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label
            htmlFor="expense-title"
            className="mb-1 block text-xs text-zinc-400"
          >
            Descripción
          </label>
          <input
            id="expense-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="Ej. Asado y carbón"
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="expense-amount"
              className="mb-1 block text-xs text-zinc-400"
            >
              Monto ({currency})
            </label>
            <input
              id="expense-amount"
              type="text"
              inputMode="decimal"
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value)}
              placeholder="Ej. 15.000,50"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="expense-date"
              className="mb-1 block text-xs text-zinc-400"
            >
              Fecha
            </label>
            <input
              id="expense-date"
              type="date"
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="expense-payer"
            className="mb-1 block text-xs text-zinc-400"
          >
            Pagó
          </label>
          <select
            id="expense-payer"
            value={paidByMemberId}
            onChange={(e) => setPaidByMemberId(e.target.value)}
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
          >
            {selectableMembers.map((member) => (
              <option key={member.id} value={member.id}>
                {member.display_name}
                {member.id === mySeatId ? ' (Vos)' : ''}
                {member.status === 'archived' ? ' (archivado)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <span className="mb-1.5 block text-xs text-zinc-400">
            Cómo se divide
          </span>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 p-1">
            <button
              type="button"
              onClick={() => handleSwitchSplitType('equal')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                splitType === 'equal'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Partes iguales
            </button>
            <button
              type="button"
              onClick={() => handleSwitchSplitType('exact')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                splitType === 'exact'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Montos exactos
            </button>
          </div>
        </div>

        {splitType === 'equal' ? (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs text-zinc-400">
                Participantes ({orderedEqualIds.length}/{selectableMembers.length}
                )
              </span>
              {orderedEqualIds.length < selectableMembers.length && (
                <button
                  type="button"
                  onClick={handleSelectAllEqual}
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                >
                  Seleccionar todos
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              {selectableMembers.map((member) => {
                const checked = equalSelectedIds.includes(member.id);
                const shareCents = equalPreviewMap.get(member.id);

                return (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => toggleEqualMember(member.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm transition ${
                      checked
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-zinc-100'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-500 hover:border-zinc-700'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                          checked
                            ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                            : 'border-zinc-700 bg-zinc-900'
                        }`}
                      >
                        {checked ? '✓' : ''}
                      </span>
                      <span className="truncate">
                        {member.display_name}
                        {member.status === 'archived' ? ' (archivado)' : ''}
                      </span>
                    </span>

                    {checked && shareCents !== undefined && (
                      <span className="shrink-0 text-xs font-medium tabular-nums text-emerald-300">
                        {formatMoney(shareCents, currency)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div>
            <p className="mb-2 text-xs text-zinc-400">
              Cargá cuánto le corresponde a cada uno (dejá vacío a quien no
              participa).
            </p>

            <div className="space-y-2">
              {selectableMembers.map((member) => (
                <div
                  key={member.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2"
                >
                  <label
                    htmlFor={`exact-${member.id}`}
                    className="min-w-0 flex-1 truncate text-sm text-zinc-200"
                  >
                    {member.display_name}
                    {member.status === 'archived' ? ' (archivado)' : ''}
                  </label>
                  <input
                    id={`exact-${member.id}`}
                    type="text"
                    inputMode="decimal"
                    value={exactDrafts[member.id] ?? ''}
                    onChange={(e) =>
                      setExactDrafts((prev) => ({
                        ...prev,
                        [member.id]: e.target.value,
                      }))
                    }
                    placeholder="0"
                    className="w-28 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-right text-sm tabular-nums text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
                  />
                </div>
              ))}
            </div>

            <div className="mt-2.5 flex items-center justify-between rounded-xl bg-zinc-950/80 px-3 py-2 text-xs">
              <span className="text-zinc-400">
                Asignado:{' '}
                <strong className="tabular-nums text-zinc-200">
                  {formatMoney(exactSummary.sumCents, currency)}
                </strong>
              </span>

              {exactSummary.hasInvalid ? (
                <span className="font-medium text-amber-400">
                  Hay un monto inválido
                </span>
              ) : exactSummary.diffCents === null ? (
                <span className="text-zinc-500">Cargá el total arriba</span>
              ) : exactSummary.diffCents === 0 && parsedTotalCents! > 0 ? (
                <span className="font-medium text-emerald-400">
                  Cierra exacto ✓
                </span>
              ) : exactSummary.diffCents > 0 ? (
                <span className="font-medium tabular-nums text-amber-300">
                  Faltan {formatMoney(exactSummary.diffCents, currency)}
                </span>
              ) : (
                <span className="font-medium tabular-nums text-red-300">
                  Te pasaste por{' '}
                  {formatMoney(Math.abs(exactSummary.diffCents), currency)}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button
            type="submit"
            disabled={submitting}
            className="flex-1 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
          >
            {submitting
              ? 'Guardando...'
              : isEditing
                ? 'Guardar cambios'
                : 'Guardar gasto'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="rounded-xl border border-zinc-700 px-4 py-2.5 text-sm font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      </form>
    </section>
  );
}
