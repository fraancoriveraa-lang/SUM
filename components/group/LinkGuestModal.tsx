'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getGameFormatLabel } from '../../lib/games';
import { normalizePersonKey } from '../../lib/guests';
import {
  formatEventDateRange,
  formatShortDate,
  formatTimestampDate,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  LinkGuestPreview,
  LinkGuestResult,
  Member,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type LinkGuestModalProps = {
  open: boolean;
  groupId: string;
  guestName: string;
  activeMembers: Member[];
  onLinked: (result: LinkGuestResult) => Promise<void> | void;
  onClose: () => void;
};

function getAlternateMatchedLabel(
  matchedNames: string[],
  guestName: string
): string | null {
  const base = guestName.trim();
  const others = matchedNames.filter((n) => n.trim() && n.trim() !== base);
  if (others.length === 0) return null;
  return others.join(', ');
}

export function LinkGuestModal({
  open,
  groupId,
  guestName,
  activeMembers,
  onLinked,
  onClose,
}: LinkGuestModalProps) {
  const [mounted, setMounted] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [preview, setPreview] = useState<LinkGuestPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  const guestKey = useMemo(() => normalizePersonKey(guestName), [guestName]);

  const sortedMembers = useMemo(() => {
    return [...activeMembers].sort((a, b) => {
      const aMatch = normalizePersonKey(a.display_name) === guestKey ? 0 : 1;
      const bMatch = normalizePersonKey(b.display_name) === guestKey ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return (
        a.display_name
          .toLowerCase()
          .localeCompare(b.display_name.toLowerCase()) ||
        a.display_name.localeCompare(b.display_name)
      );
    });
  }, [activeMembers, guestKey]);

  const exactMatchMember = useMemo(
    () =>
      sortedMembers.find(
        (m) => normalizePersonKey(m.display_name) === guestKey
      ) ?? null,
    [sortedMembers, guestKey]
  );

  // Al abrir el modal, preseleccionar si algún integrante coincide por nombre
  useEffect(() => {
    if (!open) return;
    setSelectedMemberId(exactMatchMember?.id ?? '');
    setPreview(null);
    setPreviewError(null);
    setSubmitting(false);
  }, [open, guestName, exactMatchMember?.id]);

  // Bloqueo de Escape mientras submitting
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

  const loadPreview = useCallback(
    async (memberId: string) => {
      if (!supabase || !groupId || !guestName.trim() || !memberId) {
        setPreview(null);
        return;
      }

      const seq = ++requestSeqRef.current;
      try {
        setLoadingPreview(true);
        setPreviewError(null);

        await ensureAnonymousSession();
        if (seq !== requestSeqRef.current) return;

        const { data, error: rpcError } = await supabase.rpc(
          'preview_link_guest_to_member',
          {
            p_group_id: groupId,
            p_guest_name: guestName.trim(),
            p_member_id: memberId,
          }
        );

        if (seq !== requestSeqRef.current) return;
        if (rpcError) throw rpcError;

        setPreview(data as LinkGuestPreview);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setPreview(null);
        setPreviewError(
          getErrorMessage(err, 'No se pudo cargar la vista previa.')
        );
      } finally {
        if (seq === requestSeqRef.current) {
          setLoadingPreview(false);
        }
      }
    },
    [groupId, guestName]
  );

  useEffect(() => {
    if (!open || !selectedMemberId) {
      setPreview(null);
      setPreviewError(null);
      setLoadingPreview(false);
      return;
    }
    loadPreview(selectedMemberId);
  }, [open, selectedMemberId, loadPreview]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  async function handleConfirm() {
    if (!supabase || !selectedMemberId || !preview) return;
    if (preview.summary.update_total <= 0) return;

    try {
      setSubmitting(true);
      setPreviewError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'link_guest_to_member',
        {
          p_group_id: groupId,
          p_guest_name: guestName.trim(),
          p_member_id: selectedMemberId,
          p_expected_update_total: preview.summary.update_total,
        }
      );

      if (rpcError) throw rpcError;

      await onLinked(data as LinkGuestResult);
    } catch (err) {
      const message = getErrorMessage(
        err,
        'No se pudo vincular el invitado.'
      );
      setPreviewError(message);
      // Si cambió la cantidad de registros, refrescar la vista previa automáticamente
      if (message.toLowerCase().includes('cambiaron')) {
        loadPreview(selectedMemberId);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const updateTotal = preview?.summary.update_total ?? 0;
  const skippedTotal = preview?.summary.skipped_total ?? 0;
  const hasAnyRows =
    (preview?.tournaments.length ?? 0) +
      (preview?.matches.length ?? 0) +
      (preview?.draws.length ?? 0) >
    0;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="link-guest-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <section className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
        {/* 1. Encabezado */}
        <div className="mb-4 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              id="link-guest-modal-title"
              className="font-display text-base font-bold text-text"
            >
              Vincular invitado
            </h2>
            <p className="mt-0.5 truncate text-xs text-text-muted">
              &ldquo;{guestName}&rdquo;
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

        {/* 2. Selector de integrante activo */}
        <div className="mb-4">
          <p className="mb-1.5 text-xs text-text-muted">Integrante destino</p>

          {sortedMembers.length === 0 ? (
            <p className="rounded-xl border border-border bg-bg/50 px-3 py-3 text-xs text-text-muted">
              No hay integrantes activos disponibles.
            </p>
          ) : (
            <div className="max-h-40 divide-y divide-border/70 overflow-y-auto rounded-xl border border-border bg-bg/60">
              {sortedMembers.map((member) => {
                const selected = member.id === selectedMemberId;
                const isExactMatch = exactMatchMember?.id === member.id;
                return (
                  <button
                    key={member.id}
                    type="button"
                    disabled={submitting}
                    onClick={() => setSelectedMemberId(member.id)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition disabled:opacity-60 ${
                      selected
                        ? 'bg-surface-elevated text-text'
                        : 'text-text-muted hover:bg-surface-elevated/50 hover:text-text'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MemberAvatar
                        name={member.display_name}
                        seed={member.id}
                        size="xs"
                        claimed={member.user_id !== null}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-text">
                          {member.display_name}
                        </p>
                        {isExactMatch && (
                          <p className="text-[10px] text-accent-bright">
                            Coincide por nombre
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                        selected
                          ? 'border-accent-bright bg-accent/15 text-accent-bright'
                          : 'border-border'
                      }`}
                    >
                      {selected ? '✓' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 3. Vista previa */}
        {previewError && (
          <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
            {previewError}
          </div>
        )}

        {selectedMemberId && (
          <div className="mb-4 space-y-3">
            {loadingPreview ? (
              <p className="rounded-xl border border-border bg-bg/50 px-3.5 py-5 text-center text-xs text-text-muted">
                Cargando vista previa...
              </p>
            ) : preview ? (
              !hasAnyRows ? (
                <p className="rounded-xl border border-dashed border-border px-3.5 py-5 text-center text-xs text-text-muted">
                  No hay registros pendientes para este invitado.
                </p>
              ) : (
                <>
                  {/* Resumen compacto */}
                  <p className="text-xs tabular-nums text-text">
                    <strong className="font-semibold">
                      {updateTotal === 1
                        ? 'Se vinculará 1 registro'
                        : `Se vincularán ${updateTotal} registros`}
                    </strong>
                    {skippedTotal > 0 && (
                      <span className="text-text-muted">
                        {' '}
                        · {skippedTotal}{' '}
                        {skippedTotal === 1
                          ? 'omitido por duplicado'
                          : 'omitidos por duplicado'}
                      </span>
                    )}
                  </p>

                  {/* Torneos */}
                  {preview.tournaments.length > 0 && (
                    <div>
                      <p className="mb-1 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                        Torneos ({preview.tournaments.length})
                      </p>
                      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                        {preview.tournaments.map((item) => {
                          const skipped = item.action === 'skip';
                          const altName = getAlternateMatchedLabel(
                            item.matched_names,
                            guestName
                          );
                          const dateStr = formatEventDateRange(
                            item.played_at,
                            null
                          );
                          const skipText =
                            item.skip_reason === 'already_in_same_team'
                              ? 'Ya está en el mismo equipo'
                              : 'Ya participa en este torneo';

                          return (
                            <li
                              key={item.id}
                              className={`px-3 py-2.5 text-xs ${
                                skipped ? 'opacity-65' : ''
                              }`}
                            >
                              <div className="flex items-baseline justify-between gap-2">
                                <p className="truncate font-semibold text-text">
                                  {item.name}
                                </p>
                                {skipped ? (
                                  <span className="shrink-0 text-[10px] font-medium text-text-muted">
                                    Omitido
                                  </span>
                                ) : item.is_champion ? (
                                  <span className="shrink-0 text-[10px] font-semibold text-accent-bright">
                                    Campeón
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 truncate text-[11px] tabular-nums text-text-muted">
                                {item.game_name}
                                {dateStr ? ` · ${dateStr}` : ''}
                                {altName ? ` · como "${altName}"` : ''}
                              </p>
                              {skipped && (
                                <p className="mt-0.5 text-[11px] text-text-muted">
                                  {skipText}
                                </p>
                              )}
                              {!skipped && item.warn_multiple_teams && (
                                <p className="mt-0.5 text-[11px] text-negative">
                                  También está en otro equipo
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Partidas */}
                  {preview.matches.length > 0 && (
                    <div>
                      <p className="mb-1 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                        Partidas ({preview.matches.length})
                      </p>
                      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                        {preview.matches.map((item) => {
                          const skipped = item.action === 'skip';
                          const altName = getAlternateMatchedLabel(
                            item.matched_names,
                            guestName
                          );

                          return (
                            <li
                              key={item.id}
                              className={`px-3 py-2.5 text-xs ${
                                skipped ? 'opacity-65' : ''
                              }`}
                            >
                              <div className="flex items-baseline justify-between gap-2">
                                <p className="truncate font-semibold text-text">
                                  {item.game_name}
                                </p>
                                {skipped && (
                                  <span className="shrink-0 text-[10px] font-medium text-text-muted">
                                    Omitido
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-[11px] tabular-nums text-text-muted">
                                {getGameFormatLabel(item.format)} ·{' '}
                                {formatShortDate(item.played_at)}
                                {altName ? ` · como "${altName}"` : ''}
                              </p>
                              {skipped && (
                                <p className="mt-0.5 text-[11px] text-text-muted">
                                  Ya jugó en esta partida
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Sorteos */}
                  {preview.draws.length > 0 && (
                    <div>
                      <p className="mb-1 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                        Sorteos ({preview.draws.length})
                      </p>
                      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                        {preview.draws.map((item) => {
                          const skipped = item.action === 'skip';
                          const altName = getAlternateMatchedLabel(
                            item.matched_names,
                            guestName
                          );

                          return (
                            <li
                              key={item.id}
                              className={`px-3 py-2.5 text-xs ${
                                skipped ? 'opacity-65' : ''
                              }`}
                            >
                              <div className="flex items-baseline justify-between gap-2">
                                <p className="truncate font-semibold text-text">
                                  {item.title}
                                </p>
                                {skipped ? (
                                  <span className="shrink-0 text-[10px] font-medium text-text-muted">
                                    Omitido
                                  </span>
                                ) : item.is_winner ? (
                                  <span className="shrink-0 text-[10px] font-semibold text-accent-bright">
                                    Ganador
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 truncate text-[11px] tabular-nums text-text-muted">
                                {formatTimestampDate(item.created_at)}
                                {altName ? ` · como "${altName}"` : ''}
                              </p>
                              {skipped && (
                                <p className="mt-0.5 text-[11px] text-text-muted">
                                  Ya participó en este sorteo
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {updateTotal > 0 && (
                    <p className="text-[11px] text-text-muted">
                      Revisá la lista antes de confirmar. Esta acción no se
                      deshace.
                    </p>
                  )}
                </>
              )
            ) : null}
          </div>
        )}

        {/* 4. Acciones */}
        <div className="flex gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={
              !selectedMemberId ||
              loadingPreview ||
              updateTotal <= 0 ||
              submitting
            }
            onClick={handleConfirm}
            className="flex-[1.5] rounded-xl bg-accent px-3.5 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting
              ? 'Vinculando...'
              : `Confirmar vinculación (${updateTotal})`}
          </button>
        </div>
      </section>
    </div>,
    document.body
  );
}
