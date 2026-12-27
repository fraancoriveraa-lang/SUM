'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatEventDateRange,
  formatTimestampDate,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GroupEvent,
  Member,
  SecretSanta,
  SecretSantaAssignmentResult,
  SecretSantaHint,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { CreateSecretSantaModal } from './CreateSecretSantaModal';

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

type SecretSantaGameCardProps = {
  game: SecretSanta;
  groupId: string;
  groupName: string;
  isAdmin: boolean;
  mySeatId: string | null;
  memberById: Map<string, Member>;
  linkedEvent: GroupEvent | null;
  hintsByMemberId: Map<string, SecretSantaHint>;
  featured: boolean;
  onHintSaved: (
    secretSantaId: string,
    memberId: string,
    hint: SecretSantaHint | null
  ) => void;
  onRequestDelete: (game: SecretSanta) => void;
};

function SecretSantaGameCard({
  game,
  groupId,
  groupName,
  isAdmin,
  mySeatId,
  memberById,
  linkedEvent,
  hintsByMemberId,
  featured,
  onHintSaved,
  onRequestDelete,
}: SecretSantaGameCardProps) {
  const [expanded, setExpanded] = useState(featured);

  const isParticipant = useMemo(
    () =>
      mySeatId !== null &&
      game.participants.some((p) => p.member_id === mySeatId),
    [game.participants, mySeatId]
  );

  const [revealed, setRevealed] = useState(false);
  const [loadingAssignment, setLoadingAssignment] = useState(false);
  const [assignment, setAssignment] =
    useState<SecretSantaAssignmentResult | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);

  const savedMyHint = mySeatId
    ? (hintsByMemberId.get(mySeatId)?.hint_text ?? '')
    : '';
  const [hintDraft, setHintDraft] = useState(savedMyHint);
  const [savingHint, setSavingHint] = useState(false);
  const [hintFeedback, setHintFeedback] = useState<string | null>(null);
  const [hintError, setHintError] = useState<string | null>(null);

  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);

  useEffect(() => {
    setHintDraft(savedMyHint);
  }, [savedMyHint]);

  const eventDateLabel = linkedEvent
    ? formatEventDateRange(linkedEvent.event_date, linkedEvent.end_date)
    : null;

  function isMemberClaimed(memberId: string): boolean {
    const found = memberById.get(memberId);
    return found ? found.user_id !== null : true;
  }

  async function handleReveal() {
    if (!supabase) return;
    try {
      setLoadingAssignment(true);
      setAssignmentError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'get_my_secret_santa_assignment',
        {
          p_secret_santa_id: game.id,
        }
      );

      if (rpcError) throw rpcError;

      setAssignment((data as SecretSantaAssignmentResult | null) ?? null);
      setRevealed(true);
    } catch (err) {
      setAssignmentError(
        getErrorMessage(err, 'No se pudo cargar tu resultado.')
      );
    } finally {
      setLoadingAssignment(false);
    }
  }

  async function handleSaveHint() {
    if (!supabase || !mySeatId) return;
    const trimmed = hintDraft.trim();
    if (trimmed.length > 280) {
      setHintError('Máximo 280 caracteres.');
      return;
    }

    try {
      setSavingHint(true);
      setHintError(null);
      setHintFeedback(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'upsert_secret_santa_hint',
        {
          p_secret_santa_id: game.id,
          p_hint_text: trimmed,
        }
      );

      if (rpcError) throw rpcError;

      const saved = (data as SecretSantaHint | null) ?? null;
      onHintSaved(game.id, mySeatId, saved);
      setHintFeedback(saved ? 'Guardada' : 'Pista borrada');
      setTimeout(() => {
        setHintFeedback(null);
      }, 2000);
    } catch (err) {
      setHintError(getErrorMessage(err, 'No se pudo guardar la pista.'));
    } finally {
      setSavingHint(false);
    }
  }

  async function handleCopyWhatsApp() {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    const link = origin
      ? `${origin}/g/${groupId}/amigo-invisible`
      : `/g/${groupId}/amigo-invisible`;

    const metaParts: string[] = [];
    if (game.budget_label) metaParts.push(`Presupuesto: ${game.budget_label}`);
    if (linkedEvent) {
      metaParts.push(
        eventDateLabel
          ? `${linkedEvent.title} (${eventDateLabel})`
          : linkedEvent.title
      );
    }

    const lines = [
      `Amigo Invisible en ${groupName}: ${game.title}`,
      ...(metaParts.length > 0 ? [metaParts.join(' · ')] : []),
      'Entra al link para ver quién te tocó y cargar tu pista.',
      link,
    ];

    const ok = await copyText(lines.join('\n'));
    if (ok) {
      setCopiedWhatsApp(true);
      setTimeout(() => {
        setCopiedWhatsApp(false);
      }, 2000);
    }
  }

  // Pista actualizada del destinatario (sincronizada con la lista pública)
  const revealedHintText = assignment
    ? (hintsByMemberId.get(assignment.receiver_member_id)?.hint_text ??
      assignment.hint_text)
    : null;

  const isDirtyHint = hintDraft.trim() !== savedMyHint.trim();

  const headerContent = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <h3
          className={
            featured
              ? 'truncate font-display text-lg font-bold text-text'
              : 'truncate font-display text-sm font-semibold text-text'
          }
        >
          {game.title}
        </h3>
        {game.budget_label && (
          <span className="shrink-0 rounded-md border border-border bg-surface-elevated px-2 py-0.5 text-[11px] font-medium text-text">
            {game.budget_label}
          </span>
        )}
      </div>

      <p className="mt-0.5 text-xs tabular-nums text-text-muted">
        {game.participants.length} participantes
        {linkedEvent && (
          <>
            {' · '}
            <Link
              href={`/g/${groupId}/eventos/${linkedEvent.id}`}
              onClick={(e) => e.stopPropagation()}
              className="underline decoration-border underline-offset-2 transition hover:text-text"
            >
              {linkedEvent.title}
              {eventDateLabel ? ` (${eventDateLabel})` : ''}
            </Link>
          </>
        )}
        {!linkedEvent && <> · {formatTimestampDate(game.created_at)}</>}
      </p>
    </div>
  );

  const bodyContent = (
    <div className="space-y-4">
      {/* Tarjeta "Tu resultado" */}
      <div className="rounded-xl border border-border bg-bg/75 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
            Tu resultado
          </p>
          {isParticipant && revealed && (
            <button
              type="button"
              onClick={() => setRevealed(false)}
              className="text-xs font-medium text-text-muted transition hover:text-text"
            >
              Ocultar
            </button>
          )}
        </div>

        {!isParticipant ? (
          <p className="mt-2 text-xs text-text-muted">
            No participás en este juego.
          </p>
        ) : !revealed ? (
          <div className="mt-2.5 flex items-center justify-between gap-3">
            <p className="text-xs text-text-muted">Oculto</p>
            <button
              type="button"
              disabled={loadingAssignment}
              onClick={handleReveal}
              className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
            >
              {loadingAssignment ? 'Cargando...' : 'Revelar'}
            </button>
          </div>
        ) : assignment ? (
          <div className="mt-3 space-y-2.5">
            <p className="text-xs text-text-muted">Te tocó</p>
            <div className="flex items-center gap-2.5 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2.5">
              <MemberAvatar
                name={assignment.receiver_name}
                seed={assignment.receiver_member_id}
                size="sm"
                claimed={isMemberClaimed(assignment.receiver_member_id)}
              />
              <span className="truncate font-display text-base font-bold text-text">
                {assignment.receiver_name}
              </span>
            </div>
            <div className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs">
              <p className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                Pista
              </p>
              <p
                className={`mt-0.5 whitespace-pre-wrap ${
                  revealedHintText ? 'text-text' : 'text-text-muted'
                }`}
              >
                {revealedHintText || 'Sin pista todavía.'}
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-text-muted">
            No participás en este juego.
          </p>
        )}

        {assignmentError && (
          <p className="mt-2 text-xs text-accent-bright">{assignmentError}</p>
        )}
      </div>

      {/* Mi pista / Wishlist */}
      {isParticipant && (
        <div className="rounded-xl border border-border bg-bg/60 p-3.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label
              htmlFor={`ss-hint-${game.id}`}
              className="text-[11px] font-semibold tracking-wide text-text-muted uppercase"
            >
              Mi pista
            </label>
            <span className="text-[11px] tabular-nums text-text-muted">
              {hintDraft.length}/280
            </span>
          </div>

          <textarea
            id={`ss-hint-${game.id}`}
            rows={2}
            maxLength={280}
            value={hintDraft}
            onChange={(e) => {
              setHintDraft(e.target.value);
              if (hintError) setHintError(null);
            }}
            placeholder="Ej. talle M, color favorito, qué evitar"
            className="w-full resize-none rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
          />

          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              {hintError && (
                <p className="text-[11px] text-accent-bright">{hintError}</p>
              )}
              {hintFeedback && (
                <p className="text-[11px] text-positive">{hintFeedback}</p>
              )}
            </div>
            <button
              type="button"
              disabled={savingHint || !isDirtyHint}
              onClick={handleSaveHint}
              className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3.5 py-1.5 text-xs font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-40"
            >
              {savingHint ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </div>
      )}

      {/* Pistas del grupo (pública) */}
      <div>
        <p className="mb-2 text-[11px] font-semibold tracking-wide text-text-muted uppercase">
          Pistas del grupo
        </p>
        <ul className="space-y-1.5">
          {game.participants.map((participant) => {
            const hint = hintsByMemberId.get(participant.member_id);
            const isMe = mySeatId === participant.member_id;

            return (
              <li
                key={participant.member_id}
                className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-bg/50 px-3 py-2.5"
              >
                <MemberAvatar
                  name={participant.display_name}
                  seed={participant.member_id}
                  size="xs"
                  claimed={isMemberClaimed(participant.member_id)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-xs font-semibold text-text">
                      {participant.display_name}
                    </p>
                    {isMe && (
                      <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                        Tú
                      </span>
                    )}
                  </div>
                  <p
                    className={`mt-0.5 text-xs whitespace-pre-wrap ${
                      hint?.hint_text ? 'text-text/90' : 'text-text-muted'
                    }`}
                  >
                    {hint?.hint_text || 'Sin pista todavía'}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Acciones */}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={handleCopyWhatsApp}
          className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
        >
          {copiedWhatsApp ? 'Copiado' : 'Copiar para WhatsApp'}
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => onRequestDelete(game)}
            className="rounded-xl border border-border bg-transparent px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
          >
            Eliminar
          </button>
        )}
      </div>
    </div>
  );

  if (featured) {
    return (
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="mb-4 flex items-start justify-between gap-3">
          {headerContent}
        </div>
        {bodyContent}
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface/80">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-surface-elevated/40"
      >
        {headerContent}
        <ChevronIcon open={expanded} />
      </button>

      {expanded && (
        <div className="border-t border-border px-4 py-4">{bodyContent}</div>
      )}
    </section>
  );
}

export function SecretSantaModule({
  initialEventId = null,
  initialOpenCreate = false,
}: {
  initialEventId?: string | null;
  initialOpenCreate?: boolean;
} = {}) {
  const {
    group,
    members,
    activeMembers,
    mySeat,
    isAdmin,
    events,
    secretSantas,
    secretSantaHints,
    secretSantasUnavailable,
    onSecretSantaCreated,
    onSecretSantaDeleted,
    onSecretSantaHintSaved,
    setError,
  } = useGroupContext();

  const [createModalOpen, setCreateModalOpen] = useState(
    () => initialOpenCreate && !secretSantasUnavailable
  );
  const [modalDefaultEventId, setModalDefaultEventId] = useState<string | null>(
    () => (initialOpenCreate ? initialEventId : null)
  );
  const autoOpenedCreateRef = useRef(initialOpenCreate);
  const [gameToDelete, setGameToDelete] = useState<SecretSanta | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (
      initialOpenCreate &&
      !secretSantasUnavailable &&
      !autoOpenedCreateRef.current
    ) {
      autoOpenedCreateRef.current = true;
      setModalDefaultEventId(initialEventId);
      setCreateModalOpen(true);
    }
  }, [initialOpenCreate, initialEventId, secretSantasUnavailable]);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const eventById = useMemo(() => {
    const map = new Map<string, GroupEvent>();
    for (const ev of events) {
      map.set(ev.id, ev);
    }
    return map;
  }, [events]);

  const hintsByGameId = useMemo(() => {
    const outer = new Map<string, Map<string, SecretSantaHint>>();
    for (const hint of secretSantaHints) {
      let inner = outer.get(hint.secret_santa_id);
      if (!inner) {
        inner = new Map<string, SecretSantaHint>();
        outer.set(hint.secret_santa_id, inner);
      }
      inner.set(hint.member_id, hint);
    }
    return outer;
  }, [secretSantaHints]);

  const latestGame = secretSantas[0] ?? null;

  const { featuredGame, otherGames } = useMemo(() => {
    if (secretSantas.length === 0) {
      return { featuredGame: null as SecretSanta | null, otherGames: [] as SecretSanta[] };
    }
    if (initialEventId && !initialOpenCreate) {
      const matched = secretSantas.find((g) => g.event_id === initialEventId);
      if (matched) {
        return {
          featuredGame: matched,
          otherGames: secretSantas.filter((g) => g.id !== matched.id),
        };
      }
    }
    return {
      featuredGame: secretSantas[0],
      otherGames: secretSantas.slice(1),
    };
  }, [secretSantas, initialEventId, initialOpenCreate]);

  async function handleConfirmDelete() {
    if (!supabase || !gameToDelete) return;
    const targetId = gameToDelete.id;

    try {
      setDeleting(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_secret_santa', {
        p_secret_santa_id: targetId,
      });

      if (rpcError) throw rpcError;

      setGameToDelete(null);
      onSecretSantaDeleted(targetId);
    } catch (err) {
      setGameToDelete(null);
      setError(
        getErrorMessage(err, 'No se pudo eliminar el Amigo Invisible.')
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      {secretSantasUnavailable && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-text">
          Falta ejecutar{' '}
          <span className="font-mono font-semibold">
            supabase/008_secret_santa.sql
          </span>{' '}
          en Supabase.
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="font-display text-sm font-bold text-text-muted">
          Amigo Invisible
        </p>
        <button
          type="button"
          disabled={secretSantasUnavailable}
          onClick={() => {
            setError(null);
            setModalDefaultEventId(null);
            setCreateModalOpen(true);
          }}
          className="rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
        >
          + Nuevo amigo invisible
        </button>
      </div>

      {featuredGame === null ? (
        <section className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm text-text-muted">Sin juegos todavía.</p>
        </section>
      ) : (
        <div className="space-y-5">
          <SecretSantaGameCard
            key={featuredGame.id}
            game={featuredGame}
            groupId={group.id}
            groupName={group.name}
            isAdmin={isAdmin}
            mySeatId={mySeat?.id ?? null}
            memberById={memberById}
            linkedEvent={
              featuredGame.event_id
                ? (eventById.get(featuredGame.event_id) ?? null)
                : null
            }
            hintsByMemberId={hintsByGameId.get(featuredGame.id) ?? new Map()}
            featured
            onHintSaved={onSecretSantaHintSaved}
            onRequestDelete={(game) => {
              setError(null);
              setGameToDelete(game);
            }}
          />

          {otherGames.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xs font-bold tracking-wide text-text-muted uppercase">
                  Anteriores
                </h2>
                <span className="text-xs tabular-nums text-text-muted">
                  {otherGames.length}
                </span>
              </div>

              <div className="space-y-2.5">
                {otherGames.map((game) => (
                  <SecretSantaGameCard
                    key={game.id}
                    game={game}
                    groupId={group.id}
                    groupName={group.name}
                    isAdmin={isAdmin}
                    mySeatId={mySeat?.id ?? null}
                    memberById={memberById}
                    linkedEvent={
                      game.event_id
                        ? (eventById.get(game.event_id) ?? null)
                        : null
                    }
                    hintsByMemberId={hintsByGameId.get(game.id) ?? new Map()}
                    featured={false}
                    onHintSaved={onSecretSantaHintSaved}
                    onRequestDelete={(target) => {
                      setError(null);
                      setGameToDelete(target);
                    }}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <CreateSecretSantaModal
        open={createModalOpen}
        groupId={group.id}
        activeMembers={activeMembers}
        events={events}
        defaultEventId={modalDefaultEventId}
        latestGame={latestGame}
        onCreated={(created) => {
          setCreateModalOpen(false);
          setModalDefaultEventId(null);
          onSecretSantaCreated(created);
        }}
        onClose={() => {
          setCreateModalOpen(false);
          setModalDefaultEventId(null);
        }}
      />

      <ConfirmDialog
        open={gameToDelete !== null}
        title="Eliminar amigo invisible"
        description={
          gameToDelete
            ? `¿Seguro que quieres eliminar "${gameToDelete.title}"? Se borrarán las asignaciones y pistas de este juego.`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setGameToDelete(null)}
      />
    </div>
  );
}
