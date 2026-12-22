'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { formatTimestampDateTime } from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { Draw } from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FastReveal } from './FastReveal';
import { RouletteWheel } from './RouletteWheel';

type ActiveDrawStage = {
  draw: Draw;
  mode: 'roulette' | 'fast';
  revealed: boolean;
};

export function DrawsModule() {
  const {
    group,
    activeMembers,
    isAdmin,
    draws,
    drawsUnavailable,
    onDrawCreated,
    onDrawDeleted,
    setError,
  } = useGroupContext();

  // Orden consistente con Postgres (display_name, id)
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

  // Sincronizar selección si cambia la lista de integrantes activos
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
      // Si se vuelve a tildar un ganador del último sorteo, desactivar el switch de exclusión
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
    setActiveStage((prev) => (prev ? { ...prev, revealed: true } : prev));
  }, []);

  async function handleRunDraw(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Escribí un título para el sorteo (ej. ¿Quién compra el hielo?).');
      return;
    }

    if (effectiveSelectedIds.length < 2) {
      setFormError('Elegí al menos 2 participantes para sortear.');
      return;
    }

    if (clampedWinnerCount < 1 || clampedWinnerCount >= effectiveSelectedIds.length) {
      setFormError('La cantidad de ganadores tiene que ser menor a los participantes.');
      return;
    }

    try {
      setSubmitting(true);
      setFormError(null);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc('create_member_draw', {
        p_group_id: group.id,
        p_title: trimmedTitle,
        p_participant_ids: effectiveSelectedIds,
        p_winner_count: clampedWinnerCount,
        p_excluded_previous_draw_id:
          excludePrevious && latestDraw ? latestDraw.id : null,
      });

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
      `🎲 Sorteo en ${group.name}: ${draw.title}`,
      `${draw.winners.length === 1 ? '🏆 Ganador' : '🏆 Ganadores'}: ${winnersText}`,
      `👥 Participaron (${draw.participants.length}): ${participantsText}`,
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

  // Ocultar el sorteo recién creado del historial mientras la ruleta/reveal sigue girando
  const visibleHistoryDraws = useMemo(() => {
    if (activeStage && !activeStage.revealed) {
      return draws.filter((d) => d.id !== activeStage.draw.id);
    }
    return draws;
  }, [draws, activeStage]);

  return (
    <div className="space-y-6">
      {drawsUnavailable && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-100">
          Todavía falta correr la migración SQL{' '}
          <span className="font-mono font-semibold">
            supabase/004_draws_module.sql
          </span>{' '}
          en el SQL Editor de Supabase para habilitar los sorteos.
        </div>
      )}

      {/* Escenario activo de ruleta / reveal */}
      {activeStage && (
        <section className="rounded-2xl border border-emerald-500/35 bg-zinc-900 p-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-medium tracking-wide text-emerald-400 uppercase">
                {activeStage.revealed ? 'Resultado del sorteo' : 'Sorteando'}
              </p>
              <h2 className="truncate text-base font-semibold text-zinc-100">
                {activeStage.draw.title}
              </h2>
            </div>
            {activeStage.revealed && (
              <button
                type="button"
                onClick={() => setActiveStage(null)}
                className="text-xs text-zinc-400 hover:text-zinc-100"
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
            <div className="mt-4 space-y-3 border-t border-zinc-800 pt-4 text-center">
              <p className="text-xs text-zinc-400">
                {activeStage.draw.winners.length === 1
                  ? 'Le tocó a'
                  : 'Ganadores'}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {activeStage.draw.winners.map((winner) => (
                  <span
                    key={winner.member_id}
                    className="rounded-xl border border-emerald-400/50 bg-emerald-500/15 px-4 py-2 text-base font-bold text-emerald-200"
                  >
                    {winner.display_name}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => handleCopyForWhatsApp(activeStage.draw)}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-700"
              >
                {copiedDrawId === activeStage.draw.id
                  ? 'Copiado para WhatsApp ✓'
                  : 'Copiar para WhatsApp'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Formulario de nuevo sorteo */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4">
        <h2 className="mb-3 text-sm font-semibold text-zinc-100">
          Nuevo sorteo
        </h2>

        {orderedActiveMembers.length < 2 ? (
          <p className="rounded-xl border border-dashed border-zinc-800 px-3 py-5 text-center text-xs text-zinc-400">
            Necesitás al menos 2 integrantes activos en el grupo para armar un
            sorteo.
          </p>
        ) : (
          <form onSubmit={handleRunDraw} className="space-y-4">
            {formError && (
              <div className="rounded-xl border border-red-900/60 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
                {formError}
              </div>
            )}

            <div>
              <label
                htmlFor="draw-title"
                className="mb-1 block text-xs text-zinc-400"
              >
                ¿Qué sortean?
              </label>
              <input
                id="draw-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                placeholder="Ej. ¿Quién compra el hielo?"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
            </div>

            {latestDraw && (
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-zinc-200">
                      Excluir ganadores del último sorteo
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                      {canExcludePrevious
                        ? `Quita a ${latestDraw.winners.map((w) => w.display_name).join(', ')}`
                        : 'Quedarían menos de 2 participantes disponibles.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={excludePrevious}
                    disabled={!canExcludePrevious}
                    onClick={handleToggleExcludePrevious}
                    className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40 ${
                      excludePrevious ? 'bg-emerald-500' : 'bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                        excludePrevious ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs text-zinc-400">
                  Participantes ({effectiveSelectedIds.length}/
                  {orderedActiveMembers.length})
                </span>
                {effectiveSelectedIds.length < orderedActiveMembers.length && (
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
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
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-500 hover:border-zinc-700'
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
                      <span className="truncate">{member.display_name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2.5">
              <div>
                <p className="text-xs font-medium text-zinc-200">
                  Cantidad de ganadores
                </p>
                <p className="text-[11px] text-zinc-500">
                  Entre 1 y {maxWinners}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={clampedWinnerCount <= 1}
                  onClick={() =>
                    setWinnerCount(Math.max(1, clampedWinnerCount - 1))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-sm font-semibold text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  −
                </button>
                <span className="w-6 text-center text-sm font-bold tabular-nums text-zinc-100">
                  {clampedWinnerCount}
                </span>
                <button
                  type="button"
                  disabled={clampedWinnerCount >= maxWinners}
                  onClick={() =>
                    setWinnerCount(Math.min(maxWinners, clampedWinnerCount + 1))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-sm font-semibold text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-40"
                >
                  +
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-zinc-200">
                    Modo ruleta
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">
                    {canUseRoulette
                      ? 'Gira la ruleta y frena sobre el ganador real.'
                      : 'La ruleta se usa con 1 ganador y hasta 14 personas. Se va a mostrar revelación rápida.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={useRoulette}
                  disabled={!canUseRoulette}
                  onClick={() => setRoulettePreferred((prev) => !prev)}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40 ${
                    useRoulette ? 'bg-emerald-500' : 'bg-zinc-700'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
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
              className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Sorteando...' : 'Sortear ahora'}
            </button>
          </form>
        )}
      </section>

      {/* Historial de sorteos */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-200">Historial</h2>
          <span className="text-xs text-zinc-500">
            {visibleHistoryDraws.length}
          </span>
        </div>

        {visibleHistoryDraws.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-zinc-800 px-4 py-8 text-center text-xs text-zinc-500">
            Todavía no hicieron sorteos en este grupo.
          </p>
        ) : (
          <ul className="space-y-3">
            {visibleHistoryDraws.map((draw) => (
              <li
                key={draw.id}
                className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-zinc-100">
                      {draw.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      {formatTimestampDateTime(draw.created_at)} · Sorteó{' '}
                      {draw.created_by_name}
                    </p>
                  </div>

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setDrawToDelete(draw)}
                      className="shrink-0 text-[11px] font-medium text-zinc-500 transition hover:text-red-300"
                    >
                      Eliminar
                    </button>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {draw.winners.map((winner) => (
                    <span
                      key={winner.member_id}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200"
                    >
                      🏆 {winner.display_name}
                    </span>
                  ))}
                </div>

                <p className="mt-2.5 text-[11px] text-zinc-500">
                  Participaron ({draw.participants.length}):{' '}
                  {draw.participants.map((p) => p.display_name).join(', ')}
                </p>

                <button
                  type="button"
                  onClick={() => handleCopyForWhatsApp(draw)}
                  className="mt-3 w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                >
                  {copiedDrawId === draw.id
                    ? 'Copiado para WhatsApp ✓'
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
            ? `¿Seguro que querés eliminar el sorteo "${drawToDelete.title}" (${
                drawToDelete.winners.length === 1 ? 'ganó ' : 'ganaron '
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
