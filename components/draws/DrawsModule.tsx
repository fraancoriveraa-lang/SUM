'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { formatTimestampDateTime } from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { Draw } from '../../lib/types';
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

export function DrawsModule() {
  const {
    group,
    members,
    activeMembers,
    isAdmin,
    draws,
    drawsUnavailable,
    onDrawCreated,
    onDrawDeleted,
    setError,
  } = useGroupContext();

  const memberById = useMemo(() => {
    const map = new Map<string, (typeof members)[number]>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  function isMemberClaimed(memberId: string): boolean {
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

  const [title, setTitle] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    orderedActiveMembers.map((m) => m.id)
  );
  const [winnerCount, setWinnerCount] = useState(1);
  const [excludePrevious, setExcludePrevious] = useState(false);
  const [roulettePreferred, setRoulettePreferred] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [activeStage, setActiveStage] = useState<ActiveDrawStage | null>(null);

  const [copiedDrawId, setCopiedDrawId] = useState<string | null>(null);
  const [drawToDelete, setDrawToDelete] = useState<Draw | null>(null);
  const [deletingDraw, setDeletingDraw] = useState(false);

  const latestDraw = draws[0] ?? null;

  const latestWinnerIds = useMemo(() => {
    if (!latestDraw) return new Set<string>();
    return new Set(latestDraw.winners.map((w) => w.member_id));
  }, [latestDraw]);

  const activeExcludingLatest = useMemo(
    () => orderedActiveMembers.filter((m) => !latestWinnerIds.has(m.id)),
    [orderedActiveMembers, latestWinnerIds]
  );

  const canExcludePrevious =
    latestDraw !== null && activeExcludingLatest.length >= 2;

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

  const effectiveSelectedIds = useMemo(() => {
    const selectedSet = new Set(selectedIds);
    return orderedActiveMembers
      .filter((m) => selectedSet.has(m.id))
      .map((m) => m.id);
  }, [orderedActiveMembers, selectedIds]);

  const maxWinners = Math.max(1, effectiveSelectedIds.length - 1);
  const clampedWinnerCount = Math.min(Math.max(1, winnerCount), maxWinners);

  const canUseRoulette =
    clampedWinnerCount === 1 &&
    effectiveSelectedIds.length >= 2 &&
    effectiveSelectedIds.length <= 14;

  const useRoulette = canUseRoulette && roulettePreferred;

  function toggleParticipant(memberId: string) {
    setFormError(null);
    setSelectedIds((prev) => {
      const exists = prev.includes(memberId);
      if (exists) {
        return prev.filter((id) => id !== memberId);
      }
      if (excludePrevious && latestWinnerIds.has(memberId)) {
        setExcludePrevious(false);
      }
      return [...prev, memberId];
    });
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

    if (effectiveSelectedIds.length < 2) {
      setFormError('Selecciona al menos 2 participantes.');
      return;
    }

    if (
      clampedWinnerCount < 1 ||
      clampedWinnerCount >= effectiveSelectedIds.length
    ) {
      setFormError(
        'La cantidad de ganadores debe ser menor a los participantes.'
      );
      return;
    }

    try {
      setSubmitting(true);
      setFormError(null);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'create_member_draw',
        {
          p_group_id: group.id,
          p_title: trimmedTitle,
          p_participant_ids: effectiveSelectedIds,
          p_winner_count: clampedWinnerCount,
          p_excluded_previous_draw_id:
            excludePrevious && latestDraw ? latestDraw.id : null,
        }
      );

      if (rpcError) throw rpcError;

      const created = data as Draw;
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
    } catch (err) {
      setFormError(getErrorMessage(err, 'No se pudo ejecutar el sorteo.'));
    } finally {
      setSubmitting(false);
    }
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

    const message = [
      `Sorteo en ${group.name}: ${draw.title}`,
      `${draw.winners.length === 1 ? 'Ganador' : 'Ganadores'}: ${winnersText}`,
      `Participantes (${draw.participants.length}): ${participantsText}`,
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
    <div className="space-y-6">
      {drawsUnavailable && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-text">
          Falta ejecutar{' '}
          <span className="font-mono font-semibold">
            supabase/004_draws_module.sql
          </span>{' '}
          en Supabase.
        </div>
      )}

      {activeStage && (
        <section className="rounded-2xl border border-accent/40 bg-surface p-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold tracking-wide text-accent-bright uppercase">
                {activeStage.revealed ? 'Resultado' : 'Sorteando'}
              </p>
              <h2 className="truncate font-display text-base font-bold text-text">
                {activeStage.draw.title}
              </h2>
            </div>
            {activeStage.revealed && (
              <button
                type="button"
                onClick={() => setActiveStage(null)}
                className="text-xs text-text-muted hover:text-text"
              >
                Cerrar
              </button>
            )}
          </div>

          {activeStage.mode === 'roulette' ? (
            <RouletteWheel
              key={activeStage.draw.id}
              participants={activeStage.draw.participants}
              winnerId={activeStage.draw.winners[0]?.member_id ?? ''}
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
                {activeStage.draw.winners.length === 1
                  ? 'Ganador'
                  : 'Ganadores'}
              </p>
              <div className="animate-sum-reveal flex flex-wrap justify-center gap-2">
                {activeStage.draw.winners.map((winner) => (
                  <span
                    key={winner.member_id}
                    className="inline-flex items-center gap-2 rounded-xl border border-accent/50 bg-accent/15 px-3.5 py-2 font-display text-base font-bold text-text"
                  >
                    <MemberAvatar
                      name={winner.display_name}
                      seed={winner.member_id}
                      size="xs"
                      claimed={isMemberClaimed(winner.member_id)}
                    />
                    {winner.display_name}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => handleCopyForWhatsApp(activeStage.draw)}
                className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
              >
                {copiedDrawId === activeStage.draw.id
                  ? 'Copiado'
                  : 'Copiar para WhatsApp'}
              </button>
            </div>
          )}
        </section>
      )}

      <section className="rounded-2xl border border-border bg-surface p-4">
        <h2 className="mb-3 font-display text-sm font-bold text-text">
          Nuevo sorteo
        </h2>

        {orderedActiveMembers.length < 2 ? (
          <p className="rounded-xl border border-dashed border-border px-3 py-5 text-center text-xs text-text-muted">
            Se necesitan al menos 2 integrantes activos.
          </p>
        ) : (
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
                placeholder="Ej. ¿Quién compra el hielo?"
                className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
              />
            </div>

            {latestDraw && (
              <div className="rounded-xl border border-border bg-bg/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-text">
                      Excluir ganadores del último sorteo
                    </p>
                    {!canExcludePrevious && (
                      <p className="mt-0.5 text-[11px] text-text-muted">
                        Quedarían menos de 2 participantes.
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
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs tabular-nums text-text-muted">
                  Participantes ({effectiveSelectedIds.length}/
                  {orderedActiveMembers.length})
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
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg/70 px-3 py-2.5">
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

            <div className="rounded-xl border border-border bg-bg/70 p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-text">Modo ruleta</p>
                  {!canUseRoulette && (
                    <p className="mt-0.5 text-[11px] text-text-muted">
                      Disponible con 1 ganador y hasta 14 participantes.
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
            </div>

            <button
              type="submit"
              disabled={
                submitting ||
                drawsUnavailable ||
                effectiveSelectedIds.length < 2
              }
              className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Sorteando...' : 'Sortear'}
            </button>
          </form>
        )}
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
            {visibleHistoryDraws.map((draw) => (
              <li
                key={draw.id}
                className="rounded-2xl border border-border bg-surface p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold text-text">
                      {draw.title}
                    </p>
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
                  {draw.winners.map((winner) => (
                    <span
                      key={winner.member_id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-text"
                    >
                      <MemberAvatar
                        name={winner.display_name}
                        seed={winner.member_id}
                        size="xs"
                      />
                      {winner.display_name}
                    </span>
                  ))}
                </div>

                <p className="mt-2.5 text-[11px] text-text-muted">
                  Participantes ({draw.participants.length}):{' '}
                  {draw.participants.map((p) => p.display_name).join(', ')}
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
            ))}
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
