'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  formatEventDateRange,
  formatTimestampDateTime,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Draw,
  DrawPersonSnapshot,
  DrawType,
  GroupEvent,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { FastReveal } from './FastReveal';
import { RouletteWheel } from './RouletteWheel';

type ActiveDrawStage = {
  draw: Draw;
  mode: 'roulette' | 'fast';
  revealed: boolean;
};

const SPARKS = [
  { dx: '-58px', dy: '-34px', delay: '0ms', colorClass: 'bg-accent-bright' },
  { dx: '58px', dy: '-32px', delay: '30ms', colorClass: 'bg-positive' },
  { dx: '-42px', dy: '26px', delay: '60ms', colorClass: 'bg-warning' },
  { dx: '46px', dy: '24px', delay: '40ms', colorClass: 'bg-accent-bright' },
  { dx: '0px', dy: '-44px', delay: '20ms', colorClass: 'bg-text' },
  { dx: '-72px', dy: '-4px', delay: '70ms', colorClass: 'bg-positive' },
  { dx: '72px', dy: '-6px', delay: '50ms', colorClass: 'bg-warning' },
  { dx: '18px', dy: '-38px', delay: '80ms', colorClass: 'bg-accent-bright' },
] as const;

export function DrawsModule({
  initialEventId = null,
}: {
  initialEventId?: string | null;
} = {}) {
  const {
    group,
    members,
    activeMembers,
    isAdmin,
    events,
    eventsUnavailable,
    draws,
    drawsUnavailable,
    onDrawCreated,
    onDrawDeleted,
    setError,
  } = useGroupContext();

  const orderedEvents = useMemo(() => sortEventsByPriority(events), [events]);
  const eventById = useMemo(() => {
    const map = new Map<string, GroupEvent>();
    for (const ev of events) {
      map.set(ev.id, ev);
    }
    return map;
  }, [events]);

  const memberById = useMemo(() => {
    const map = new Map<string, (typeof members)[number]>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  function isMemberClaimed(memberId: string | null): boolean {
    if (memberId === null) return false;
    const found = memberById.get(memberId);
    return found ? found.user_id !== null : true;
  }

  const orderedActiveMembers = useMemo(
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

  const [drawMode, setDrawMode] = useState<DrawType>('members');
  const [title, setTitle] = useState('');
  const [selectedEventId, setSelectedEventId] = useState<string>(() =>
    initialEventId && events.some((ev) => ev.id === initialEventId)
      ? initialEventId
      : ''
  );
  const syncedInitialEventRef = useRef(
    Boolean(initialEventId && events.some((ev) => ev.id === initialEventId))
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    orderedActiveMembers.map((m) => m.id)
  );
  const [guestInput, setGuestInput] = useState('');
  const [guestNames, setGuestNames] = useState<string[]>([]);
  const [guestError, setGuestError] = useState<string | null>(null);
  const [showGuestInput, setShowGuestInput] = useState(false);
  const guestInputRef = useRef<HTMLInputElement | null>(null);

  const [optionInput, setOptionInput] = useState('');
  const [optionItems, setOptionItems] = useState<string[]>([]);
  const [optionError, setOptionError] = useState<string | null>(null);

  const [winnerCount, setWinnerCount] = useState(1);
  const [excludePrevious, setExcludePrevious] = useState(false);
  const [roulettePreferred, setRoulettePreferred] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [activeStage, setActiveStage] = useState<ActiveDrawStage | null>(null);
  const [mounted, setMounted] = useState(false);

  const [copiedDrawId, setCopiedDrawId] = useState<string | null>(null);
  const [drawToDelete, setDrawToDelete] = useState<Draw | null>(null);
  const [deletingDraw, setDeletingDraw] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (
      !syncedInitialEventRef.current &&
      initialEventId &&
      events.some((ev) => ev.id === initialEventId)
    ) {
      syncedInitialEventRef.current = true;
      setSelectedEventId(initialEventId);
    }
  }, [initialEventId, events]);

  useEffect(() => {
    if (!showGuestInput) return;
    const raf = requestAnimationFrame(() => {
      guestInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [showGuestInput]);

  // Bloquea el scroll de fondo mientras el overlay de sorteo está abierto
  useEffect(() => {
    if (!activeStage || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [activeStage]);

  // Permite cerrar con Escape recién cuando el resultado ya fue revelado
  useEffect(() => {
    if (!activeStage?.revealed) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setActiveStage(null);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [activeStage]);

  const latestMembersDraw = useMemo(
    () => draws.find((d) => d.draw_type === 'members') ?? null,
    [draws]
  );

  const latestWinnerIds = useMemo(() => {
    if (!latestMembersDraw) return new Set<string>();
    return new Set(
      latestMembersDraw.winners
        .map((w) => w.member_id)
        .filter((id): id is string => id !== null)
    );
  }, [latestMembersDraw]);

  const activeExcludingLatest = useMemo(
    () => orderedActiveMembers.filter((m) => !latestWinnerIds.has(m.id)),
    [orderedActiveMembers, latestWinnerIds]
  );

  const canExcludePrevious =
    latestMembersDraw !== null &&
    latestWinnerIds.size > 0 &&
    activeExcludingLatest.length >= 2;

  useEffect(() => {
    const activeIdSet = new Set(orderedActiveMembers.map((m) => m.id));
    setSelectedIds((prev) => {
      const stillActive = prev.filter((id) => activeIdSet.has(id));
      if (stillActive.length === 0 && orderedActiveMembers.length > 0) {
        return orderedActiveMembers.map((m) => m.id);
      }
      return stillActive;
    });
  }, [orderedActiveMembers]);

  const effectiveSelectedMembers = useMemo(() => {
    const selectedSet = new Set(selectedIds);
    return orderedActiveMembers.filter((m) => selectedSet.has(m.id));
  }, [orderedActiveMembers, selectedIds]);

  const effectiveSelectedIds = useMemo(
    () => effectiveSelectedMembers.map((m) => m.id),
    [effectiveSelectedMembers]
  );

  const selectedMemberLowerNames = useMemo(
    () =>
      new Set(
        effectiveSelectedMembers.map((m) => m.display_name.trim().toLowerCase())
      ),
    [effectiveSelectedMembers]
  );

  const effectiveGuestNames = useMemo(
    () =>
      guestNames.filter(
        (name) => !selectedMemberLowerNames.has(name.trim().toLowerCase())
      ),
    [guestNames, selectedMemberLowerNames]
  );

  const totalPoolCount =
    drawMode === 'members'
      ? effectiveSelectedIds.length + effectiveGuestNames.length
      : optionItems.length;

  const maxWinners = Math.max(1, totalPoolCount - 1);
  const clampedWinnerCount = Math.min(Math.max(1, winnerCount), maxWinners);

  const canUseRoulette =
    clampedWinnerCount === 1 && totalPoolCount >= 2 && totalPoolCount <= 14;

  const useRoulette = canUseRoulette && roulettePreferred;

  function toggleParticipant(memberId: string) {
    setFormError(null);
    setGuestError(null);
    const member = orderedActiveMembers.find((m) => m.id === memberId);

    setSelectedIds((prev) => {
      const exists = prev.includes(memberId);
      if (exists) {
        return prev.filter((id) => id !== memberId);
      }
      if (excludePrevious && latestWinnerIds.has(memberId)) {
        setExcludePrevious(false);
      }
      if (member) {
        const lower = member.display_name.trim().toLowerCase();
        setGuestNames((guests) =>
          guests.filter((g) => g.trim().toLowerCase() !== lower)
        );
      }
      return [...prev, memberId];
    });
  }

  function handleAddGuest() {
    setFormError(null);
    setGuestError(null);

    const cleaned = guestInput.trim();
    if (!cleaned) return;

    if (cleaned.length > 50) {
      setGuestError('Máximo 50 caracteres por invitado.');
      return;
    }

    const lower = cleaned.toLowerCase();
    if (selectedMemberLowerNames.has(lower)) {
      setGuestError('Ya está seleccionado como integrante del grupo.');
      return;
    }

    if (guestNames.some((g) => g.toLowerCase() === lower)) {
      setGuestError('Ese invitado ya está en la lista.');
      return;
    }

    if (effectiveSelectedIds.length + effectiveGuestNames.length >= 50) {
      setGuestError('Máximo 50 participantes en total.');
      return;
    }

    setGuestNames((prev) => [...prev, cleaned]);
    setGuestInput('');
  }

  function handleRemoveGuest(nameToRemove: string) {
    setGuestError(null);
    setGuestNames((prev) => prev.filter((name) => name !== nameToRemove));
  }

  function addOptionsFromLines(rawLines: string[]) {
    setFormError(null);
    setOptionError(null);

    const existingLower = new Set(optionItems.map((item) => item.toLowerCase()));
    const toAdd: string[] = [];
    let skippedTooLong = false;
    let hitLimit = false;

    for (const raw of rawLines) {
      const cleaned = raw.trim();
      if (!cleaned) continue;
      if (cleaned.length > 80) {
        skippedTooLong = true;
        continue;
      }
      const lower = cleaned.toLowerCase();
      if (existingLower.has(lower)) continue;
      if (optionItems.length + toAdd.length >= 50) {
        hitLimit = true;
        break;
      }
      existingLower.add(lower);
      toAdd.push(cleaned);
    }

    if (toAdd.length > 0) {
      setOptionItems((prev) => [...prev, ...toAdd]);
      setOptionInput('');
    } else if (skippedTooLong) {
      setOptionError('Máximo 80 caracteres por opción.');
    } else if (hitLimit) {
      setOptionError('Máximo 50 opciones.');
    } else if (rawLines.some((line) => line.trim().length > 0)) {
      setOptionError('Esa opción ya está en la lista.');
    }

    if (toAdd.length > 0 && skippedTooLong) {
      setOptionError('Se omitieron opciones de más de 80 caracteres.');
    } else if (toAdd.length > 0 && hitLimit) {
      setOptionError('Se alcanzó el máximo de 50 opciones.');
    }
  }

  function handleAddOption() {
    if (!optionInput.trim()) return;
    addOptionsFromLines([optionInput]);
  }

  function handleRemoveOption(optionToRemove: string) {
    setOptionError(null);
    setOptionItems((prev) => prev.filter((item) => item !== optionToRemove));
  }

  function handleToggleExcludePrevious() {
    if (!canExcludePrevious) return;
    setFormError(null);
    const next = !excludePrevious;
    setExcludePrevious(next);
    if (next) {
      setSelectedIds(activeExcludingLatest.map((m) => m.id));
    } else {
      setSelectedIds(orderedActiveMembers.map((m) => m.id));
    }
  }

  function handleSelectAll() {
    setExcludePrevious(false);
    setSelectedIds(orderedActiveMembers.map((m) => m.id));
  }

  const handleStageReveal = useCallback(() => {
    setActiveStage((prev) => {
      if (!prev || prev.revealed) return prev;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(40);
        } catch {
          // Navegadores sin soporte de vibración
        }
      }
      return { ...prev, revealed: true };
    });
  }, []);

  async function handleRunDraw(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Escribe un título para el sorteo.');
      return;
    }

    if (totalPoolCount < 2) {
      setFormError(
        drawMode === 'members'
          ? 'Selecciona al menos 2 participantes.'
          : 'Agrega al menos 2 opciones.'
      );
      return;
    }

    if (totalPoolCount > 50) {
      setFormError(
        drawMode === 'members'
          ? 'Máximo 50 participantes en total.'
          : 'Máximo 50 opciones.'
      );
      return;
    }

    if (clampedWinnerCount < 1 || clampedWinnerCount >= totalPoolCount) {
      setFormError(
        drawMode === 'members'
          ? 'La cantidad de ganadores debe ser menor a los participantes.'
          : 'La cantidad de ganadores debe ser menor a las opciones.'
      );
      return;
    }

    try {
      setSubmitting(true);
      setFormError(null);
      setError(null);

      await ensureAnonymousSession();

      let created: Draw;

      if (drawMode === 'items') {
        const payload: Record<string, unknown> = {
          p_group_id: group.id,
          p_title: trimmedTitle,
          p_options: optionItems,
          p_winner_count: clampedWinnerCount,
        };
        if (selectedEventId) {
          payload.p_event_id = selectedEventId;
        }
        const { data, error: rpcError } = await supabase.rpc(
          'create_items_draw',
          payload
        );

        if (rpcError) throw rpcError;
        const rawCreated = data as Draw;
        created = { ...rawCreated, event_id: rawCreated.event_id ?? null };
      } else {
        const payload: Record<string, unknown> = {
          p_group_id: group.id,
          p_title: trimmedTitle,
          p_participant_ids: effectiveSelectedIds,
          p_winner_count: clampedWinnerCount,
          p_excluded_previous_draw_id:
            excludePrevious && latestMembersDraw ? latestMembersDraw.id : null,
        };
        if (effectiveGuestNames.length > 0) {
          payload.p_guest_names = effectiveGuestNames;
        }
        if (selectedEventId) {
          payload.p_event_id = selectedEventId;
        }

        const { data, error: rpcError } = await supabase.rpc(
          'create_member_draw',
          payload
        );

        if (rpcError) throw rpcError;
        const rawCreated = data as Draw;
        created = { ...rawCreated, event_id: rawCreated.event_id ?? null };
      }

      const mode: 'roulette' | 'fast' =
        useRoulette &&
        created.winners.length === 1 &&
        created.participants.length <= 14
          ? 'roulette'
          : 'fast';

      onDrawCreated(created);
      setActiveStage({ draw: created, mode, revealed: false });
      setTitle('');
      setExcludePrevious(false);
      setGuestInput('');
      setShowGuestInput(false);
      setOptionInput('');
      setGuestError(null);
      setOptionError(null);
    } catch (err) {
      setFormError(getErrorMessage(err, 'No se pudo ejecutar el sorteo.'));
    } finally {
      setSubmitting(false);
    }
  }

  function renderWinnerPill(
    drawType: DrawType,
    winner: DrawPersonSnapshot,
    index: number,
    size: 'md' | 'sm'
  ) {
    const key = winner.member_id ?? `winner-${index}-${winner.display_name}`;
    const isGuest = drawType === 'members' && winner.member_id === null;

    if (drawType === 'items') {
      return (
        <span
          key={key}
          className={
            size === 'md'
              ? 'inline-flex items-center rounded-xl border border-accent/50 bg-accent/15 px-3.5 py-2 font-display text-base font-bold text-text'
              : 'inline-flex items-center rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-text'
          }
        >
          {winner.display_name}
        </span>
      );
    }

    return (
      <span
        key={key}
        className={
          size === 'md'
            ? 'inline-flex items-center gap-2 rounded-xl border border-accent/50 bg-accent/15 px-3.5 py-2 font-display text-base font-bold text-text'
            : 'inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-text'
        }
      >
        <MemberAvatar
          name={winner.display_name}
          seed={winner.member_id ?? winner.display_name}
          size="xs"
          claimed={isGuest ? false : isMemberClaimed(winner.member_id)}
        />
        <span>{winner.display_name}</span>
        {isGuest && (
          <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
            Invitado
          </span>
        )}
      </span>
    );
  }

  async function handleCopyForWhatsApp(draw: Draw) {
    const winnersText = draw.winners.map((w) => w.display_name).join(', ');
    const participantsText = draw.participants
      .map((p) => p.display_name)
      .join(', ');
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    const link = origin
      ? `${origin}/g/${group.id}/sorteos`
      : `/g/${group.id}/sorteos`;

    const isItems = draw.draw_type === 'items';
    const message = [
      `Sorteo en ${group.name}: ${draw.title}`,
      isItems
        ? `${draw.winners.length === 1 ? 'Resultado' : 'Resultados'}: ${winnersText}`
        : `${draw.winners.length === 1 ? 'Ganador' : 'Ganadores'}: ${winnersText}`,
      isItems
        ? `Opciones (${draw.participants.length}): ${participantsText}`
        : `Participantes (${draw.participants.length}): ${participantsText}`,
      link,
    ].join('\n');

    const ok = await copyText(message);
    if (ok) {
      setCopiedDrawId(draw.id);
      setTimeout(() => {
        setCopiedDrawId((prev) => (prev === draw.id ? null : prev));
      }, 2000);
    }
  }

  async function handleConfirmDeleteDraw() {
    if (!supabase || !drawToDelete) return;

    const targetId = drawToDelete.id;
    try {
      setDeletingDraw(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_draw', {
        p_draw_id: targetId,
      });

      if (rpcError) throw rpcError;

      setDrawToDelete(null);
      if (activeStage?.draw.id === targetId) {
        setActiveStage(null);
      }
      onDrawDeleted(targetId);
    } catch (err) {
      setDrawToDelete(null);
      setError(getErrorMessage(err, 'No se pudo eliminar el sorteo.'));
    } finally {
      setDeletingDraw(false);
    }
  }

  const visibleHistoryDraws = useMemo(() => {
    if (activeStage && !activeStage.revealed) {
      return draws.filter((d) => d.id !== activeStage.draw.id);
    }
    return draws;
  }, [draws, activeStage]);

  return (
    <div className="space-y-6 pb-8">
      {drawsUnavailable && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-text">
          Falta ejecutar{' '}
          <span className="font-mono font-semibold">
            supabase/004_draws_module.sql
          </span>{' '}
          en Supabase.
        </div>
      )}

      {activeStage &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="draw-stage-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-bg/85 p-4 backdrop-blur-sm"
            onClick={(e) => {
              if (activeStage.revealed && e.target === e.currentTarget) {
                setActiveStage(null);
              }
            }}
          >
            <section className="max-h-[92dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-3xl border border-accent/40 bg-surface p-5 shadow-2xl">
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-[11px] font-semibold tracking-wide text-accent-bright uppercase">
                      {activeStage.revealed ? 'Resultado' : 'Sorteando'}
                    </p>
                    {activeStage.draw.draw_type === 'items' && (
                      <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                        Opciones
                      </span>
                    )}
                  </div>
                  <h2
                    id="draw-stage-title"
                    className="truncate font-display text-base font-bold text-text"
                  >
                    {activeStage.draw.title}
                  </h2>
                </div>
                {activeStage.revealed && (
                  <button
                    type="button"
                    onClick={() => setActiveStage(null)}
                    className="shrink-0 text-xs font-medium text-text-muted transition hover:text-text"
                  >
                    Cerrar
                  </button>
                )}
              </div>

              {activeStage.mode === 'roulette' ? (
                <RouletteWheel
                  key={activeStage.draw.id}
                  participants={activeStage.draw.participants}
                  winner={activeStage.draw.winners[0] ?? null}
                  revealed={activeStage.revealed}
                  onRevealComplete={handleStageReveal}
                  onSkip={handleStageReveal}
                />
              ) : (
                <FastReveal
                  key={activeStage.draw.id}
                  participants={activeStage.draw.participants}
                  winners={activeStage.draw.winners}
                  revealed={activeStage.revealed}
                  onRevealComplete={handleStageReveal}
                  onSkip={handleStageReveal}
                />
              )}

              {activeStage.revealed && (
                <div className="relative mt-4 space-y-3 overflow-hidden border-t border-border pt-4 text-center">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-10 left-1/2 -translate-x-1/2"
                  >
                    {SPARKS.map((spark, idx) => (
                      <span
                        key={idx}
                        style={
                          {
                            '--dx': spark.dx,
                            '--dy': spark.dy,
                            animationDelay: spark.delay,
                          } as CSSProperties
                        }
                        className={`animate-sum-spark absolute h-1.5 w-1.5 rounded-full ${spark.colorClass}`}
                      />
                    ))}
                  </div>

                  <p className="text-xs text-text-muted">
                    {activeStage.draw.draw_type === 'items'
                      ? activeStage.draw.winners.length === 1
                        ? 'Resultado'
                        : 'Resultados'
                      : activeStage.draw.winners.length === 1
                        ? 'Ganador'
                        : 'Ganadores'}
                  </p>
                  <div className="animate-sum-reveal flex flex-wrap justify-center gap-2">
                    {activeStage.draw.winners.map((winner, idx) =>
                      renderWinnerPill(
                        activeStage.draw.draw_type,
                        winner,
                        idx,
                        'md'
                      )
                    )}
                  </div>

                  <div className="flex flex-col gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleCopyForWhatsApp(activeStage.draw)}
                      className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-semibold text-text transition hover:border-text-muted/50"
                    >
                      {copiedDrawId === activeStage.draw.id
                        ? 'Copiado'
                        : 'Copiar para WhatsApp'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveStage(null)}
                      className="w-full rounded-xl bg-accent px-3.5 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
                    >
                      Cerrar
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>,
          document.body
        )}

      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-text">
            Nuevo sorteo
          </h2>
        </div>

        <div
          role="tablist"
          aria-label="Tipo de sorteo"
          className="mb-4 grid grid-cols-2 gap-1.5 rounded-xl border border-border bg-bg/70 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={drawMode === 'members'}
            onClick={() => {
              setFormError(null);
              setDrawMode('members');
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              drawMode === 'members'
                ? 'border-border bg-surface-elevated text-text'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            Integrantes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawMode === 'items'}
            onClick={() => {
              setFormError(null);
              setDrawMode('items');
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              drawMode === 'items'
                ? 'border-border bg-surface-elevated text-text'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            Opciones
          </button>
        </div>

        <form onSubmit={handleRunDraw} className="space-y-4">
          {formError && (
            <div className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
              {formError}
            </div>
          )}

          <div>
            <label
              htmlFor="draw-title"
              className="mb-1 block text-xs text-text-muted"
            >
              Título
            </label>
            <input
              id="draw-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={100}
              placeholder={
                drawMode === 'members'
                  ? 'Ej. ¿Quién compra el hielo?'
                  : 'Ej. ¿Qué pedimos para cenar?'
              }
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
            />
          </div>

          {drawMode === 'members' ? (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs tabular-nums text-text-muted">
                  Participantes (
                  {effectiveSelectedIds.length + effectiveGuestNames.length})
                </span>
                {effectiveSelectedIds.length < orderedActiveMembers.length && (
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="text-xs font-medium text-accent-bright hover:brightness-110"
                  >
                    Todos
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {orderedActiveMembers.map((member) => {
                  const checked = effectiveSelectedIds.includes(member.id);
                  return (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() => toggleParticipant(member.id)}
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

                {effectiveGuestNames.map((guest) => (
                  <div
                    key={guest}
                    className="flex items-center justify-between gap-1.5 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MemberAvatar
                        name={guest}
                        seed={guest}
                        size="xs"
                        claimed={false}
                      />
                      <span className="truncate">{guest}</span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Quitar ${guest}`}
                      onClick={() => handleRemoveGuest(guest)}
                      className="shrink-0 text-text-muted transition hover:text-text"
                    >
                      ×
                    </button>
                  </div>
                ))}

                {!showGuestInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setGuestError(null);
                      setShowGuestInput(true);
                    }}
                    className="flex items-center justify-center gap-1 rounded-xl border border-dashed border-border bg-bg/40 px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                  >
                    + Agregar persona
                  </button>
                )}
              </div>

              {showGuestInput && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex gap-1.5">
                    <input
                      ref={guestInputRef}
                      id="draw-guest-input"
                      type="text"
                      aria-label="Nombre de la persona"
                      value={guestInput}
                      onChange={(e) => {
                        setGuestInput(e.target.value);
                        if (guestError) setGuestError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          handleAddGuest();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setShowGuestInput(false);
                          setGuestInput('');
                          setGuestError(null);
                        }
                      }}
                      maxLength={50}
                      placeholder="Nombre"
                      className="min-w-0 flex-1 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!guestInput.trim()}
                      onClick={handleAddGuest}
                      className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text transition hover:border-text-muted/50 disabled:opacity-40"
                    >
                      Agregar
                    </button>
                    <button
                      type="button"
                      aria-label="Cerrar"
                      onClick={() => {
                        setShowGuestInput(false);
                        setGuestInput('');
                        setGuestError(null);
                      }}
                      className="shrink-0 rounded-xl border border-border bg-bg/60 px-2.5 py-2 text-xs text-text-muted transition hover:text-text"
                    >
                      ×
                    </button>
                  </div>
                  {guestError && (
                    <p className="text-[11px] text-accent-bright">
                      {guestError}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label
                  htmlFor="draw-option-input"
                  className="text-xs tabular-nums text-text-muted"
                >
                  Opciones ({optionItems.length})
                </label>
                {optionItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOptionItems([]);
                      setOptionError(null);
                    }}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    Limpiar
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  id="draw-option-input"
                  type="text"
                  value={optionInput}
                  onChange={(e) => {
                    setOptionInput(e.target.value);
                    if (optionError) setOptionError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleAddOption();
                    }
                  }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text');
                    if (pasted.includes('\n') || pasted.includes('\r')) {
                      e.preventDefault();
                      addOptionsFromLines(pasted.split(/\r?\n/));
                    }
                  }}
                  maxLength={80}
                  placeholder="Agregar opción"
                  className="min-w-0 flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!optionInput.trim()}
                  onClick={handleAddOption}
                  className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-40"
                >
                  Agregar
                </button>
              </div>

              {optionError && (
                <p className="mt-1.5 text-[11px] text-accent-bright">
                  {optionError}
                </p>
              )}

              {optionItems.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {optionItems.map((item) => (
                    <span
                      key={item}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs text-text"
                    >
                      <span className="max-w-48 truncate">{item}</span>
                      <button
                        type="button"
                        aria-label={`Quitar opción ${item}`}
                        onClick={() => handleRemoveOption(item)}
                        className="text-text-muted transition hover:text-text"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Caja única agrupada de opciones */}
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
            <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-text">Ganadores</p>
                <p className="text-[11px] tabular-nums text-text-muted">
                  1 a {maxWinners}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={clampedWinnerCount <= 1}
                  onClick={() =>
                    setWinnerCount(Math.max(1, clampedWinnerCount - 1))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-elevated text-sm font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-40"
                >
                  −
                </button>
                <span className="w-6 text-center font-display text-sm font-bold tabular-nums text-text">
                  {clampedWinnerCount}
                </span>
                <button
                  type="button"
                  disabled={clampedWinnerCount >= maxWinners}
                  onClick={() =>
                    setWinnerCount(Math.min(maxWinners, clampedWinnerCount + 1))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-elevated text-sm font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-40"
                >
                  +
                </button>
              </div>
            </div>

            <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium text-text">Modo ruleta</p>
                {!canUseRoulette && (
                  <p className="mt-0.5 text-[11px] text-text-muted">
                    Disponible con 1 ganador y hasta 14{' '}
                    {drawMode === 'members' ? 'participantes' : 'opciones'}.
                  </p>
                )}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={useRoulette}
                disabled={!canUseRoulette}
                onClick={() => setRoulettePreferred((prev) => !prev)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40 ${
                  useRoulette ? 'bg-accent' : 'bg-surface-elevated'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-text transition-transform ${
                    useRoulette ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {drawMode === 'members' &&
              latestMembersDraw &&
              latestWinnerIds.size > 0 && (
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-text">
                      Excluir ganadores del último sorteo
                    </p>
                    {!canExcludePrevious && (
                      <p className="mt-0.5 text-[11px] text-text-muted">
                        Quedarían menos de 2 integrantes.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={excludePrevious}
                    disabled={!canExcludePrevious}
                    onClick={handleToggleExcludePrevious}
                    className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40 ${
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
              )}

            {!eventsUnavailable &&
              (orderedEvents.length > 0 || Boolean(selectedEventId)) && (
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
                  <label
                    htmlFor="draw-event"
                    className="shrink-0 text-xs font-medium text-text"
                  >
                    Evento
                  </label>
                  <select
                    id="draw-event"
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    className={`min-w-0 max-w-[65%] truncate rounded-lg bg-transparent py-1 pr-1 pl-2 text-right text-xs focus:outline-none ${
                      selectedEventId
                        ? 'font-medium text-text'
                        : 'text-text-muted'
                    }`}
                  >
                    <option value="" className="bg-surface text-text">
                      Ninguno
                    </option>
                    {orderedEvents.map((ev) => {
                      const range = formatEventDateRange(
                        ev.event_date,
                        ev.end_date
                      );
                      return (
                        <option
                          key={ev.id}
                          value={ev.id}
                          className="bg-surface text-text"
                        >
                          {ev.title}
                          {range ? ` (${range})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
          </div>

          <button
            type="submit"
            disabled={submitting || drawsUnavailable || totalPoolCount < 2}
            className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Sorteando...' : 'Sortear'}
          </button>
        </form>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-text-muted">
            Historial
          </h2>
          <span className="text-xs tabular-nums text-text-muted">
            {visibleHistoryDraws.length}
          </span>
        </div>

        {visibleHistoryDraws.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-text-muted">
            Sin sorteos todavía.
          </p>
        ) : (
          <ul className="space-y-3">
            {visibleHistoryDraws.map((draw) => {
              const isItems = draw.draw_type === 'items';
              const linkedEvent = draw.event_id
                ? (eventById.get(draw.event_id) ?? null)
                : null;

              return (
                <li
                  key={draw.id}
                  className="rounded-2xl border border-border bg-surface p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="font-display text-sm font-bold text-text">
                          {draw.title}
                        </p>
                        {isItems && (
                          <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                            Opciones
                          </span>
                        )}
                        {linkedEvent && (
                          <Link
                            href={`/g/${group.id}/eventos/${linkedEvent.id}`}
                            className="rounded-md border border-border bg-bg/70 px-1.5 py-0.5 text-[10px] font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                          >
                            {linkedEvent.title}
                          </Link>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                        {formatTimestampDateTime(draw.created_at)} ·{' '}
                        {draw.created_by_name}
                      </p>
                    </div>

                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setDrawToDelete(draw)}
                        className="shrink-0 text-[11px] font-medium text-text-muted transition hover:text-text"
                      >
                        Eliminar
                      </button>
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {draw.winners.map((winner, idx) =>
                      renderWinnerPill(draw.draw_type, winner, idx, 'sm')
                    )}
                  </div>

                  <p className="mt-2.5 text-[11px] text-text-muted">
                    {isItems ? 'Opciones' : 'Participantes'} (
                    {draw.participants.length}):{' '}
                    {draw.participants
                      .map((p) =>
                        !isItems && p.member_id === null
                          ? `${p.display_name} (invitado)`
                          : p.display_name
                      )
                      .join(', ')}
                  </p>

                  <button
                    type="button"
                    onClick={() => handleCopyForWhatsApp(draw)}
                    className="mt-3 w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text transition hover:border-text-muted/50"
                  >
                    {copiedDrawId === draw.id
                      ? 'Copiado'
                      : 'Copiar para WhatsApp'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={drawToDelete !== null}
        title="Eliminar sorteo"
        description={
          drawToDelete
            ? `¿Seguro que quieres eliminar el sorteo "${drawToDelete.title}" (${
                drawToDelete.winners.length === 1 ? 'ganador: ' : 'ganadores: '
              }${drawToDelete.winners.map((w) => w.display_name).join(', ')}, ${formatTimestampDateTime(drawToDelete.created_at)})?`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingDraw}
        onConfirm={handleConfirmDeleteDraw}
        onClose={() => setDrawToDelete(null)}
      />
    </div>
  );
}
