'use client';

import {
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type FormEvent,
} from 'react';
import {
  appendMultiplier,
  evaluateMathExpression,
  hasMathOperator,
  type MathEvalResult,
} from '../../lib/math-input';
import {
  centsToInputValue,
  formatMoney,
  getTodayLocalISO,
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
import { MathOperatorBar } from './MathOperatorBar';

type ExpenseFormProps = {
  groupId: string;
  currency: string;
  members: Member[];
  mySeatId: string | null;
  initialExpense?: ExpenseWithSplits | null;
  onSaved: () => Promise<void>;
  onCancel: () => void;
};

type FocusedField =
  | { kind: 'total' }
  | { kind: 'equal-lock'; memberId: string }
  | { kind: 'exact'; memberId: string }
  | null;

function sanitizeExpressionForSave(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !hasMathOperator(trimmed) || trimmed.length > 100) {
    return null;
  }
  return trimmed;
}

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

  // Estado de "Partes iguales" (+ Fijar y repartir resto)
  const [equalSelectedIds, setEqualSelectedIds] = useState<string[]>(() => {
    if (initialExpense) {
      return initialExpense.splits.map((s) => s.member_id);
    }
    return selectableMembers.map((m) => m.id);
  });
  const [lockedMemberIds, setLockedMemberIds] = useState<string[]>([]);
  const [lockedDrafts, setLockedDrafts] = useState<Record<string, string>>({});

  // Estado de "Montos exactos"
  const [exactSelectedIds, setExactSelectedIds] = useState<string[]>(() => {
    if (initialExpense && initialExpense.split_type === 'exact') {
      return initialExpense.splits.map((s) => s.member_id);
    }
    return selectableMembers.map((m) => m.id);
  });

  const [exactDrafts, setExactDrafts] = useState<Record<string, string>>(() => {
    if (!initialExpense) return {};
    const initial: Record<string, string> = {};
    for (const split of initialExpense.splits) {
      const expr = split.expression?.trim();
      initial[split.member_id] = expr
        ? expr
        : centsToInputValue(split.owed_cents);
    }
    return initial;
  });

  // Ajustes invisibles de redondeo (±1c o redondeo de propina) sin ensuciar expression
  const [roundingAdjustments, setRoundingAdjustments] = useState<
    Record<string, number>
  >(() => {
    if (!initialExpense || initialExpense.split_type !== 'exact') return {};
    const adjustments: Record<string, number> = {};
    for (const split of initialExpense.splits) {
      const expr = split.expression?.trim();
      if (!expr) continue;
      const evalRes = evaluateMathExpression(expr);
      if (evalRes.status === 'ok' && evalRes.cents !== split.owed_cents) {
        adjustments[split.member_id] = split.owed_cents - evalRes.cents;
      }
    }
    return adjustments;
  });

  const [assignPickerOpen, setAssignPickerOpen] = useState(false);
  const [focusedField, setFocusedField] = useState<FocusedField>(null);
  const activeInputRef = useRef<HTMLInputElement | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const totalEval = useMemo(
    () => evaluateMathExpression(amountRaw),
    [amountRaw]
  );
  const parsedTotalCents = totalEval.status === 'ok' ? totalEval.cents : null;

  // --- Cálculos de Partes iguales + Fijar resto ---
  const equalSummary = useMemo(() => {
    const selectedSet = new Set(equalSelectedIds);
    const lockedSet = new Set(lockedMemberIds);

    const orderedSelectedIds = selectableMembers
      .filter((m) => selectedSet.has(m.id))
      .map((m) => m.id);

    const lockedIds = orderedSelectedIds.filter((id) => lockedSet.has(id));
    const unlockedIds = orderedSelectedIds.filter((id) => !lockedSet.has(id));

    const lockedEvalById = new Map<string, MathEvalResult>();
    let lockedSumCents = 0;
    let hasInvalidLocked = false;
    let hasPendingLocked = false;
    let hasEmptyLocked = false;

    for (const id of lockedIds) {
      const res = evaluateMathExpression(lockedDrafts[id] ?? '');
      lockedEvalById.set(id, res);
      if (res.status === 'invalid') {
        hasInvalidLocked = true;
      } else if (res.status === 'pending') {
        hasPendingLocked = true;
      } else if (res.status === 'empty') {
        hasEmptyLocked = true;
      } else {
        lockedSumCents += res.cents;
      }
    }

    const previewMap = new Map<string, number>();
    let remainingCents: number | null = null;

    if (
      parsedTotalCents !== null &&
      parsedTotalCents > 0 &&
      !hasInvalidLocked &&
      !hasPendingLocked &&
      !hasEmptyLocked
    ) {
      remainingCents = parsedTotalCents - lockedSumCents;
      for (const id of lockedIds) {
        const res = lockedEvalById.get(id);
        if (res?.status === 'ok') {
          previewMap.set(id, res.cents);
        }
      }
      if (unlockedIds.length > 0 && remainingCents >= 0) {
        for (const item of splitEqually(remainingCents, unlockedIds)) {
          previewMap.set(item.member_id, item.owed_cents);
        }
      }
    }

    return {
      orderedSelectedIds,
      lockedIds,
      unlockedIds,
      lockedEvalById,
      lockedSumCents,
      remainingCents,
      hasInvalidLocked,
      hasPendingLocked,
      hasEmptyLocked,
      previewMap,
    };
  }, [
    selectableMembers,
    equalSelectedIds,
    lockedMemberIds,
    lockedDrafts,
    parsedTotalCents,
  ]);

  // --- Cálculos de Montos exactos ---
  const exactSummary = useMemo(() => {
    const selectedSet = new Set(exactSelectedIds);
    const evalById = new Map<string, MathEvalResult>();
    const effectiveCentsById = new Map<string, number>();
    const emptyCheckedMemberIds: string[] = [];
    const splits: SplitInput[] = [];

    let sumCents = 0;
    let hasInvalid = false;
    let hasPending = false;

    for (const member of selectableMembers) {
      const raw = (exactDrafts[member.id] ?? '').trim();
      const isChecked = selectedSet.has(member.id);

      if (!raw) {
        evalById.set(member.id, { status: 'empty', cents: null });
        if (isChecked) {
          emptyCheckedMemberIds.push(member.id);
        }
        continue;
      }

      const res = evaluateMathExpression(raw);
      evalById.set(member.id, res);

      if (res.status === 'invalid') {
        hasInvalid = true;
        continue;
      }
      if (res.status === 'pending') {
        hasPending = true;
        continue;
      }
      if (res.status === 'ok') {
        const adj = roundingAdjustments[member.id] ?? 0;
        const effective = Math.max(0, res.cents + adj);
        effectiveCentsById.set(member.id, effective);
        sumCents += effective;
        if (effective > 0) {
          splits.push({
            member_id: member.id,
            owed_cents: effective,
            expression: sanitizeExpressionForSave(raw),
          });
        }
      }
    }

    const diffCents =
      parsedTotalCents !== null ? parsedTotalCents - sumCents : null;

    return {
      evalById,
      effectiveCentsById,
      emptyCheckedMemberIds,
      splits,
      sumCents,
      diffCents,
      hasInvalid,
      hasPending,
    };
  }, [
    selectableMembers,
    exactSelectedIds,
    exactDrafts,
    roundingAdjustments,
    parsedTotalCents,
  ]);

  // --- Barra de operadores: foco, scroll visible e inserción en cursor ---
  function handleMathFocus(
    field: NonNullable<FocusedField>,
    e: FocusEvent<HTMLInputElement>
  ) {
    const target = e.currentTarget;
    activeInputRef.current = target;
    setFocusedField(field);

    // Esperar un instante a que abra el teclado virtual para centrar el campo activo
    setTimeout(() => {
      if (document.activeElement === target) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 150);
  }

  function handleMathBlur(e: FocusEvent<HTMLInputElement>) {
    const next = e.relatedTarget as HTMLElement | null;
    if (next?.dataset.mathInput === 'true') {
      return;
    }
    setFocusedField(null);
  }

  function handleInsertOperator(symbol: string) {
    const input = activeInputRef.current;
    if (!input || !focusedField) return;

    let currentValue = '';
    if (focusedField.kind === 'total') {
      currentValue = amountRaw;
    } else if (focusedField.kind === 'equal-lock') {
      currentValue = lockedDrafts[focusedField.memberId] ?? '';
    } else {
      currentValue = exactDrafts[focusedField.memberId] ?? '';
    }

    const start = input.selectionStart ?? currentValue.length;
    const end = input.selectionEnd ?? currentValue.length;
    const nextValue =
      currentValue.slice(0, start) + symbol + currentValue.slice(end);

    if (nextValue.length > 100) return;

    if (focusedField.kind === 'total') {
      setAmountRaw(nextValue);
    } else if (focusedField.kind === 'equal-lock') {
      const id = focusedField.memberId;
      setLockedDrafts((prev) => ({ ...prev, [id]: nextValue }));
    } else {
      const id = focusedField.memberId;
      setExactDrafts((prev) => ({ ...prev, [id]: nextValue }));
      setExactSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      setRoundingAdjustments((prev) => {
        if (!(id in prev)) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }

    const nextCaret = start + symbol.length;
    requestAnimationFrame(() => {
      input.focus();
      try {
        input.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // Algunos navegadores ignoran setSelectionRange en ciertos inputs
      }
    });
  }

  // --- Acciones de Partes iguales + Fijar ---
  function toggleEqualMember(memberId: string) {
    setEqualSelectedIds((prev) => {
      const removing = prev.includes(memberId);
      if (removing) {
        setLockedMemberIds((locked) => locked.filter((id) => id !== memberId));
        return prev.filter((id) => id !== memberId);
      }
      return [...prev, memberId];
    });
  }

  function toggleLockMember(memberId: string) {
    setFormError(null);
    setLockedMemberIds((prev) => {
      if (prev.includes(memberId)) {
        return prev.filter((id) => id !== memberId);
      }
      setEqualSelectedIds((selected) =>
        selected.includes(memberId) ? selected : [...selected, memberId]
      );
      return [...prev, memberId];
    });
  }

  function handleSelectAllEqual() {
    setEqualSelectedIds(selectableMembers.map((m) => m.id));
  }

  // --- Cambio de modo ---
  function handleSwitchSplitType(nextType: SplitType) {
    setFormError(null);
    setAssignPickerOpen(false);

    if (nextType === 'exact' && splitType === 'equal') {
      const hasAnyExactDraft = Object.values(exactDrafts).some(
        (val) => val.trim() !== ''
      );
      if (!hasAnyExactDraft) {
        if (equalSummary.lockedIds.length > 0) {
          // Trasladar fijados (con su fórmula) + reparto actual del resto
          const prefilled: Record<string, string> = {};
          for (const id of equalSummary.orderedSelectedIds) {
            if (equalSummary.lockedIds.includes(id)) {
              prefilled[id] = (lockedDrafts[id] ?? '').trim();
            } else {
              const share = equalSummary.previewMap.get(id);
              if (share !== undefined) {
                prefilled[id] = centsToInputValue(share);
              }
            }
          }
          setExactDrafts(prefilled);
          setExactSelectedIds(equalSummary.orderedSelectedIds);
        } else if (
          parsedTotalCents !== null &&
          parsedTotalCents > 0 &&
          equalSummary.orderedSelectedIds.length > 0
        ) {
          const prefilled: Record<string, string> = {};
          for (const item of splitEqually(
            parsedTotalCents,
            equalSummary.orderedSelectedIds
          )) {
            prefilled[item.member_id] = centsToInputValue(item.owed_cents);
          }
          setExactDrafts(prefilled);
          setExactSelectedIds(equalSummary.orderedSelectedIds);
        }
      }
    }

    setSplitType(nextType);
  }

  // --- Acción rápida: +10% propina ---
  function handleApplyTip10() {
    setFormError(null);
    if (parsedTotalCents === null || parsedTotalCents <= 0) return;

    const fallbackTotal = centsToInputValue(Math.round(parsedTotalCents * 1.1));
    const nextTotalRaw = appendMultiplier(amountRaw, '1,1', fallbackTotal);
    const nextTotalEval = evaluateMathExpression(nextTotalRaw);

    if (splitType === 'equal') {
      setAmountRaw(nextTotalRaw);

      // Si hay integrantes fijados, también aplicarles *1,1 para mantener proporción
      if (equalSummary.lockedIds.length > 0) {
        const nextLocked: Record<string, string> = { ...lockedDrafts };
        for (const id of equalSummary.lockedIds) {
          const raw = (lockedDrafts[id] ?? '').trim();
          const ev = evaluateMathExpression(raw);
          if (ev.status === 'ok' && ev.cents > 0) {
            nextLocked[id] = appendMultiplier(
              raw,
              '1,1',
              centsToInputValue(Math.round(ev.cents * 1.1))
            );
          }
        }
        setLockedDrafts(nextLocked);
      }
      return;
    }

    // Montos exactos: aplicar *1,1 al Total y a cada persona con monto cargado
    if (exactSummary.hasInvalid || exactSummary.hasPending) {
      setFormError(
        'Terminá o corregí las cuentas antes de aplicar +10% propina.'
      );
      return;
    }

    const wasBalanced = exactSummary.diffCents === 0;
    const nextDrafts: Record<string, string> = { ...exactDrafts };
    const evaluatedMembers: { id: string; cents: number }[] = [];

    for (const member of selectableMembers) {
      const raw = (exactDrafts[member.id] ?? '').trim();
      if (!raw) continue;
      const ev = evaluateMathExpression(raw);
      if (ev.status === 'ok' && ev.cents > 0) {
        const nextRaw = appendMultiplier(
          raw,
          '1,1',
          centsToInputValue(Math.round(ev.cents * 1.1))
        );
        nextDrafts[member.id] = nextRaw;
        const nextEv = evaluateMathExpression(nextRaw);
        if (nextEv.status === 'ok') {
          evaluatedMembers.push({ id: member.id, cents: nextEv.cents });
        }
      }
    }

    const nextAdjustments: Record<string, number> = {};
    if (
      wasBalanced &&
      nextTotalEval.status === 'ok' &&
      evaluatedMembers.length > 0
    ) {
      const sumMembers = evaluatedMembers.reduce((acc, m) => acc + m.cents, 0);
      const roundingDelta = nextTotalEval.cents - sumMembers;
      if (roundingDelta !== 0) {
        // Absorber cualquier centavo de redondeo en la cuota más grande sin tocar su expression
        let largest = evaluatedMembers[0];
        for (const item of evaluatedMembers) {
          if (item.cents > largest.cents) {
            largest = item;
          }
        }
        if (largest.cents + roundingDelta >= 0) {
          nextAdjustments[largest.id] = roundingDelta;
        }
      }
    }

    setAmountRaw(nextTotalRaw);
    setExactDrafts(nextDrafts);
    setRoundingAdjustments(nextAdjustments);
  }

  // --- Acciones sobre el cartel de diferencia en Montos exactos ---
  function handleUseSumAsTotal() {
    if (exactSummary.sumCents <= 0) return;
    setFormError(null);
    setAmountRaw(centsToInputValue(exactSummary.sumCents));
    setAssignPickerOpen(false);
  }

  function handleToggleExactMember(memberId: string) {
    setExactSelectedIds((prev) => {
      const removing = prev.includes(memberId);
      if (removing) {
        setExactDrafts((drafts) => {
          if (!(memberId in drafts)) return drafts;
          const copy = { ...drafts };
          delete copy[memberId];
          return copy;
        });
        setRoundingAdjustments((adj) => {
          if (!(memberId in adj)) return adj;
          const copy = { ...adj };
          delete copy[memberId];
          return copy;
        });
        return prev.filter((id) => id !== memberId);
      }
      return [...prev, memberId];
    });
  }

  function handleAssignDifference(targetMemberId: string) {
    if (exactSummary.diffCents === null || exactSummary.diffCents === 0) return;

    const diff = exactSummary.diffCents;
    const currentDraft = (exactDrafts[targetMemberId] ?? '').trim();
    const currentAdj = roundingAdjustments[targetMemberId] ?? 0;
    const currentEval = evaluateMathExpression(currentDraft);
    const currentEffective =
      currentEval.status === 'ok' ? Math.max(0, currentEval.cents + currentAdj) : 0;

    if (currentEffective + diff < 0) return;

    setFormError(null);
    setExactSelectedIds((prev) =>
      prev.includes(targetMemberId) ? prev : [...prev, targetMemberId]
    );

    // Regla 1: |X| <= 1 centavo -> ajustar owed_cents sin tocar ni ensuciar expression
    if (Math.abs(diff) <= 1 && currentDraft !== '') {
      setRoundingAdjustments((prev) => ({
        ...prev,
        [targetMemberId]: (prev[targetMemberId] ?? 0) + diff,
      }));
      setAssignPickerOpen(false);
      return;
    }

    // Regla 2: |X| > 1 centavo (o input vacío) -> actualizar texto con la plata real
    const totalDelta = diff + currentAdj;
    const targetNewCents = Math.max(0, currentEffective + diff);
    let nextDraft: string;

    if (!currentDraft) {
      nextDraft = centsToInputValue(targetNewCents);
    } else if (totalDelta > 0) {
      const candidate = `${currentDraft}+${centsToInputValue(totalDelta)}`;
      nextDraft =
        candidate.length <= 100
          ? candidate
          : centsToInputValue(targetNewCents);
    } else if (totalDelta < 0) {
      const absText = centsToInputValue(Math.abs(totalDelta));
      const candidate = hasMathOperator(currentDraft)
        ? `(${currentDraft})-${absText}`
        : `${currentDraft}-${absText}`;
      nextDraft =
        candidate.length <= 100
          ? candidate
          : centsToInputValue(targetNewCents);
    } else {
      nextDraft = currentDraft;
    }

    setExactDrafts((prev) => ({ ...prev, [targetMemberId]: nextDraft }));
    setRoundingAdjustments((prev) => {
      if (!(targetMemberId in prev)) return prev;
      const copy = { ...prev };
      delete copy[targetMemberId];
      return copy;
    });
    setAssignPickerOpen(false);
  }

  // --- Submit ---
  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Escribí un título para el gasto.');
      return;
    }

    if (totalEval.status === 'pending') {
      setFormError('Terminá de escribir la cuenta del monto total.');
      return;
    }

    if (parsedTotalCents === null || parsedTotalCents <= 0) {
      setFormError(
        'Ingresá un monto válido mayor a cero (ej. 15000 o 15000:2).'
      );
      return;
    }

    if (!paidByMemberId) {
      setFormError('Elegí quién pagó el gasto.');
      return;
    }

    let dbSplitType: SplitType = splitType;
    let finalSplits: SplitInput[] = [];

    if (splitType === 'equal') {
      if (equalSummary.orderedSelectedIds.length === 0) {
        setFormError('Elegí al menos un integrante para dividir el gasto.');
        return;
      }

      if (equalSummary.lockedIds.length === 0) {
        dbSplitType = 'equal';
        finalSplits = splitEqually(
          parsedTotalCents,
          equalSummary.orderedSelectedIds
        ).map((item) => ({
          ...item,
          expression: null,
        }));
      } else {
        // Fijar + resto: se guarda como split_type = 'exact' sin tocar el CHECK de DB
        if (equalSummary.hasInvalidLocked) {
          setFormError('Revisá los montos fijados: hay una cuenta inválida.');
          return;
        }
        if (equalSummary.hasPendingLocked || equalSummary.hasEmptyLocked) {
          setFormError(
            'Completá el monto de todos los integrantes fijados (o destrabá el candado).'
          );
          return;
        }

        const remaining = parsedTotalCents - equalSummary.lockedSumCents;
        if (remaining < 0) {
          setFormError(
            `Los montos fijados superan el total por ${formatMoney(Math.abs(remaining), currency)}.`
          );
          return;
        }

        if (equalSummary.unlockedIds.length === 0 && remaining !== 0) {
          setFormError(
            `Todos los participantes están fijados y faltan ${formatMoney(remaining, currency)} para llegar al total.`
          );
          return;
        }

        const autoRemainderMap = new Map<string, number>();
        if (equalSummary.unlockedIds.length > 0) {
          for (const item of splitEqually(
            remaining,
            equalSummary.unlockedIds
          )) {
            autoRemainderMap.set(item.member_id, item.owed_cents);
          }
        }

        dbSplitType = 'exact';
        finalSplits = equalSummary.orderedSelectedIds.map((id) => {
          if (equalSummary.lockedIds.includes(id)) {
            const raw = lockedDrafts[id] ?? '';
            const ev = equalSummary.lockedEvalById.get(id);
            return {
              member_id: id,
              owed_cents: ev?.status === 'ok' ? ev.cents : 0,
              expression: sanitizeExpressionForSave(raw),
            };
          }
          return {
            member_id: id,
            owed_cents: autoRemainderMap.get(id) ?? 0,
            expression: null,
          };
        });
      }
    } else {
      if (exactSummary.hasInvalid) {
        setFormError('Revisá los montos exactos: hay una cuenta inválida.');
        return;
      }
      if (exactSummary.hasPending) {
        setFormError('Terminá de escribir las cuentas pendientes antes de guardar.');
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
      dbSplitType = 'exact';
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
            p_split_type: dbSplitType,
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
            p_split_type: dbSplitType,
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

  // Integrantes elegibles para "Asignar diferencia" en Montos exactos
  const singleEmptyCheckedMember = useMemo(() => {
    if (
      exactSummary.diffCents === null ||
      exactSummary.diffCents <= 0 ||
      exactSummary.emptyCheckedMemberIds.length !== 1
    ) {
      return null;
    }
    const id = exactSummary.emptyCheckedMemberIds[0];
    return selectableMembers.find((m) => m.id === id) ?? null;
  }, [exactSummary, selectableMembers]);

  const eligibleAssignMembers = useMemo(() => {
    if (exactSummary.diffCents === null || exactSummary.diffCents === 0) {
      return [];
    }
    const diff = exactSummary.diffCents;
    if (diff > 0) {
      return selectableMembers;
    }
    const needed = Math.abs(diff);
    return selectableMembers.filter(
      (m) => (exactSummary.effectiveCentsById.get(m.id) ?? 0) >= needed
    );
  }, [exactSummary, selectableMembers]);

  const activeBarPreview = useMemo(() => {
    if (!focusedField) {
      return {
        label: undefined,
        previewText: null as string | null,
        status: 'empty' as MathEvalResult['status'],
        hasOperator: false,
      };
    }

    if (focusedField.kind === 'total') {
      return {
        label: 'Total',
        previewText:
          totalEval.status === 'ok'
            ? formatMoney(totalEval.cents, currency)
            : null,
        status: totalEval.status,
        hasOperator: hasMathOperator(amountRaw),
      };
    }

    const member = selectableMembers.find(
      (m) => m.id === focusedField.memberId
    );
    const label = member?.display_name ?? 'Integrante';

    if (focusedField.kind === 'equal-lock') {
      const raw = lockedDrafts[focusedField.memberId] ?? '';
      const ev =
        equalSummary.lockedEvalById.get(focusedField.memberId) ??
        evaluateMathExpression(raw);
      return {
        label,
        previewText:
          ev.status === 'ok' ? formatMoney(ev.cents, currency) : null,
        status: ev.status,
        hasOperator: hasMathOperator(raw),
      };
    }

    const raw = exactDrafts[focusedField.memberId] ?? '';
    const ev =
      exactSummary.evalById.get(focusedField.memberId) ??
      evaluateMathExpression(raw);
    const effective = exactSummary.effectiveCentsById.get(
      focusedField.memberId
    );

    return {
      label,
      previewText:
        ev.status === 'ok'
          ? formatMoney(effective ?? ev.cents, currency)
          : null,
      status: ev.status,
      hasOperator: hasMathOperator(raw),
    };
  }, [
    focusedField,
    totalEval,
    amountRaw,
    currency,
    selectableMembers,
    lockedDrafts,
    equalSummary,
    exactDrafts,
    exactSummary,
  ]);

  return (
    <section
      className={`rounded-2xl border border-zinc-700 bg-zinc-900 p-4 transition-[padding] ${
        focusedField !== null ? 'pb-32' : ''
      }`}
    >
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
            <div className="mb-1 flex items-center justify-between gap-1">
              <label
                htmlFor="expense-amount"
                className="block text-xs text-zinc-400"
              >
                Total ({currency})
              </label>
              {totalEval.status === 'ok' && hasMathOperator(amountRaw) && (
                <span className="truncate text-[11px] font-semibold tabular-nums text-emerald-400">
                  = {formatMoney(totalEval.cents, currency)}
                </span>
              )}
              {totalEval.status === 'invalid' && (
                <span className="text-[11px] font-medium text-red-400">
                  Inválido
                </span>
              )}
            </div>
            <input
              id="expense-amount"
              type="text"
              inputMode="decimal"
              data-math-input="true"
              maxLength={100}
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value)}
              onFocus={(e) => handleMathFocus({ kind: 'total' }, e)}
              onBlur={handleMathBlur}
              placeholder="Ej. 15000 o 12000+3000"
              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none ${
                totalEval.status === 'invalid'
                  ? 'border-red-500/70 focus:border-red-400'
                  : 'border-zinc-800 focus:border-zinc-500'
              }`}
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
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-zinc-500">
            Podés escribir cuentas directo (ej. 15000:2 o 300×1,1)
          </p>
          <button
            type="button"
            disabled={parsedTotalCents === null || parsedTotalCents <= 0}
            onClick={handleApplyTip10}
            className="shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            +10% propina
          </button>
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
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs text-zinc-400">
                Participantes ({equalSummary.orderedSelectedIds.length}/
                {selectableMembers.length})
              </span>
              {equalSummary.orderedSelectedIds.length <
                selectableMembers.length && (
                <button
                  type="button"
                  onClick={handleSelectAllEqual}
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                >
                  Seleccionar todos
                </button>
              )}
            </div>

            <p className="mb-2 text-[11px] text-zinc-500">
              Tocá <strong className="text-zinc-300">Fijar</strong> en alguien
              para asignarle un monto o cuenta fija y repartir el resto igual.
            </p>

            <div className="space-y-1.5">
              {selectableMembers.map((member) => {
                const checked = equalSelectedIds.includes(member.id);
                const isLocked = checked && lockedMemberIds.includes(member.id);
                const shareCents = equalSummary.previewMap.get(member.id);
                const lockedRaw = lockedDrafts[member.id] ?? '';
                const lockedEval = equalSummary.lockedEvalById.get(member.id);

                return (
                  <div
                    key={member.id}
                    className={`rounded-xl border px-3 py-2 transition ${
                      checked
                        ? isLocked
                          ? 'border-amber-500/40 bg-amber-500/5'
                          : 'border-emerald-500/40 bg-emerald-500/10'
                        : 'border-zinc-800 bg-zinc-950'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleEqualMember(member.id)}
                        className={`flex min-w-0 flex-1 items-center gap-2 text-left text-sm ${
                          checked ? 'text-zinc-100' : 'text-zinc-500'
                        }`}
                      >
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
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        {checked && !isLocked && shareCents !== undefined && (
                          <span className="text-xs font-medium tabular-nums text-emerald-300">
                            {formatMoney(shareCents, currency)}
                          </span>
                        )}

                        {checked && (
                          <button
                            type="button"
                            onClick={() => toggleLockMember(member.id)}
                            className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                              isLocked
                                ? 'border-amber-500/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                                : 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
                            }`}
                          >
                            {isLocked ? 'Fijado' : 'Fijar'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isLocked && (
                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-2">
                        <div className="min-w-0 flex-1">
                          {lockedEval?.status === 'ok' &&
                            hasMathOperator(lockedRaw) && (
                              <span className="text-[11px] font-semibold tabular-nums text-emerald-400">
                                = {formatMoney(lockedEval.cents, currency)}
                              </span>
                            )}
                          {lockedEval?.status === 'invalid' && (
                            <span className="text-[11px] text-red-400">
                              Cuenta inválida
                            </span>
                          )}
                          {(!lockedEval ||
                            lockedEval.status === 'empty' ||
                            lockedEval.status === 'pending' ||
                            (lockedEval.status === 'ok' &&
                              !hasMathOperator(lockedRaw))) && (
                            <span className="text-[11px] text-zinc-500">
                              Monto o fórmula fija
                            </span>
                          )}
                        </div>

                        <input
                          type="text"
                          inputMode="decimal"
                          data-math-input="true"
                          maxLength={100}
                          aria-label={`Monto fijo de ${member.display_name}`}
                          value={lockedRaw}
                          onChange={(e) =>
                            setLockedDrafts((prev) => ({
                              ...prev,
                              [member.id]: e.target.value,
                            }))
                          }
                          onFocus={(e) =>
                            handleMathFocus(
                              { kind: 'equal-lock', memberId: member.id },
                              e
                            )
                          }
                          onBlur={handleMathBlur}
                          placeholder="Ej. 3000 o 2000+1000"
                          className={`w-36 rounded-lg border bg-zinc-950 px-2.5 py-1.5 text-right text-sm tabular-nums text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
                            lockedEval?.status === 'invalid'
                              ? 'border-red-500/70 focus:border-red-400'
                              : 'border-zinc-700 focus:border-zinc-500'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {equalSummary.lockedIds.length > 0 && (
              <div className="mt-2.5 rounded-xl bg-zinc-950/80 px-3 py-2 text-xs">
                {equalSummary.hasInvalidLocked ? (
                  <p className="font-medium text-red-300">
                    Hay un monto fijado con formato inválido.
                  </p>
                ) : equalSummary.hasPendingLocked ||
                  equalSummary.hasEmptyLocked ? (
                  <p className="text-zinc-400">
                    Completá los montos fijados para calcular el resto.
                  </p>
                ) : equalSummary.remainingCents === null ? (
                  <p className="text-zinc-500">
                    Cargá el total arriba para repartir el resto.
                  </p>
                ) : equalSummary.remainingCents < 0 ? (
                  <p className="font-medium tabular-nums text-red-300">
                    Los montos fijados superan el total por{' '}
                    {formatMoney(
                      Math.abs(equalSummary.remainingCents),
                      currency
                    )}
                    .
                  </p>
                ) : equalSummary.unlockedIds.length === 0 ? (
                  equalSummary.remainingCents === 0 ? (
                    <p className="font-medium text-emerald-400">
                      Cierra exacto ✓
                    </p>
                  ) : (
                    <p className="font-medium tabular-nums text-amber-300">
                      Todos están fijados y faltan{' '}
                      {formatMoney(equalSummary.remainingCents, currency)}.
                    </p>
                  )
                ) : (
                  <p className="tabular-nums text-zinc-300">
                    Resto a repartir entre {equalSummary.unlockedIds.length}:{' '}
                    <strong className="text-emerald-300">
                      {formatMoney(equalSummary.remainingCents, currency)}
                    </strong>
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div>
            <p className="mb-2 text-xs text-zinc-400">
              Cargá el monto o cuenta de cada participante (dejá vacío o destildá
              a quien no participa).
            </p>

            <div className="space-y-2">
              {selectableMembers.map((member) => {
                const isChecked = exactSelectedIds.includes(member.id);
                const draft = exactDrafts[member.id] ?? '';
                const ev = exactSummary.evalById.get(member.id);
                const effectiveCents = exactSummary.effectiveCentsById.get(
                  member.id
                );
                const showPreview =
                  ev?.status === 'ok' &&
                  hasMathOperator(draft) &&
                  effectiveCents !== undefined;

                return (
                  <div
                    key={member.id}
                    className={`rounded-xl border px-3 py-2 transition ${
                      isChecked
                        ? 'border-zinc-800 bg-zinc-950'
                        : 'border-zinc-900 bg-zinc-950/50 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                          type="button"
                          aria-label={
                            isChecked
                              ? `Quitar a ${member.display_name}`
                              : `Incluir a ${member.display_name}`
                          }
                          onClick={() => handleToggleExactMember(member.id)}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                            isChecked
                              ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                              : 'border-zinc-700 bg-zinc-900'
                          }`}
                        >
                          {isChecked ? '✓' : ''}
                        </button>

                        <div className="min-w-0">
                          <label
                            htmlFor={`exact-${member.id}`}
                            className="block truncate text-sm text-zinc-200"
                          >
                            {member.display_name}
                            {member.status === 'archived' ? ' (archivado)' : ''}
                          </label>
                          {showPreview && (
                            <p className="text-[11px] font-semibold tabular-nums text-emerald-400">
                              = {formatMoney(effectiveCents, currency)}
                            </p>
                          )}
                          {ev?.status === 'invalid' && (
                            <p className="text-[11px] text-red-400">
                              Cuenta inválida
                            </p>
                          )}
                        </div>
                      </div>

                      <input
                        id={`exact-${member.id}`}
                        type="text"
                        inputMode="decimal"
                        data-math-input="true"
                        maxLength={100}
                        value={draft}
                        onChange={(e) => {
                          const value = e.target.value;
                          setExactDrafts((prev) => ({
                            ...prev,
                            [member.id]: value,
                          }));
                          if (value.trim() !== '') {
                            setExactSelectedIds((prev) =>
                              prev.includes(member.id)
                                ? prev
                                : [...prev, member.id]
                            );
                          }
                          setRoundingAdjustments((prev) => {
                            if (!(member.id in prev)) return prev;
                            const copy = { ...prev };
                            delete copy[member.id];
                            return copy;
                          });
                        }}
                        onFocus={(e) =>
                          handleMathFocus(
                            { kind: 'exact', memberId: member.id },
                            e
                          )
                        }
                        onBlur={handleMathBlur}
                        placeholder="0"
                        className={`w-32 rounded-lg border bg-zinc-900 px-2.5 py-1.5 text-right text-sm tabular-nums text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
                          ev?.status === 'invalid'
                            ? 'border-red-500/70 focus:border-red-400'
                            : 'border-zinc-800 focus:border-zinc-500'
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-2.5 space-y-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/80 px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">
                  Asignado:{' '}
                  <strong className="tabular-nums text-zinc-200">
                    {formatMoney(exactSummary.sumCents, currency)}
                  </strong>
                </span>

                {exactSummary.hasInvalid ? (
                  <span className="font-medium text-red-400">
                    Hay una cuenta inválida
                  </span>
                ) : exactSummary.hasPending ? (
                  <span className="text-zinc-400">Escribiendo cuenta...</span>
                ) : exactSummary.diffCents === null ? (
                  <span className="text-zinc-500">Cargá el total arriba</span>
                ) : exactSummary.diffCents === 0 &&
                  parsedTotalCents !== null &&
                  parsedTotalCents > 0 ? (
                  <span className="font-medium text-emerald-400">
                    Cierra exacto ✓
                  </span>
                ) : exactSummary.diffCents > 0 ? (
                  <span className="font-medium tabular-nums text-amber-300">
                    Faltan {formatMoney(exactSummary.diffCents, currency)}
                  </span>
                ) : (
                  <span className="font-medium tabular-nums text-rose-300">
                    Te pasaste por{' '}
                    {formatMoney(Math.abs(exactSummary.diffCents), currency)}
                  </span>
                )}
              </div>

              {!exactSummary.hasInvalid &&
                !exactSummary.hasPending &&
                (exactSummary.sumCents > 0 ||
                  (parsedTotalCents !== null && parsedTotalCents > 0)) &&
                (exactSummary.diffCents === null ||
                  exactSummary.diffCents !== 0) && (
                  <div className="space-y-2 border-t border-zinc-800/80 pt-2">
                    <div className="flex flex-wrap gap-1.5">
                      {exactSummary.sumCents > 0 && (
                        <button
                          type="button"
                          onClick={handleUseSumAsTotal}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-800"
                        >
                          Usar suma (
                          {formatMoney(exactSummary.sumCents, currency)}) como
                          total
                        </button>
                      )}

                      {singleEmptyCheckedMember &&
                        exactSummary.diffCents !== null &&
                        exactSummary.diffCents > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleAssignDifference(
                                singleEmptyCheckedMember.id
                              )
                            }
                            className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                          >
                            Asignar{' '}
                            {formatMoney(exactSummary.diffCents, currency)} a{' '}
                            {singleEmptyCheckedMember.display_name}
                          </button>
                        )}

                      {parsedTotalCents !== null &&
                        parsedTotalCents > 0 &&
                        exactSummary.diffCents !== null &&
                        exactSummary.diffCents !== 0 &&
                        eligibleAssignMembers.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setAssignPickerOpen((prev) => !prev)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800"
                          >
                            {singleEmptyCheckedMember
                              ? 'Asignar a otro...'
                              : exactSummary.diffCents > 0
                                ? `Asignar ${formatMoney(exactSummary.diffCents, currency)} a...`
                                : `Descontar ${formatMoney(Math.abs(exactSummary.diffCents), currency)} a...`}
                          </button>
                        )}
                    </div>

                    {assignPickerOpen && eligibleAssignMembers.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {eligibleAssignMembers.map((member) => (
                          <button
                            key={member.id}
                            type="button"
                            onClick={() => handleAssignDifference(member.id)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-200"
                          >
                            {member.display_name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
            </div>
          </div>
        )}

        {focusedField !== null && (
          <MathOperatorBar
            onInsert={handleInsertOperator}
            activeLabel={activeBarPreview.label}
            previewText={activeBarPreview.previewText}
            previewStatus={activeBarPreview.status}
            hasOperator={activeBarPreview.hasOperator}
          />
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
