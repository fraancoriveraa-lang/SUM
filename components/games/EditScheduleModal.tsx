'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatEntrantName, getGroupLabel } from '../../lib/games';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Member,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';

type ScheduleModalTab = 'dates' | 'slots';

type SelectedSlot = {
  matchId: string;
  slot: 'a' | 'b';
  entrantId: string;
};

type EditScheduleModalProps = {
  open: boolean;
  tournament: Tournament;
  matches: TournamentMatch[];
  bracketSide: 'league' | 'group';
  groupIndex: number | null;
  memberById: Map<string, Member>;
  entrantById: Map<string, TournamentEntrant>;
  onSaved: () => Promise<void>;
  onClose: () => void;
};

export function EditScheduleModal({
  open,
  tournament,
  matches,
  bracketSide,
  groupIndex,
  memberById,
  entrantById,
  onSaved,
  onClose,
}: EditScheduleModalProps) {
  const [mounted, setMounted] = useState(false);
  const scrollRef = useRef<HTMLElement | null>(null);

  const [tab, setTab] = useState<ScheduleModalTab>('dates');
  const [roundA, setRoundA] = useState<number>(1);
  const [roundB, setRoundB] = useState<number>(2);
  const [moveMatchId, setMoveMatchId] = useState<string>('');
  const [moveTargetRound, setMoveTargetRound] = useState<number>(1);
  const [selectedSlot, setSelectedSlot] = useState<SelectedSlot | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  // Baseline para isDirty en pestaña "Fechas"
  const [initialDefaults, setInitialDefaults] = useState<{
    roundA: number;
    roundB: number;
    moveMatchId: string;
    moveTargetRound: number;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const scopeMatches = useMemo(
    () =>
      matches
        .filter(
          (m) =>
            m.bracket_side === bracketSide &&
            (bracketSide === 'league'
              ? m.group_index === null
              : (m.group_index ?? 0) === (groupIndex ?? 0))
        )
        .sort((a, b) => a.round - b.round || a.match_index - b.match_index),
    [matches, bracketSide, groupIndex]
  );

  const roundNumbers = useMemo(() => {
    const set = new Set<number>();
    for (const m of scopeMatches) {
      set.add(m.round);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [scopeMatches]);

  const maxRound = roundNumbers[roundNumbers.length - 1] ?? 1;

  const playableMatches = useMemo(
    () => scopeMatches.filter((m) => !m.is_bye && m.status !== 'bye'),
    [scopeMatches]
  );

  const matchesByRound = useMemo(() => {
    const map = new Map<number, TournamentMatch[]>();
    for (const r of roundNumbers) {
      map.set(r, []);
    }
    for (const m of scopeMatches) {
      const list = map.get(m.round) ?? [];
      list.push(m);
      map.set(m.round, list);
    }
    return map;
  }, [scopeMatches, roundNumbers]);

  const getName = useCallback(
    (entrantId: string | null): string => {
      if (!entrantId) return 'Por definir';
      return formatEntrantName(entrantById.get(entrantId), memberById);
    },
    [entrantById, memberById]
  );

  // Avisos sutiles no bloqueantes: duplicado en la misma fecha (incluyendo Fecha libre) o rival repetido
  const scheduleWarnings = useMemo(() => {
    const warnings: string[] = [];
    const maxLegs = tournament.format_settings?.legs === 2 ? 2 : 1;

    // 1. Mismo participante 2+ veces en la misma fecha (partidos y/o fecha libre)
    for (const r of roundNumbers) {
      const rMatches = matchesByRound.get(r) ?? [];
      const counts = new Map<string, { played: number; byes: number }>();
      for (const m of rMatches) {
        const isByeRow = m.is_bye || m.status === 'bye';
        if (isByeRow) {
          const freeId = m.entrant_a_id ?? m.entrant_b_id;
          if (freeId) {
            const cur = counts.get(freeId) ?? { played: 0, byes: 0 };
            cur.byes += 1;
            counts.set(freeId, cur);
          }
        } else {
          if (m.entrant_a_id) {
            const cur = counts.get(m.entrant_a_id) ?? { played: 0, byes: 0 };
            cur.played += 1;
            counts.set(m.entrant_a_id, cur);
          }
          if (m.entrant_b_id) {
            const cur = counts.get(m.entrant_b_id) ?? { played: 0, byes: 0 };
            cur.played += 1;
            counts.set(m.entrant_b_id, cur);
          }
        }
      }
      for (const [eid, stat] of counts.entries()) {
        if (stat.played >= 1 && stat.byes >= 1) {
          warnings.push(`${getName(eid)} tiene partido y fecha libre en F${r}.`);
        } else if (stat.byes >= 2) {
          warnings.push(`${getName(eid)} tiene ${stat.byes} fechas libres en F${r}.`);
        } else if (stat.played >= 2) {
          warnings.push(`${getName(eid)} juega ${stat.played} veces en F${r}.`);
        }
      }
    }

    // 2. Rival repetido por encima de las vueltas configuradas
    const pairCounts = new Map<
      string,
      { a: string; b: string; count: number }
    >();
    for (const m of playableMatches) {
      if (!m.entrant_a_id || !m.entrant_b_id) continue;
      const [lo, hi] =
        m.entrant_a_id < m.entrant_b_id
          ? [m.entrant_a_id, m.entrant_b_id]
          : [m.entrant_b_id, m.entrant_a_id];
      const key = `${lo}|${hi}`;
      const existing = pairCounts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        pairCounts.set(key, { a: lo, b: hi, count: 1 });
      }
    }
    for (const entry of pairCounts.values()) {
      if (entry.count > maxLegs) {
        warnings.push(
          `${getName(entry.a)} vs ${getName(entry.b)} se repite (${entry.count} veces).`
        );
      }
    }

    return warnings;
  }, [
    tournament.format_settings?.legs,
    roundNumbers,
    matchesByRound,
    playableMatches,
    getName,
  ]);

  useEffect(() => {
    if (!open) return;
    const initA = roundNumbers[0] ?? 1;
    const initB = roundNumbers[1] ?? initA;
    const firstMovable = scopeMatches[0] ?? null;
    const initMoveId = firstMovable?.id ?? '';
    const initMoveRound = firstMovable?.round ?? initA;

    setTab('dates');
    setRoundA(initA);
    setRoundB(initB);
    setMoveMatchId(initMoveId);
    setMoveTargetRound(initMoveRound);
    setSelectedSlot(null);
    setError(null);
    setNotice(null);
    setConfirmDiscardOpen(false);
    setInitialDefaults({
      roundA: initA,
      roundB: initB,
      moveMatchId: initMoveId,
      moveTargetRound: initMoveRound,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bracketSide, groupIndex]);

  const selectedMoveMatch = useMemo(
    () => scopeMatches.find((m) => m.id === moveMatchId) ?? null,
    [scopeMatches, moveMatchId]
  );

  const isDirty = useMemo(() => {
    if (!open) return false;
    if (selectedSlot !== null) return true;
    if (!initialDefaults) return false;
    if (
      roundA !== initialDefaults.roundA ||
      roundB !== initialDefaults.roundB
    ) {
      return true;
    }
    if (
      selectedMoveMatch &&
      moveTargetRound !== selectedMoveMatch.round
    ) {
      return true;
    }
    return false;
  }, [
    open,
    selectedSlot,
    initialDefaults,
    roundA,
    roundB,
    selectedMoveMatch,
    moveTargetRound,
  ]);

  const requestClose = useCallback(() => {
    if (busy) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    onClose();
  }, [busy, isDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || busy) return;
      e.preventDefault();
      if (confirmDiscardOpen) {
        setConfirmDiscardOpen(false);
      } else {
        requestClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, confirmDiscardOpen, requestClose]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  const groupCount = tournament.format_settings?.group_count ?? 2;
  const scopeTitle =
    bracketSide === 'group' && groupIndex !== null && groupCount > 1
      ? `Editar fechas · ${getGroupLabel(groupIndex, groupCount)}`
      : 'Editar fechas';

  const targetRoundChoices =
    maxRound < 40 ? [...roundNumbers, maxRound + 1] : roundNumbers;

  const swappableSlotsCount = scopeMatches.reduce((acc, m) => {
    if (m.games.length > 0) return acc;
    if (m.is_bye || m.status === 'bye') {
      const hasSlot = Boolean(m.entrant_a_id ?? m.entrant_b_id);
      return acc + (hasSlot ? 1 : 0);
    }
    if (m.status !== 'pending') return acc;
    return acc + (m.entrant_a_id ? 1 : 0) + (m.entrant_b_id ? 1 : 0);
  }, 0);

  async function handleSwapRounds() {
    if (!supabase || busy) return;
    if (roundA === roundB) {
      setError('Elegí dos fechas distintas.');
      return;
    }
    try {
      setBusy(true);
      setError(null);
      setNotice(null);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('swap_tournament_rounds', {
        p_tournament_id: tournament.id,
        p_bracket_side: bracketSide,
        p_group_index: bracketSide === 'group' ? groupIndex : null,
        p_round_a: roundA,
        p_round_b: roundB,
      });

      if (rpcError) throw rpcError;

      setNotice(`Se intercambiaron F${roundA} y F${roundB}.`);
      setInitialDefaults((prev) =>
        prev ? { ...prev, roundA, roundB } : prev
      );
      await onSaved();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudieron intercambiar las fechas.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveMatch() {
    if (!supabase || busy || !selectedMoveMatch) return;
    if (selectedMoveMatch.round === moveTargetRound) {
      setError('Elegí una fecha distinta a la actual.');
      return;
    }
    try {
      setBusy(true);
      setError(null);
      setNotice(null);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'move_tournament_match_round',
        {
          p_tournament_id: tournament.id,
          p_match_id: selectedMoveMatch.id,
          p_target_round: moveTargetRound,
        }
      );

      if (rpcError) throw rpcError;

      const movedLabel =
        selectedMoveMatch.is_bye || selectedMoveMatch.status === 'bye'
          ? `Fecha libre movida a F${moveTargetRound}.`
          : `Partido movido a F${moveTargetRound}.`;
      setNotice(movedLabel);
      setInitialDefaults((prev) =>
        prev
          ? {
              ...prev,
              moveMatchId: selectedMoveMatch.id,
              moveTargetRound,
            }
          : prev
      );
      await onSaved();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo mover el partido.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleTapPendingSlot(
    matchId: string,
    slot: 'a' | 'b',
    entrantId: string
  ) {
    if (!supabase || busy) return;
    setError(null);
    setNotice(null);

    if (!selectedSlot) {
      setSelectedSlot({ matchId, slot, entrantId });
      return;
    }

    if (selectedSlot.matchId === matchId && selectedSlot.slot === slot) {
      setSelectedSlot(null);
      return;
    }

    try {
      setBusy(true);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'swap_pending_match_slots',
        {
          p_tournament_id: tournament.id,
          p_match_1_id: selectedSlot.matchId,
          p_slot_1: selectedSlot.slot,
          p_match_2_id: matchId,
          p_slot_2: slot,
        }
      );

      if (rpcError) throw rpcError;

      setSelectedSlot(null);
      setNotice('Lugares intercambiados.');
      await onSaved();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo intercambiar el cruce.'));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-schedule-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          requestClose();
        }
      }}
    >
      <section
        ref={scrollRef}
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3
            id="edit-schedule-modal-title"
            className="font-display text-base font-bold text-text"
          >
            {scopeTitle}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={requestClose}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

        {confirmDiscardOpen && (
          <div className="sticky top-0 z-10 mb-4 rounded-xl border border-danger/50 bg-surface-elevated p-3 shadow-lg">
            <p className="text-xs font-semibold text-text">
              ¿Descartar los cambios sin aplicar?
            </p>
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text"
              >
                Seguir editando
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onClose();
                }}
                className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-accent-text"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
            {error}
          </div>
        )}

        {notice && (
          <div className="mb-3 rounded-xl border border-positive/40 bg-positive/10 px-3 py-2 text-xs text-text">
            {notice}
          </div>
        )}

        {scheduleWarnings.length > 0 && (
          <div className="mb-3 space-y-0.5 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {scheduleWarnings.slice(0, 4).map((w, idx) => (
              <p key={idx}>{w}</p>
            ))}
            {scheduleWarnings.length > 4 && (
              <p>+{scheduleWarnings.length - 4} avisos más.</p>
            )}
          </div>
        )}

        <div
          role="tablist"
          aria-label="Opciones de edición de fechas"
          className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'dates'}
            onClick={() => {
              setError(null);
              setSelectedSlot(null);
              setTab('dates');
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'dates'
                ? 'border-border bg-surface-elevated text-text'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            Fechas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'slots'}
            onClick={() => {
              setError(null);
              setTab('slots');
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'slots'
                ? 'border-border bg-surface-elevated text-text'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            Cruces pendientes
          </button>
        </div>

        {tab === 'dates' ? (
          <div className="space-y-4">
            {/* Bloque 1: Intercambiar fechas completas */}
            {roundNumbers.length >= 2 && (
              <div className="space-y-2.5 rounded-xl border border-border bg-bg/60 p-3.5">
                <p className="text-xs font-semibold text-text">
                  Intercambiar fechas
                </p>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Primera fecha"
                    value={roundA}
                    onChange={(e) => {
                      setError(null);
                      setRoundA(Number(e.target.value));
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs tabular-nums text-text focus:border-accent-bright focus:outline-none"
                  >
                    {roundNumbers.map((r) => (
                      <option key={r} value={r}>
                        F{r}
                      </option>
                    ))}
                  </select>
                  <span
                    aria-hidden="true"
                    className="shrink-0 text-xs text-text-muted"
                  >
                    ↔
                  </span>
                  <select
                    aria-label="Segunda fecha"
                    value={roundB}
                    onChange={(e) => {
                      setError(null);
                      setRoundB(Number(e.target.value));
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs tabular-nums text-text focus:border-accent-bright focus:outline-none"
                  >
                    {roundNumbers.map((r) => (
                      <option key={r} value={r}>
                        F{r}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={busy || roundA === roundB}
                  onClick={handleSwapRounds}
                  className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-40"
                >
                  {busy
                    ? 'Aplicando...'
                    : `Intercambiar F${roundA} ↔ F${roundB}`}
                </button>
              </div>
            )}

            {/* Bloque 2: Mover partido o fecha libre a otra fecha */}
            {scopeMatches.length > 0 && (
              <div className="space-y-2.5 rounded-xl border border-border bg-bg/60 p-3.5">
                <p className="text-xs font-semibold text-text">
                  Mover a otra fecha
                </p>

                <div className="space-y-2">
                  <select
                    aria-label="Partido o fecha libre a mover"
                    value={moveMatchId}
                    onChange={(e) => {
                      setError(null);
                      const nextId = e.target.value;
                      setMoveMatchId(nextId);
                      const found = scopeMatches.find((m) => m.id === nextId);
                      if (found) setMoveTargetRound(found.round);
                    }}
                    className="w-full rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs text-text focus:border-accent-bright focus:outline-none"
                  >
                    {scopeMatches.map((m) => {
                      const isByeRow = m.is_bye || m.status === 'bye';
                      if (isByeRow) {
                        const freeId = m.entrant_a_id ?? m.entrant_b_id;
                        return (
                          <option key={m.id} value={m.id}>
                            F{m.round} · Fecha libre: {getName(freeId)}
                          </option>
                        );
                      }
                      return (
                        <option key={m.id} value={m.id}>
                          F{m.round} · {getName(m.entrant_a_id)} vs{' '}
                          {getName(m.entrant_b_id)}
                          {m.status === 'completed' ? ' (jugado)' : ''}
                        </option>
                      );
                    })}
                  </select>

                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-xs text-text-muted">
                      Mover a
                    </span>
                    <select
                      aria-label="Fecha destino"
                      value={moveTargetRound}
                      onChange={(e) => {
                        setError(null);
                        setMoveTargetRound(Number(e.target.value));
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs tabular-nums text-text focus:border-accent-bright focus:outline-none"
                    >
                      {targetRoundChoices.map((r) => (
                        <option key={r} value={r}>
                          {r > maxRound ? `F${r} (nueva)` : `F${r}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={
                    busy ||
                    !selectedMoveMatch ||
                    selectedMoveMatch.round === moveTargetRound
                  }
                  onClick={handleMoveMatch}
                  className="w-full rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-40"
                >
                  {busy ? 'Moviendo...' : `Mover a F${moveTargetRound}`}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-[11px] text-text-muted">
              {busy
                ? 'Intercambiando...'
                : selectedSlot
                  ? 'Tocá otro lugar pendiente o fecha libre para intercambiar.'
                  : 'Tocá un lugar pendiente o fecha libre y después otro para intercambiarlos.'}
            </p>

            {swappableSlotsCount < 2 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-text-muted">
                No quedan lugares pendientes para intercambiar.
              </p>
            ) : (
              <div className="space-y-3">
                {roundNumbers.map((r) => {
                  const rMatches = matchesByRound.get(r) ?? [];
                  if (rMatches.length === 0) return null;

                  return (
                    <div key={r} className="space-y-1.5">
                      <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase tabular-nums">
                        F{r}
                      </p>
                      <div className="space-y-1.5">
                        {rMatches.map((m) => {
                          if (m.is_bye || m.status === 'bye') {
                            const byeSlot: 'a' | 'b' | null = m.entrant_a_id
                              ? 'a'
                              : m.entrant_b_id
                                ? 'b'
                                : null;
                            const freeId =
                              byeSlot === 'a'
                                ? m.entrant_a_id
                                : byeSlot === 'b'
                                  ? m.entrant_b_id
                                  : null;

                            if (!byeSlot || !freeId || m.games.length > 0) {
                              return (
                                <div
                                  key={m.id}
                                  className="flex items-center justify-between gap-2 rounded-xl border border-border/50 bg-bg/40 px-3 py-2 text-xs text-text-muted opacity-70"
                                >
                                  <span className="truncate">
                                    Fecha libre: {getName(freeId)}
                                  </span>
                                </div>
                              );
                            }

                            const selectedBye =
                              selectedSlot?.matchId === m.id &&
                              selectedSlot.slot === byeSlot;

                            return (
                              <button
                                key={m.id}
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleTapPendingSlot(m.id, byeSlot, freeId)
                                }
                                className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition disabled:opacity-50 ${
                                  selectedBye
                                    ? 'border-accent-bright bg-accent/15 text-text'
                                    : 'border-border bg-bg/60 text-text hover:border-text-muted/60'
                                }`}
                              >
                                <span className="truncate">
                                  <span className="text-text-muted">
                                    Fecha libre:{' '}
                                  </span>
                                  <span className="font-medium">
                                    {getName(freeId)}
                                  </span>
                                </span>
                                <span className="shrink-0 text-[10px] text-text-muted">
                                  Intercambiar
                                </span>
                              </button>
                            );
                          }

                          const isLocked =
                            m.status === 'completed' ||
                            m.games.length > 0 ||
                            !m.entrant_a_id ||
                            !m.entrant_b_id;

                          if (isLocked) {
                            return (
                              <div
                                key={m.id}
                                className="flex items-center justify-between gap-2 rounded-xl border border-border/50 bg-bg/40 px-3 py-2 text-xs text-text-muted opacity-70"
                              >
                                <span className="truncate">
                                  {getName(m.entrant_a_id)} vs{' '}
                                  {getName(m.entrant_b_id)}
                                </span>
                                <span className="shrink-0 text-[10px]">
                                  {m.status === 'completed'
                                    ? 'Finalizado'
                                    : 'En juego'}
                                </span>
                              </div>
                            );
                          }

                          const selectedA =
                            selectedSlot?.matchId === m.id &&
                            selectedSlot.slot === 'a';
                          const selectedB =
                            selectedSlot?.matchId === m.id &&
                            selectedSlot.slot === 'b';

                          return (
                            <div
                              key={m.id}
                              className="flex items-center gap-1.5 rounded-xl border border-border bg-bg/60 p-1.5"
                            >
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleTapPendingSlot(
                                    m.id,
                                    'a',
                                    m.entrant_a_id!
                                  )
                                }
                                className={`min-w-0 flex-1 truncate rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition disabled:opacity-50 ${
                                  selectedA
                                    ? 'border-accent-bright bg-accent/15 text-text'
                                    : 'border-border bg-surface-elevated text-text hover:border-text-muted/60'
                                }`}
                              >
                                {getName(m.entrant_a_id)}
                              </button>
                              <span className="shrink-0 text-[10px] text-text-muted">
                                vs
                              </span>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleTapPendingSlot(
                                    m.id,
                                    'b',
                                    m.entrant_b_id!
                                  )
                                }
                                className={`min-w-0 flex-1 truncate rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition disabled:opacity-50 ${
                                  selectedB
                                    ? 'border-accent-bright bg-accent/15 text-text'
                                    : 'border-border bg-surface-elevated text-text hover:border-text-muted/60'
                                }`}
                              >
                                {getName(m.entrant_b_id)}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </div>,
    document.body
  );
}
