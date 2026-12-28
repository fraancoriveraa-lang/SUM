'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  appendMultiplier,
  evaluateMathExpression,
  hasMathOperator,
  type MathEvalResult,
} from '../../lib/math-input';
import {
  centsToInputValue,
  formatEventDateRange,
  formatMoney,
  getTodayLocalISO,
  sortEventsByPriority,
  splitEqually,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  ExpenseWithSplits,
  GroupEvent,
  Member,
  SplitInput,
  SplitType,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';
import { MathOperatorBar } from './MathOperatorBar';

type ExpenseFormProps = {
  groupId: string;
  currency: string;
  members: Member[];
  events?: GroupEvent[];
  eventsUnavailable?: boolean;
  defaultEventId?: string | null;
  mySeatId: string | null;
  initialExpense?: ExpenseWithSplits | null;
  onEventCreated?: (event: GroupEvent) => void;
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

function resolveDefaultMemberIdsForEvent(
  targetEventId: string,
  eventsList: GroupEvent[],
  allActiveIds: string[]
): string[] {
  if (!targetEventId) return allActiveIds;
  const ev = eventsList.find((item) => item.id === targetEventId);
  const participantIds = ev?.participant_member_ids ?? null;
  if (!participantIds || participantIds.length === 0) return allActiveIds;
  const allowedSet = new Set(participantIds);
  const activeAttendees = allActiveIds.filter((id) => allowedSet.has(id));
  return activeAttendees.length > 0 ? activeAttendees : allActiveIds;
}

export function ExpenseForm({
  groupId,
  currency,
  members,
  events = [],
  eventsUnavailable = false,
  defaultEventId = null,
  mySeatId,
  initialExpense = null,
  onEventCreated,
  onSaved,
  onCancel,
}: ExpenseFormProps) {
  const isEditing = Boolean(initialExpense);
  const [mounted, setMounted] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const inlineEventTitleRef = useRef<HTMLInputElement | null>(null);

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
  const [eventId, setEventId] = useState<string>(
    initialExpense?.event_id ?? defaultEventId ?? ''
  );
  const [localCreatedEvents, setLocalCreatedEvents] = useState<GroupEvent[]>(
    []
  );
  const [showInlineEventCreator, setShowInlineEventCreator] = useState(false);
  const [inlineEventTitle, setInlineEventTitle] = useState('');
  const [inlineEventDate, setInlineEventDate] = useState('');
  const [inlineEventEndDate, setInlineEventEndDate] = useState('');
  const [creatingInlineEvent, setCreatingInlineEvent] = useState(false);
  const [inlineEventError, setInlineEventError] = useState<string | null>(null);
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
    return resolveDefaultMemberIdsForEvent(
      defaultEventId ?? '',
      events,
      selectableMembers.map((m) => m.id)
    );
  });
  const [lockedMemberIds, setLockedMemberIds] = useState<string[]>([]);
  const [lockedDrafts, setLockedDrafts] = useState<Record<string, string>>({});

  const [exactSelectedIds, setExactSelectedIds] = useState<string[]>(() => {
    if (initialExpense && initialExpense.split_type === 'exact') {
      return initialExpense.splits.map((s) => s.member_id);
    }
    return resolveDefaultMemberIdsForEvent(
      defaultEventId ?? '',
      events,
      selectableMembers.map((m) => m.id)
    );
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

  const availableEvents = useMemo(() => {
    const byId = new Map<string, GroupEvent>();
    for (const ev of events) {
      byId.set(ev.id, ev);
    }
    for (const ev of localCreatedEvents) {
      byId.set(ev.id, ev);
    }
    return sortEventsByPriority(Array.from(byId.values()));
  }, [events, localCreatedEvents]);

  const selectedEventAttendeeIds = useMemo(() => {
    if (!eventId) return null;
    const ev = availableEvents.find((item) => item.id === eventId);
    const participantIds = ev?.participant_member_ids ?? null;
    if (!participantIds || participantIds.length === 0) return null;
    const allowedSet = new Set(participantIds);
    const matched = selectableMembers
      .filter((m) => allowedSet.has(m.id))
      .map((m) => m.id);
    return matched.length > 0 ? matched : null;
  }, [eventId, availableEvents, selectableMembers]);

  function handleEventChange(nextEventId: string) {
    setEventId(nextEventId);
    // Solo preseleccionar asistentes al crear (NUNCA pisar splits al editar)
    if (isEditing) return;
    const allIds = selectableMembers.map((m) => m.id);
    const nextIds = resolveDefaultMemberIdsForEvent(
      nextEventId,
      availableEvents,
      allIds
    );
    const nextSet = new Set(nextIds);
    setEqualSelectedIds(nextIds);
    setLockedMemberIds((prev) => prev.filter((id) => nextSet.has(id)));
    setExactSelectedIds(nextIds);
  }

  useEffect(() => {
    setMounted(true);
    const raf = requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (!showInlineEventCreator) return;
    const raf = requestAnimationFrame(() => {
      inlineEventTitleRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [showInlineEventCreator]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (showInlineEventCreator && !creatingInlineEvent) {
        setShowInlineEventCreator(false);
        setInlineEventError(null);
        return;
      }
      if (!submitting && !creatingInlineEvent) {
        onCancel();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showInlineEventCreator, creatingInlineEvent, submitting, onCancel]);

  function handleInlineStartDateChange(nextStart: string) {
    setInlineEventDate(nextStart);
    if (!nextStart) {
      setInlineEventEndDate('');
      return;
    }
    if (inlineEventEndDate && nextStart > inlineEventEndDate) {
      setInlineEventEndDate('');
    }
  }

  async function handleCreateInlineEvent() {
    if (!supabase || creatingInlineEvent) return;

    const trimmedTitle = inlineEventTitle.trim();
    if (!trimmedTitle) {
      setInlineEventError('Escribe un título para el evento.');
      return;
    }

    const startVal = inlineEventDate.trim() || null;
    const endVal = inlineEventEndDate.trim() || null;

    if (endVal && !startVal) {
      setInlineEventError(
        'Indica la fecha de inicio antes de elegir la fecha de fin.'
      );
      return;
    }
    if (endVal && startVal && endVal < startVal) {
      setInlineEventError('La fecha de fin no puede ser anterior al inicio.');
      return;
    }

    try {
      setCreatingInlineEvent(true);
      setInlineEventError(null);

      await ensureAnonymousSession();

      const payload: Record<string, unknown> = {
        p_group_id: groupId,
        p_title: trimmedTitle,
        p_event_date: startVal,
      };
      if (endVal !== null) {
        payload.p_end_date = endVal;
      }

      const { data, error: rpcError } = await supabase.rpc(
        'create_group_event',
        payload
      );

      if (rpcError) throw rpcError;

      const rawCreated = data as GroupEvent;
      const created: GroupEvent = {
        ...rawCreated,
        end_date: rawCreated.end_date ?? null,
        participant_member_ids: Array.isArray(rawCreated.participant_member_ids)
          ? rawCreated.participant_member_ids
          : null,
      };
      setLocalCreatedEvents((prev) => [
        created,
        ...prev.filter((ev) => ev.id !== created.id),
      ]);
      onEventCreated?.(created);
      setEventId(created.id);
      if (!isEditing) {
        const allIds = selectableMembers.map((m) => m.id);
        setEqualSelectedIds(allIds);
        setExactSelectedIds(allIds);
      }
      setInlineEventTitle('');
      setInlineEventDate('');
      setInlineEventEndDate('');
      setInlineEventError(null);
      setShowInlineEventCreator(false);
    } catch (err) {
      setInlineEventError(
        getErrorMessage(err, 'No se pudo crear el evento.')
      );
    } finally {
      setCreatingInlineEvent(false);
    }
  }

  const totalEval = useMemo(
    () => evaluateMathExpression(amountRaw),
    [amountRaw]
  );
  const parsedTotalCents = totalEval.status === 'ok' ? totalEval.cents : null;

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

  function handleMathFocus(
    field: NonNullable<FocusedField>,
    e: FocusEvent<HTMLInputElement>
  ) {
    const target = e.currentTarget;
    activeInputRef.current = target;
    setFocusedField(field);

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
        // Ignorado en navegadores sin soporte
      }
    });
  }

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

  function handleSelectEventAttendeesEqual() {
    if (!selectedEventAttendeeIds) return;
    const nextSet = new Set(selectedEventAttendeeIds);
    setEqualSelectedIds(selectedEventAttendeeIds);
    setLockedMemberIds((prev) => prev.filter((id) => nextSet.has(id)));
  }

  function handleSelectAllExact() {
    setExactSelectedIds(selectableMembers.map((m) => m.id));
  }

  function handleSelectEventAttendeesExact() {
    if (!selectedEventAttendeeIds) return;
    setExactSelectedIds(selectedEventAttendeeIds);
  }

  function handleSwitchSplitType(nextType: SplitType) {
    setFormError(null);
    setAssignPickerOpen(false);

    if (nextType === 'exact' && splitType === 'equal') {
      const hasAnyExactDraft = Object.values(exactDrafts).some(
        (val) => val.trim() !== ''
      );
      if (!hasAnyExactDraft) {
        if (equalSummary.lockedIds.length > 0) {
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

  function handleApplyTip10() {
    setFormError(null);
    if (parsedTotalCents === null || parsedTotalCents <= 0) return;

    const fallbackTotal = centsToInputValue(Math.round(parsedTotalCents * 1.1));
    const nextTotalRaw = appendMultiplier(amountRaw, '1,1', fallbackTotal);
    const nextTotalEval = evaluateMathExpression(nextTotalRaw);

    if (splitType === 'equal') {
      setAmountRaw(nextTotalRaw);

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

    if (exactSummary.hasInvalid || exactSummary.hasPending) {
      setFormError('Completa o corrige las cuentas antes de sumar propina.');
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
      currentEval.status === 'ok'
        ? Math.max(0, currentEval.cents + currentAdj)
        : 0;

    if (currentEffective + diff < 0) return;

    setFormError(null);
    setExactSelectedIds((prev) =>
      prev.includes(targetMemberId) ? prev : [...prev, targetMemberId]
    );

    if (Math.abs(diff) <= 1 && currentDraft !== '') {
      setRoundingAdjustments((prev) => ({
        ...prev,
        [targetMemberId]: (prev[targetMemberId] ?? 0) + diff,
      }));
      setAssignPickerOpen(false);
      return;
    }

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

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Escribe una descripción.');
      return;
    }

    if (totalEval.status === 'pending') {
      setFormError('Termina la cuenta del total.');
      return;
    }

    if (parsedTotalCents === null || parsedTotalCents <= 0) {
      setFormError('Ingresa un monto mayor a cero (ej. 15000 o 15000:2).');
      return;
    }

    if (!paidByMemberId) {
      setFormError('Selecciona quién pagó.');
      return;
    }

    let dbSplitType: SplitType = splitType;
    let finalSplits: SplitInput[] = [];

    if (splitType === 'equal') {
      if (equalSummary.orderedSelectedIds.length === 0) {
        setFormError('Selecciona al menos un participante.');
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
        if (equalSummary.hasInvalidLocked) {
          setFormError('Hay un monto fijado inválido.');
          return;
        }
        if (equalSummary.hasPendingLocked || equalSummary.hasEmptyLocked) {
          setFormError('Completa los montos fijados o destraba el candado.');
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
            `Faltan ${formatMoney(remaining, currency)} para completar el total.`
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
        setFormError('Hay una cuenta inválida en la división.');
        return;
      }
      if (exactSummary.hasPending) {
        setFormError('Termina las cuentas pendientes.');
        return;
      }
      if (exactSummary.splits.length === 0) {
        setFormError('Ingresa al menos un monto mayor a cero.');
        return;
      }
      if (exactSummary.sumCents !== parsedTotalCents) {
        setFormError(
          `La suma (${formatMoney(exactSummary.sumCents, currency)}) debe igualar al total (${formatMoney(parsedTotalCents, currency)}).`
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

      const eventParam =
        !eventsUnavailable || eventId ? { p_event_id: eventId || null } : {};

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
            ...eventParam,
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
            ...eventParam,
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

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="expense-form-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !submitting &&
          !creatingInlineEvent
        ) {
          onCancel();
        }
      }}
    >
      <section
        className={`max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-4 shadow-2xl transition-[padding] sm:rounded-2xl sm:p-5 ${
          focusedField !== null ? 'pb-36' : 'pb-6'
        }`}
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2
            id="expense-form-modal-title"
            className="font-display text-base font-bold text-text"
          >
            {isEditing ? 'Editar gasto' : 'Nuevo gasto'}
          </h2>
          <button
            type="button"
            disabled={submitting || creatingInlineEvent}
            onClick={onCancel}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

      {formError && (
        <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
          {formError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label
            htmlFor="expense-title"
            className="mb-1 block text-xs text-text-muted"
          >
            Descripción
          </label>
          <input
            ref={titleInputRef}
            id="expense-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="Ej. Cena"
            className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <div className="mb-1 flex items-center justify-between gap-1">
              <label
                htmlFor="expense-amount"
                className="block text-xs text-text-muted"
              >
                Total ({currency})
              </label>
              {totalEval.status === 'ok' && hasMathOperator(amountRaw) && (
                <span className="truncate text-[11px] font-semibold tabular-nums text-accent-bright">
                  = {formatMoney(totalEval.cents, currency)}
                </span>
              )}
              {totalEval.status === 'invalid' && (
                <span className="text-[11px] font-medium text-danger">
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
              className={`w-full rounded-xl border bg-surface-elevated px-3.5 py-2.5 text-sm tabular-nums text-text placeholder:text-text-muted/60 focus:outline-none ${
                totalEval.status === 'invalid'
                  ? 'border-danger focus:border-danger'
                  : 'border-border focus:border-accent-bright'
              }`}
            />
          </div>

          <div>
            <label
              htmlFor="expense-date"
              className="mb-1 block text-xs text-text-muted"
            >
              Fecha
            </label>
            <input
              id="expense-date"
              type="date"
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-text-muted">
            Admite fórmulas (ej. 15000:2)
          </span>
          <button
            type="button"
            disabled={parsedTotalCents === null || parsedTotalCents <= 0}
            onClick={handleApplyTip10}
            className="shrink-0 rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent-bright transition hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            +10% propina
          </button>
        </div>

        {!eventsUnavailable && (
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="expense-event"
                className="block text-xs text-text-muted"
              >
                Evento
              </label>
              {!showInlineEventCreator && (
                <button
                  type="button"
                  onClick={() => {
                    setInlineEventError(null);
                    setShowInlineEventCreator(true);
                  }}
                  className="text-[11px] font-medium text-accent-bright transition hover:brightness-110"
                >
                  + Nuevo evento
                </button>
              )}
            </div>

            <select
              id="expense-event"
              value={eventId}
              onChange={(e) => handleEventChange(e.target.value)}
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
            >
              <option value="">Ninguno</option>
              {availableEvents.map((ev) => {
                const dateLabel = formatEventDateRange(
                  ev.event_date,
                  ev.end_date
                );
                return (
                  <option key={ev.id} value={ev.id}>
                    {ev.title}
                    {dateLabel ? ` (${dateLabel})` : ''}
                  </option>
                );
              })}
            </select>

            {showInlineEventCreator && (
              <div className="mt-2 space-y-2.5 rounded-xl border border-border bg-bg/80 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-text">
                    Nuevo evento
                  </span>
                  <button
                    type="button"
                    disabled={creatingInlineEvent}
                    onClick={() => {
                      setShowInlineEventCreator(false);
                      setInlineEventError(null);
                    }}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    Cancelar
                  </button>
                </div>

                {inlineEventError && (
                  <p className="rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-accent-bright">
                    {inlineEventError}
                  </p>
                )}

                <input
                  ref={inlineEventTitleRef}
                  type="text"
                  value={inlineEventTitle}
                  onChange={(e) => setInlineEventTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleCreateInlineEvent();
                    }
                  }}
                  maxLength={80}
                  placeholder="Título del evento"
                  className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                />

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-text-muted">
                      Inicio
                    </label>
                    <input
                      type="date"
                      aria-label="Inicio del evento (opcional)"
                      value={inlineEventDate}
                      onChange={(e) =>
                        handleInlineStartDateChange(e.target.value)
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          handleCreateInlineEvent();
                        }
                      }}
                      className="w-full rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-text-muted">
                      Fin
                    </label>
                    <input
                      type="date"
                      aria-label="Fin del evento (opcional)"
                      min={inlineEventDate || undefined}
                      disabled={!inlineEventDate}
                      value={inlineEventEndDate}
                      onChange={(e) => setInlineEventEndDate(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          handleCreateInlineEvent();
                        }
                      }}
                      className="w-full rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={creatingInlineEvent}
                    onClick={() => {
                      setShowInlineEventCreator(false);
                      setInlineEventTitle('');
                      setInlineEventDate('');
                      setInlineEventEndDate('');
                      setInlineEventError(null);
                    }}
                    className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={creatingInlineEvent}
                    onClick={handleCreateInlineEvent}
                    className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                  >
                    {creatingInlineEvent ? 'Creando...' : 'Crear'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div>
          <label
            htmlFor="expense-payer"
            className="mb-1 block text-xs text-text-muted"
          >
            Pagó
          </label>
          <select
            id="expense-payer"
            value={paidByMemberId}
            onChange={(e) => setPaidByMemberId(e.target.value)}
            className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent focus:outline-none"
          >
            {selectableMembers.map((member) => (
              <option key={member.id} value={member.id}>
                {member.display_name}
                {member.id === mySeatId ? ' (Tú)' : ''}
                {member.status === 'archived' ? ' (archivado)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <span className="mb-1.5 block text-xs text-text-muted">División</span>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-border bg-bg p-1">
            <button
              type="button"
              onClick={() => handleSwitchSplitType('equal')}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                splitType === 'equal'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Partes iguales
            </button>
            <button
              type="button"
              onClick={() => handleSwitchSplitType('exact')}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                splitType === 'exact'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Montos exactos
            </button>
          </div>
        </div>

        {splitType === 'equal' ? (
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs tabular-nums text-text-muted">
                Participantes ({equalSummary.orderedSelectedIds.length}/
                {selectableMembers.length})
              </span>
              <div className="flex shrink-0 items-center gap-3">
                {selectedEventAttendeeIds && (
                  <button
                    type="button"
                    onClick={handleSelectEventAttendeesEqual}
                    className="text-xs font-medium tabular-nums text-accent-bright hover:brightness-110"
                  >
                    Asistentes ({selectedEventAttendeeIds.length})
                  </button>
                )}
                {equalSummary.orderedSelectedIds.length <
                  selectableMembers.length && (
                  <button
                    type="button"
                    onClick={handleSelectAllEqual}
                    className="text-xs font-medium text-accent-bright hover:brightness-110"
                  >
                    Todos
                  </button>
                )}
              </div>
            </div>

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
                          ? 'border-warning/50 bg-warning/10'
                          : 'border-border bg-surface-elevated/80'
                        : 'border-border/60 bg-bg/50 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleEqualMember(member.id)}
                        className={`flex min-w-0 flex-1 items-center gap-2 text-left text-sm ${
                          checked ? 'text-text' : 'text-text-muted'
                        }`}
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                            checked
                              ? 'border-accent-bright bg-accent/15 text-accent-bright'
                              : 'border-border bg-bg'
                          }`}
                        >
                          {checked ? '✓' : ''}
                        </span>
                        <MemberAvatar
                          name={member.display_name}
                          seed={member.id}
                          size="xs"
                          claimed={member.user_id !== null}
                        />
                        <span className="truncate">
                          {member.display_name}
                          {member.status === 'archived' ? ' (archivado)' : ''}
                        </span>
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        {checked && !isLocked && shareCents !== undefined && (
                          <span className="text-xs font-semibold tabular-nums text-text">
                            {formatMoney(shareCents, currency)}
                          </span>
                        )}

                        {checked && (
                          <button
                            type="button"
                            onClick={() => toggleLockMember(member.id)}
                            className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                              isLocked
                                ? 'border-warning/60 bg-warning/20 text-warning'
                                : 'border-border bg-bg text-text-muted hover:text-text'
                            }`}
                          >
                            {isLocked ? 'Fijado' : 'Fijar'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isLocked && (
                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/70 pt-2">
                        <div className="min-w-0 flex-1">
                          {lockedEval?.status === 'ok' &&
                            hasMathOperator(lockedRaw) && (
                              <span className="text-[11px] font-semibold tabular-nums text-accent-bright">
                                = {formatMoney(lockedEval.cents, currency)}
                              </span>
                            )}
                          {lockedEval?.status === 'invalid' && (
                            <span className="text-[11px] text-danger">
                              Inválido
                            </span>
                          )}
                          {(!lockedEval ||
                            lockedEval.status === 'empty' ||
                            lockedEval.status === 'pending' ||
                            (lockedEval.status === 'ok' &&
                              !hasMathOperator(lockedRaw))) && (
                            <span className="text-[11px] text-text-muted">
                              Monto fijo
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
                          placeholder="Ej. 3000"
                          className={`w-36 rounded-lg border bg-bg px-2.5 py-1.5 text-right text-sm tabular-nums text-text placeholder:text-text-muted/60 focus:outline-none ${
                            lockedEval?.status === 'invalid'
                              ? 'border-negative focus:border-negative'
                              : 'border-border focus:border-accent'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {equalSummary.lockedIds.length > 0 && (
              <div className="mt-2.5 rounded-xl border border-border/80 bg-bg/70 px-3 py-2 text-xs">
                {equalSummary.hasInvalidLocked ? (
                  <p className="font-medium text-negative">
                    Hay un monto fijado inválido.
                  </p>
                ) : equalSummary.hasPendingLocked ||
                  equalSummary.hasEmptyLocked ? (
                  <p className="text-text-muted">
                    Completa los montos fijados.
                  </p>
                ) : equalSummary.remainingCents === null ? (
                  <p className="text-text-muted">Ingresa el total arriba.</p>
                ) : equalSummary.remainingCents < 0 ? (
                  <p className="font-medium tabular-nums text-negative">
                    Excede el total por{' '}
                    {formatMoney(
                      Math.abs(equalSummary.remainingCents),
                      currency
                    )}
                    .
                  </p>
                ) : equalSummary.unlockedIds.length === 0 ? (
                  equalSummary.remainingCents === 0 ? (
                    <p className="font-medium text-positive">Cierra exacto</p>
                  ) : (
                    <p className="font-medium tabular-nums text-warning">
                      Faltan{' '}
                      {formatMoney(equalSummary.remainingCents, currency)}.
                    </p>
                  )
                ) : (
                  <p className="tabular-nums text-text-muted">
                    Resto entre {equalSummary.unlockedIds.length}:{' '}
                    <strong className="text-text">
                      {formatMoney(equalSummary.remainingCents, currency)}
                    </strong>
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div>
            {(selectedEventAttendeeIds ||
              exactSelectedIds.length < selectableMembers.length) && (
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs tabular-nums text-text-muted">
                  Participantes ({exactSelectedIds.length}/
                  {selectableMembers.length})
                </span>
                <div className="flex shrink-0 items-center gap-3">
                  {selectedEventAttendeeIds && (
                    <button
                      type="button"
                      onClick={handleSelectEventAttendeesExact}
                      className="text-xs font-medium tabular-nums text-accent-bright hover:brightness-110"
                    >
                      Asistentes ({selectedEventAttendeeIds.length})
                    </button>
                  )}
                  {exactSelectedIds.length < selectableMembers.length && (
                    <button
                      type="button"
                      onClick={handleSelectAllExact}
                      className="text-xs font-medium text-accent-bright hover:brightness-110"
                    >
                      Todos
                    </button>
                  )}
                </div>
              </div>
            )}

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
                        ? 'border-border bg-surface-elevated/70'
                        : 'border-border/50 bg-bg/40 opacity-55'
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
                              ? 'border-accent-bright bg-accent/15 text-accent-bright'
                              : 'border-border bg-bg'
                          }`}
                        >
                          {isChecked ? '✓' : ''}
                        </button>

                        <MemberAvatar
                          name={member.display_name}
                          seed={member.id}
                          size="xs"
                          claimed={member.user_id !== null}
                        />

                        <div className="min-w-0">
                          <label
                            htmlFor={`exact-${member.id}`}
                            className="block truncate text-sm text-text"
                          >
                            {member.display_name}
                            {member.status === 'archived' ? ' (archivado)' : ''}
                          </label>
                          {showPreview && (
                            <p className="text-[11px] font-semibold tabular-nums text-accent-bright">
                              = {formatMoney(effectiveCents, currency)}
                            </p>
                          )}
                          {ev?.status === 'invalid' && (
                            <p className="text-[11px] text-danger">
                              Inválido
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
                        className={`w-32 rounded-lg border bg-bg px-2.5 py-1.5 text-right text-sm tabular-nums text-text placeholder:text-text-muted/50 focus:outline-none ${
                          ev?.status === 'invalid'
                            ? 'border-negative focus:border-negative'
                            : 'border-border focus:border-accent'
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-2.5 space-y-2.5 rounded-xl border border-border bg-bg/70 px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-text-muted">
                  Suma:{' '}
                  <strong className="tabular-nums text-text">
                    {formatMoney(exactSummary.sumCents, currency)}
                  </strong>
                </span>

                {exactSummary.hasInvalid ? (
                  <span className="font-medium text-negative">
                    Cuenta inválida
                  </span>
                ) : exactSummary.hasPending ? (
                  <span className="text-text-muted">...</span>
                ) : exactSummary.diffCents === null ? (
                  <span className="text-text-muted">Sin total</span>
                ) : exactSummary.diffCents === 0 &&
                  parsedTotalCents !== null &&
                  parsedTotalCents > 0 ? (
                  <span className="font-semibold text-positive">
                    Cierra exacto
                  </span>
                ) : exactSummary.diffCents > 0 ? (
                  <span className="font-medium tabular-nums text-warning">
                    Faltan {formatMoney(exactSummary.diffCents, currency)}
                  </span>
                ) : (
                  <span className="font-medium tabular-nums text-negative">
                    Sobran{' '}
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
                  <div className="space-y-2 border-t border-border pt-2">
                    <div className="flex flex-wrap gap-1.5">
                      {exactSummary.sumCents > 0 && (
                        <button
                          type="button"
                          onClick={handleUseSumAsTotal}
                          className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-[11px] font-medium tabular-nums text-text transition hover:border-text-muted/50"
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
                            className="rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1.5 text-[11px] font-semibold tabular-nums text-accent-bright transition hover:bg-accent/25"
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
                            className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-[11px] font-medium tabular-nums text-text-muted transition hover:text-text"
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
                            className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-[11px] font-medium text-text transition hover:border-accent-bright hover:text-accent-bright"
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
            disabled={submitting || creatingInlineEvent}
            className="flex-1 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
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
            disabled={submitting || creatingInlineEvent}
            className="rounded-xl border border-border bg-surface-elevated px-4 py-2.5 text-sm font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      </form>
      </section>
    </div>,
    document.body
  );
}
