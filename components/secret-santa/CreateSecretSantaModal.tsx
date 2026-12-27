'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  formatEventDateRange,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GroupEvent,
  Member,
  SecretSanta,
  SecretSantaExclusion,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type CreateSecretSantaModalProps = {
  open: boolean;
  groupId: string;
  activeMembers: Member[];
  events: GroupEvent[];
  defaultEventId?: string | null;
  latestGame: SecretSanta | null;
  onCreated: (game: SecretSanta) => void;
  onClose: () => void;
};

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

export function CreateSecretSantaModal({
  open,
  groupId,
  activeMembers,
  events,
  defaultEventId = null,
  latestGame,
  onCreated,
  onClose,
}: CreateSecretSantaModalProps) {
  const [mounted, setMounted] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const orderedMembers = useMemo(
    () =>
      [...activeMembers].sort(
        (a, b) =>
          a.display_name
            .toLowerCase()
            .localeCompare(b.display_name.toLowerCase()) ||
          a.display_name.localeCompare(b.display_name) ||
          a.id.localeCompare(b.id)
      ),
    [activeMembers]
  );

  const orderedEvents = useMemo(
    () => sortEventsByPriority(events),
    [events]
  );

  const [title, setTitle] = useState('');
  const [budgetLabel, setBudgetLabel] = useState('');
  const [eventId, setEventId] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [excludePrevious, setExcludePrevious] = useState(false);

  const [showExclusions, setShowExclusions] = useState(false);
  const [pairA, setPairA] = useState('');
  const [pairB, setPairB] = useState('');
  const [excludedPairs, setExcludedPairs] = useState<SecretSantaExclusion[]>(
    []
  );
  const [pairError, setPairError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const allIds = orderedMembers.map((m) => m.id);
    const validDefaultEventId =
      defaultEventId && orderedEvents.some((ev) => ev.id === defaultEventId)
        ? defaultEventId
        : '';
    setTitle('');
    setBudgetLabel('');
    setEventId(validDefaultEventId);
    setSelectedIds(allIds);
    setExcludePrevious(Boolean(latestGame));
    setShowExclusions(false);
    setPairA(allIds[0] ?? '');
    setPairB(allIds[1] ?? '');
    setExcludedPairs([]);
    setPairError(null);
    setError(null);

    const raf = requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, orderedMembers, orderedEvents, defaultEventId, latestGame]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of orderedMembers) {
      map.set(m.id, m);
    }
    return map;
  }, [orderedMembers]);

  const selectedMembers = useMemo(() => {
    const set = new Set(selectedIds);
    return orderedMembers.filter((m) => set.has(m.id));
  }, [orderedMembers, selectedIds]);

  const unclaimedSelectedCount = useMemo(
    () => selectedMembers.filter((m) => m.user_id === null).length,
    [selectedMembers]
  );

  // Mantener exclusiones válidas solo entre participantes actualmente seleccionados
  const validExcludedPairs = useMemo(() => {
    const set = new Set(selectedIds);
    return excludedPairs.filter(
      (p) => set.has(p.a_member_id) && set.has(p.b_member_id)
    );
  }, [excludedPairs, selectedIds]);

  const effectivePairA = selectedIds.includes(pairA)
    ? pairA
    : (selectedMembers[0]?.id ?? '');
  const effectivePairB =
    selectedIds.includes(pairB) && pairB !== effectivePairA
      ? pairB
      : (selectedMembers.find((m) => m.id !== effectivePairA)?.id ?? '');

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  function toggleMember(memberId: string) {
    setError(null);
    setPairError(null);
    setSelectedIds((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId]
    );
  }

  function handleAddExclusion() {
    setPairError(null);
    if (!effectivePairA || !effectivePairB) return;
    if (effectivePairA === effectivePairB) {
      setPairError('Elige dos participantes distintos.');
      return;
    }

    const alreadyExists = validExcludedPairs.some(
      (p) =>
        (p.a_member_id === effectivePairA &&
          p.b_member_id === effectivePairB) ||
        (p.a_member_id === effectivePairB && p.b_member_id === effectivePairA)
    );
    if (alreadyExists) {
      setPairError('Esa exclusión ya está agregada.');
      return;
    }

    setExcludedPairs([
      ...validExcludedPairs,
      { a_member_id: effectivePairA, b_member_id: effectivePairB },
    ]);
  }

  function handleRemoveExclusion(pair: SecretSantaExclusion) {
    setPairError(null);
    setExcludedPairs((prev) =>
      prev.filter(
        (p) =>
          !(
            p.a_member_id === pair.a_member_id &&
            p.b_member_id === pair.b_member_id
          )
      )
    );
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Escribe un título para el juego.');
      return;
    }

    if (selectedMembers.length < 3) {
      setError('Selecciona al menos 3 participantes.');
      return;
    }

    const trimmedBudget = budgetLabel.trim() || null;

    try {
      setSubmitting(true);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'create_secret_santa',
        {
          p_group_id: groupId,
          p_title: trimmedTitle,
          p_participant_ids: selectedMembers.map((m) => m.id),
          p_excluded_pairs: validExcludedPairs,
          p_exclude_previous_id:
            excludePrevious && latestGame ? latestGame.id : null,
          p_budget_label: trimmedBudget,
          p_event_id: eventId || null,
        }
      );

      if (rpcError) throw rpcError;

      onCreated(data as SecretSanta);
    } catch (err) {
      setError(
        getErrorMessage(err, 'No se pudo crear el Amigo Invisible.')
      );
    } finally {
      setSubmitting(false);
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="secret-santa-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <section className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2
            id="secret-santa-modal-title"
            className="font-display text-base font-bold text-text"
          >
            Nuevo amigo invisible
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
            {error}
          </div>
        )}

        {orderedMembers.length < 3 ? (
          <div className="space-y-4">
            <p className="rounded-xl border border-dashed border-border px-3 py-5 text-center text-xs text-text-muted">
              Se necesitan al menos 3 integrantes activos en el grupo.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text"
            >
              Cerrar
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="ss-title"
                className="mb-1 block text-xs text-text-muted"
              >
                Título
              </label>
              <input
                ref={titleInputRef}
                id="ss-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                placeholder="Ej. Navidad 2026"
                className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
              />
            </div>

            <div
              className={
                orderedEvents.length > 0
                  ? 'grid grid-cols-1 gap-3 sm:grid-cols-2'
                  : ''
              }
            >
              <div>
                <label
                  htmlFor="ss-budget"
                  className="mb-1 block text-xs text-text-muted"
                >
                  Presupuesto (opcional)
                </label>
                <input
                  id="ss-budget"
                  type="text"
                  value={budgetLabel}
                  onChange={(e) => setBudgetLabel(e.target.value)}
                  maxLength={60}
                  placeholder="Ej. Hasta $ 25.000"
                  className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                />
              </div>

              {orderedEvents.length > 0 && (
                <div>
                  <label
                    htmlFor="ss-event"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Evento (opcional)
                  </label>
                  <select
                    id="ss-event"
                    value={eventId}
                    onChange={(e) => setEventId(e.target.value)}
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
                  >
                    <option value="">Ninguno</option>
                    {orderedEvents.map((ev) => {
                      const range = formatEventDateRange(
                        ev.event_date,
                        ev.end_date
                      );
                      return (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                          {range ? ` (${range})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs tabular-nums text-text-muted">
                    Participantes ({selectedMembers.length}/
                    {orderedMembers.length})
                  </span>
                  {unclaimedSelectedCount > 0 && (
                    <span className="text-[11px] tabular-nums text-text-muted/80">
                      · {unclaimedSelectedCount} sin ingresar
                    </span>
                  )}
                </div>
                {selectedMembers.length < orderedMembers.length && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedIds(orderedMembers.map((m) => m.id))
                    }
                    className="text-xs font-medium text-accent-bright hover:brightness-110"
                  >
                    Todos
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {orderedMembers.map((member) => {
                  const checked = selectedIds.includes(member.id);
                  return (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() => toggleMember(member.id)}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                        checked
                          ? 'border-border bg-surface-elevated text-text'
                          : 'border-border/50 bg-bg/40 text-text-muted opacity-60'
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
                      <span className="truncate">{member.display_name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {latestGame && (
              <div className="rounded-xl border border-border bg-bg/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-text">
                      Excluir a quien le tocó la última vez
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-text-muted">
                      Basado en: {latestGame.title}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={excludePrevious}
                    onClick={() => setExcludePrevious((prev) => !prev)}
                    className={`relative h-6 w-11 shrink-0 rounded-full transition ${
                      excludePrevious ? 'bg-accent' : 'bg-surface-elevated'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-text transition-transform ${
                        excludePrevious ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-hidden rounded-xl border border-border bg-bg/70">
              <button
                type="button"
                aria-expanded={showExclusions}
                onClick={() => setShowExclusions((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition hover:bg-surface-elevated/40"
              >
                <span className="text-xs font-medium text-text">
                  Exclusiones manuales
                  {validExcludedPairs.length > 0 && (
                    <span className="ml-1.5 tabular-nums text-text-muted">
                      ({validExcludedPairs.length})
                    </span>
                  )}
                </span>
                <ChevronIcon open={showExclusions} />
              </button>

              {showExclusions && (
                <div className="space-y-2.5 border-t border-border/70 p-3">
                  <p className="text-[11px] text-text-muted">
                    Ninguno le saca al otro.
                  </p>

                  {selectedMembers.length >= 2 ? (
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Primer participante"
                        value={effectivePairA}
                        onChange={(e) => {
                          setPairA(e.target.value);
                          setPairError(null);
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs text-text focus:border-accent-bright focus:outline-none"
                      >
                        {selectedMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.display_name}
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
                        aria-label="Segundo participante"
                        value={effectivePairB}
                        onChange={(e) => {
                          setPairB(e.target.value);
                          setPairError(null);
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs text-text focus:border-accent-bright focus:outline-none"
                      >
                        {selectedMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.display_name}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={handleAddExclusion}
                        className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs font-medium text-text transition hover:border-text-muted/50"
                      >
                        Agregar
                      </button>
                    </div>
                  ) : (
                    <p className="text-[11px] text-text-muted">
                      Selecciona al menos 2 participantes.
                    </p>
                  )}

                  {pairError && (
                    <p className="text-[11px] text-accent-bright">
                      {pairError}
                    </p>
                  )}

                  {validExcludedPairs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {validExcludedPairs.map((pair) => {
                        const nameA =
                          memberById.get(pair.a_member_id)?.display_name ??
                          'Integrante';
                        const nameB =
                          memberById.get(pair.b_member_id)?.display_name ??
                          'Integrante';
                        return (
                          <span
                            key={`${pair.a_member_id}-${pair.b_member_id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs text-text"
                          >
                            <span>
                              {nameA} ↔ {nameB}
                            </span>
                            <button
                              type="button"
                              aria-label={`Quitar exclusión ${nameA} y ${nameB}`}
                              onClick={() => handleRemoveExclusion(pair)}
                              className="text-text-muted transition hover:text-text"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted transition hover:text-text disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting || selectedMembers.length < 3}
                className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Sorteando...' : 'Crear sorteo'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>,
    document.body
  );
}
