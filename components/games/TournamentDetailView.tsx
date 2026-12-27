'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  formatEntrantName,
  getRoundLabel,
  getTournamentChampionName,
} from '../../lib/games';
import {
  formatEventDateRange,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GroupEvent,
  Member,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';

type BracketViewMode = 'rounds' | 'tree';

export function TournamentDetailView({
  tournamentId,
}: {
  tournamentId: string;
}) {
  const router = useRouter();
  const {
    group,
    members,
    isAdmin,
    events,
    eventsUnavailable,
    tournaments,
    tournamentMatches,
    onTournamentUpdated,
    onTournamentDeleted,
    reload,
    setError,
  } = useGroupContext();

  const [mounted, setMounted] = useState(false);
  const [viewMode, setViewMode] = useState<BracketViewMode>('rounds');
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);

  // Modal de reporte de cruce
  const [reportingMatch, setReportingMatch] = useState<TournamentMatch | null>(
    null
  );
  const [pickedWinnerId, setPickedWinnerId] = useState<string>('');
  const [scoreA, setScoreA] = useState('');
  const [scoreB, setScoreB] = useState('');
  const [savingMatch, setSavingMatch] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);

  // Modal de editar metadata
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [metaName, setMetaName] = useState('');
  const [metaGame, setMetaGame] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [metaEventId, setMetaEventId] = useState('');
  const [metaNote, setMetaNote] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  // Eliminar torneo
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const tournament = useMemo(
    () => tournaments.find((t) => t.id === tournamentId) ?? null,
    [tournaments, tournamentId]
  );

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const orderedEvents = useMemo(() => sortEventsByPriority(events), [events]);

  const linkedEvent = useMemo<GroupEvent | null>(() => {
    if (!tournament?.event_id) return null;
    return events.find((ev) => ev.id === tournament.event_id) ?? null;
  }, [tournament, events]);

  const entrantById = useMemo(() => {
    const map = new Map<string, TournamentEntrant>();
    if (tournament) {
      for (const e of tournament.entrants) {
        map.set(e.id, e);
      }
    }
    return map;
  }, [tournament]);

  const matches = useMemo(
    () =>
      tournamentMatches
        .filter((m) => m.tournament_id === tournamentId)
        .sort((a, b) => a.round - b.round || a.match_index - b.match_index),
    [tournamentMatches, tournamentId]
  );

  const totalRounds = tournament?.total_rounds ?? 1;

  const matchesByRound = useMemo(() => {
    const map = new Map<number, TournamentMatch[]>();
    for (let r = 1; r <= totalRounds; r++) {
      map.set(r, []);
    }
    for (const m of matches) {
      const list = map.get(m.round) ?? [];
      list.push(m);
      map.set(m.round, list);
    }
    return map;
  }, [matches, totalRounds]);

  // Seleccionar inicialmente la primera ronda con algún cruce pendiente (o Final si terminó)
  useEffect(() => {
    if (!tournament || tournament.mode !== 'bracket') return;
    if (tournament.status === 'completed') {
      setSelectedRound(totalRounds);
      return;
    }
    for (let r = 1; r <= totalRounds; r++) {
      const list = matchesByRound.get(r) ?? [];
      if (list.some((m) => m.status === 'pending')) {
        setSelectedRound(r);
        return;
      }
    }
    setSelectedRound(1);
  }, [tournament?.id, tournament?.mode, tournament?.status, totalRounds, matchesByRound, tournament]);

  useEffect(() => {
    if (!reportingMatch && !editMetaOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (reportingMatch && !savingMatch) {
        setReportingMatch(null);
      } else if (editMetaOpen && !savingMeta) {
        setEditMetaOpen(false);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [reportingMatch, savingMatch, editMetaOpen, savingMeta]);

  const basePath = `/g/${group.id}`;
  const gamesPath = `${basePath}/juegos`;

  if (!tournament) {
    return (
      <div className="space-y-4 pb-8">
        <Link
          href={gamesPath}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted transition hover:text-text"
        >
          <span aria-hidden="true">←</span>
          Juegos
        </Link>

        <section className="rounded-2xl border border-border bg-surface p-6 text-center">
          <p className="text-sm font-medium text-text">
            No se encontró este torneo.
          </p>
          <Link
            href={gamesPath}
            className="mt-4 inline-flex rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-semibold text-text"
          >
            ← Juegos
          </Link>
        </section>
      </div>
    );
  }

  const championName = getTournamentChampionName(tournament, memberById);
  const championEntrant = tournament.champion_entrant_id
    ? (entrantById.get(tournament.champion_entrant_id) ?? null)
    : null;
  const dateLabel = formatEventDateRange(tournament.played_at, null);

  function openReportModal(match: TournamentMatch) {
    if (match.status === 'bye' || match.is_bye) return;
    if (!match.entrant_a_id || !match.entrant_b_id) return;
    setMatchError(null);
    setReportingMatch(match);
    setPickedWinnerId(match.winner_entrant_id ?? '');
    setScoreA(match.score_a ?? '');
    setScoreB(match.score_b ?? '');
  }

  async function handleSaveMatchResult(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !reportingMatch) return;
    if (!pickedWinnerId) {
      setMatchError('Elige quién ganó este cruce.');
      return;
    }

    try {
      setSavingMatch(true);
      setMatchError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'report_tournament_match',
        {
          p_match_id: reportingMatch.id,
          p_winner_entrant_id: pickedWinnerId,
          p_score_a: scoreA.trim() || null,
          p_score_b: scoreB.trim() || null,
        }
      );

      if (rpcError) throw rpcError;

      setReportingMatch(null);
      await reload();
    } catch (err) {
      setMatchError(getErrorMessage(err, 'No se pudo guardar el resultado.'));
    } finally {
      setSavingMatch(false);
    }
  }

  async function handleUndoMatchResult() {
    if (!supabase || !reportingMatch) return;
    try {
      setSavingMatch(true);
      setMatchError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'report_tournament_match',
        {
          p_match_id: reportingMatch.id,
          p_winner_entrant_id: null,
          p_score_a: null,
          p_score_b: null,
        }
      );

      if (rpcError) throw rpcError;

      setReportingMatch(null);
      await reload();
    } catch (err) {
      setMatchError(getErrorMessage(err, 'No se pudo deshacer el resultado.'));
    } finally {
      setSavingMatch(false);
    }
  }

  function openEditMeta() {
    if (!tournament) return;
    setMetaName(tournament.name);
    setMetaGame(tournament.game_name);
    setMetaDate(tournament.played_at);
    setMetaEventId(tournament.event_id ?? '');
    setMetaNote(tournament.note ?? '');
    setMetaError(null);
    setEditMetaOpen(true);
  }

  async function handleSaveMeta(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !tournament) return;
    const trimmedName = metaName.trim();
    const trimmedGame = metaGame.trim();
    if (!trimmedName) {
      setMetaError('Escribe un nombre para el torneo.');
      return;
    }
    if (!trimmedGame) {
      setMetaError('Escribe el nombre del juego.');
      return;
    }

    try {
      setSavingMeta(true);
      setMetaError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'update_tournament_meta',
        {
          p_tournament_id: tournament.id,
          p_name: trimmedName,
          p_game_name: trimmedGame,
          p_played_at: metaDate || tournament.played_at,
          p_note: metaNote.trim() || null,
          p_event_id: metaEventId || null,
        }
      );

      if (rpcError) throw rpcError;

      onTournamentUpdated(data as Tournament);
      setEditMetaOpen(false);
    } catch (err) {
      setMetaError(getErrorMessage(err, 'No se pudo actualizar el torneo.'));
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleConfirmDelete() {
    if (!supabase || !tournament) return;
    const targetId = tournament.id;
    try {
      setDeleting(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_tournament', {
        p_tournament_id: targetId,
      });

      if (rpcError) throw rpcError;

      setDeleteOpen(false);
      onTournamentDeleted(targetId);
      router.replace(gamesPath);
    } catch (err) {
      setDeleteOpen(false);
      setError(getErrorMessage(err, 'No se pudo eliminar el torneo.'));
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopyWhatsApp() {
    if (!tournament) return;
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    const link = origin
      ? `${origin}${gamesPath}/torneos/${tournament.id}`
      : `${gamesPath}/torneos/${tournament.id}`;

    const lines = [
      `Torneo en ${group.name}: ${tournament.name} (${tournament.game_name})`,
      championName
        ? `Campeón: ${championName}`
        : `En curso · ${tournament.entrants.length} ${
            tournament.entry_type === 'team' ? 'equipos' : 'participantes'
          }`,
      link,
    ];

    const ok = await copyText(lines.join('\n'));
    if (ok) {
      setCopiedWhatsApp(true);
      setTimeout(() => setCopiedWhatsApp(false), 2000);
    }
  }

  function renderEntrantLabel(entrantId: string | null): string {
    if (!entrantId) return 'Por definir';
    return formatEntrantName(entrantById.get(entrantId), memberById);
  }

  function renderMatchCard(match: TournamentMatch, compact = false) {
    const isBye = match.status === 'bye' || match.is_bye;
    const isPlayable =
      !isBye && Boolean(match.entrant_a_id && match.entrant_b_id);
    const isCompleted = match.status === 'completed';

    const nameA = match.entrant_a_id
      ? renderEntrantLabel(match.entrant_a_id)
      : isBye
        ? 'BYE'
        : 'Por definir';
    const nameB = match.entrant_b_id
      ? renderEntrantLabel(match.entrant_b_id)
      : isBye
        ? 'BYE'
        : 'Por definir';

    const winA = isCompleted && match.winner_entrant_id === match.entrant_a_id;
    const winB = isCompleted && match.winner_entrant_id === match.entrant_b_id;

    return (
      <button
        key={match.id}
        type="button"
        disabled={!isPlayable}
        onClick={() => openReportModal(match)}
        className={`block w-full rounded-xl border text-left transition ${
          compact ? 'px-2.5 py-2' : 'px-3.5 py-2.5'
        } ${
          isBye
            ? 'cursor-default border-border/50 bg-bg/40 opacity-70'
            : isPlayable
              ? 'border-border bg-surface hover:border-text-muted/50 active:scale-[0.99]'
              : 'cursor-default border-border/60 bg-surface/60 opacity-75'
        }`}
      >
        <div className="divide-y divide-border/60">
          <div className="flex items-center justify-between gap-2 pb-1.5 text-xs">
            <span
              className={`truncate ${
                winA
                  ? 'font-semibold text-text'
                  : match.entrant_a_id
                    ? isCompleted
                      ? 'text-text-muted'
                      : 'font-medium text-text'
                    : 'text-text-muted/70'
              }`}
            >
              {winA && (
                <span aria-hidden="true" className="mr-1 text-accent-bright">
                  ★
                </span>
              )}
              {nameA}
            </span>
            {match.score_a && (
              <span
                className={`shrink-0 tabular-nums ${
                  winA ? 'font-semibold text-text' : 'text-text-muted'
                }`}
              >
                {match.score_a}
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1.5 text-xs">
            <span
              className={`truncate ${
                winB
                  ? 'font-semibold text-text'
                  : match.entrant_b_id
                    ? isCompleted
                      ? 'text-text-muted'
                      : 'font-medium text-text'
                    : 'text-text-muted/70'
              }`}
            >
              {winB && (
                <span aria-hidden="true" className="mr-1 text-accent-bright">
                  ★
                </span>
              )}
              {nameB}
            </span>
            {match.score_b && (
              <span
                className={`shrink-0 tabular-nums ${
                  winB ? 'font-semibold text-text' : 'text-text-muted'
                }`}
              >
                {match.score_b}
              </span>
            )}
          </div>
        </div>

        {!compact && (
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-muted">
            <span>
              {isBye
                ? 'Pasa directo'
                : isCompleted
                  ? 'Editar resultado'
                  : isPlayable
                    ? 'Tocar para cargar ganador'
                    : 'Esperando rival'}
            </span>
          </div>
        )}
      </button>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      <div>
        <Link
          href={gamesPath}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted transition hover:text-text"
        >
          <span aria-hidden="true">←</span>
          Juegos
        </Link>
      </div>

      {/* Header del torneo */}
      <section className="rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
              <span className="font-medium text-text">
                {tournament.game_name}
              </span>
              {dateLabel && (
                <span className="tabular-nums">· {dateLabel}</span>
              )}
              {tournament.status === 'active' && (
                <span className="font-medium text-accent-bright">
                  · En curso
                </span>
              )}
            </div>
            <h2 className="mt-1 font-display text-xl font-bold leading-snug text-text">
              {tournament.name}
            </h2>
            {linkedEvent && (
              <Link
                href={`${basePath}/eventos/${linkedEvent.id}`}
                className="mt-1 inline-block text-xs text-text-muted underline decoration-border underline-offset-2 hover:text-text"
              >
                {linkedEvent.title}
              </Link>
            )}
            {tournament.note && (
              <p className="mt-1.5 text-xs text-text-muted">
                {tournament.note}
              </p>
            )}
          </div>
        </div>

        {championName && (
          <div className="mt-3.5 flex items-center gap-2.5 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2.5">
            {championEntrant?.players[0] && (
              <MemberAvatar
                name={championEntrant.players[0].display_name}
                seed={
                  championEntrant.players[0].member_id ??
                  championEntrant.players[0].display_name
                }
                size="xs"
                claimed={
                  championEntrant.players[0].member_id === null
                    ? false
                    : (memberById.get(championEntrant.players[0].member_id)
                        ?.user_id ?? null) !== null
                }
              />
            )}
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-wide text-accent-bright uppercase">
                Campeón
              </p>
              <p className="truncate font-display text-sm font-bold text-text">
                {championName}
              </p>
            </div>
          </div>
        )}

        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
          <button
            type="button"
            onClick={handleCopyWhatsApp}
            className="text-xs font-medium text-text transition hover:text-accent-bright"
          >
            {copiedWhatsApp ? 'Copiado' : 'Copiar para WhatsApp'}
          </button>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={openEditMeta}
              className="text-xs font-medium text-text-muted transition hover:text-text"
            >
              Editar
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                className="text-xs font-medium text-text-muted transition hover:text-text"
              >
                Eliminar
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Contenido según modo */}
      {tournament.mode === 'quick' ? (
        tournament.entrants.length > 1 && (
          <section className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="border-b border-border/70 px-4 py-2.5">
              <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                {tournament.entry_type === 'team' ? 'Equipos' : 'Participantes'}{' '}
                ({tournament.entrants.length})
              </p>
            </div>
            <ul className="divide-y divide-border/70">
              {tournament.entrants.map((ent) => {
                const isChamp = ent.id === tournament.champion_entrant_id;
                const firstPlayer = ent.players[0];
                return (
                  <li
                    key={ent.id}
                    className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {firstPlayer && (
                        <MemberAvatar
                          name={firstPlayer.display_name}
                          seed={firstPlayer.member_id ?? firstPlayer.display_name}
                          size="xs"
                          claimed={
                            firstPlayer.member_id === null
                              ? false
                              : (memberById.get(firstPlayer.member_id)
                                  ?.user_id ?? null) !== null
                          }
                        />
                      )}
                      <span
                        className={`truncate ${
                          isChamp
                            ? 'font-semibold text-text'
                            : 'text-text-muted'
                        }`}
                      >
                        {formatEntrantName(ent, memberById)}
                      </span>
                    </div>
                    {isChamp && (
                      <span className="shrink-0 text-[11px] font-semibold text-accent-bright">
                        Campeón
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )
      ) : (
        <div className="space-y-3">
          {/* Selector Rondas | Llave */}
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-surface p-1.5">
            <button
              type="button"
              onClick={() => setViewMode('rounds')}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === 'rounds'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Rondas
              {viewMode === 'rounds' && (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('tree')}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === 'tree'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Llave
              {viewMode === 'tree' && (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
              )}
            </button>
          </div>

          {viewMode === 'rounds' ? (
            <div className="space-y-3">
              {totalRounds > 1 && (
                <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                  {Array.from({ length: totalRounds }, (_, i) => i + 1).map(
                    (r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setSelectedRound(r)}
                        className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                          selectedRound === r
                            ? 'border-border bg-surface-elevated text-text'
                            : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                        }`}
                      >
                        {getRoundLabel(r, totalRounds)}
                      </button>
                    )
                  )}
                </div>
              )}

              <div className="space-y-2">
                {(matchesByRound.get(selectedRound) ?? []).map((m) =>
                  renderMatchCard(m, false)
                )}
              </div>
            </div>
          ) : (
            /* Vista Llave horizontal estilo Challonge */
            <div className="overflow-x-auto rounded-2xl border border-border bg-bg/50 p-3">
              <div className="flex min-w-max items-stretch gap-5">
                {Array.from({ length: totalRounds }, (_, i) => i + 1).map(
                  (r) => {
                    const roundMatches = matchesByRound.get(r) ?? [];
                    const hasNextRound = r < totalRounds;
                    return (
                      <div
                        key={r}
                        className="flex w-44 shrink-0 flex-col"
                      >
                        <p className="mb-2.5 text-center text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                          {getRoundLabel(r, totalRounds)}
                        </p>
                        <div className="flex flex-1 flex-col justify-around gap-3">
                          {roundMatches.map((m) => (
                            <div key={m.id} className="relative">
                              {renderMatchCard(m, true)}
                              {hasNextRound && (
                                <span
                                  aria-hidden="true"
                                  className="pointer-events-none absolute top-1/2 -right-5 h-px w-5 bg-border"
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  }
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal para reportar/editar/deshacer resultado de cruce */}
      {reportingMatch &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-match-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingMatch) {
                setReportingMatch(null);
              }
            }}
          >
            <section className="max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="report-match-title"
                  className="font-display text-base font-bold text-text"
                >
                  {getRoundLabel(reportingMatch.round, totalRounds)}
                </h3>
                <button
                  type="button"
                  disabled={savingMatch}
                  onClick={() => setReportingMatch(null)}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {matchError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {matchError}
                </div>
              )}

              <form onSubmit={handleSaveMatchResult} className="space-y-3.5">
                <div className="space-y-2">
                  {[
                    {
                      entrantId: reportingMatch.entrant_a_id!,
                      score: scoreA,
                      setScore: setScoreA,
                    },
                    {
                      entrantId: reportingMatch.entrant_b_id!,
                      score: scoreB,
                      setScore: setScoreB,
                    },
                  ].map(({ entrantId, score, setScore }) => {
                    const selected = pickedWinnerId === entrantId;
                    const label = renderEntrantLabel(entrantId);
                    return (
                      <div
                        key={entrantId}
                        className={`flex items-center gap-2 rounded-xl border p-2.5 transition ${
                          selected
                            ? 'border-accent-bright bg-accent/15'
                            : 'border-border bg-bg/60'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setPickedWinnerId(entrantId)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-sm font-semibold text-text">
                            {selected && (
                              <span className="mr-1.5 text-accent-bright">
                                ★
                              </span>
                            )}
                            {label}
                          </p>
                          <p className="text-[11px] text-text-muted">
                            {selected ? 'Ganador' : 'Tocar para elegir ganador'}
                          </p>
                        </button>
                        <input
                          type="text"
                          aria-label={`Marcador de ${label}`}
                          value={score}
                          onChange={(e) => setScore(e.target.value)}
                          maxLength={16}
                          placeholder="Pts"
                          className="w-16 shrink-0 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-center text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                        />
                      </div>
                    );
                  })}
                </div>

                <button
                  type="submit"
                  disabled={savingMatch || !pickedWinnerId}
                  className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                >
                  {savingMatch ? 'Guardando...' : 'Guardar resultado'}
                </button>

                {reportingMatch.status === 'completed' && (
                  <button
                    type="button"
                    disabled={savingMatch}
                    onClick={handleUndoMatchResult}
                    className="w-full rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
                  >
                    Deshacer resultado
                  </button>
                )}
              </form>
            </section>
          </div>,
          document.body
        )}

      {/* Modal para editar metadata del torneo */}
      {editMetaOpen &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-tournament-meta-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingMeta) {
                setEditMetaOpen(false);
              }
            }}
          >
            <section className="max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="edit-tournament-meta-title"
                  className="font-display text-base font-bold text-text"
                >
                  Editar torneo
                </h3>
                <button
                  type="button"
                  disabled={savingMeta}
                  onClick={() => setEditMetaOpen(false)}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {metaError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {metaError}
                </div>
              )}

              <form onSubmit={handleSaveMeta} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="meta-t-name"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Nombre
                  </label>
                  <input
                    id="meta-t-name"
                    type="text"
                    value={metaName}
                    onChange={(e) => setMetaName(e.target.value)}
                    maxLength={80}
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="meta-t-game"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Juego
                  </label>
                  <input
                    id="meta-t-game"
                    type="text"
                    value={metaGame}
                    onChange={(e) => setMetaGame(e.target.value)}
                    maxLength={60}
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
                  />
                </div>

                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                  <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
                    <label
                      htmlFor="meta-t-date"
                      className="shrink-0 text-xs font-medium text-text"
                    >
                      Fecha
                    </label>
                    <input
                      id="meta-t-date"
                      type="date"
                      value={metaDate}
                      onChange={(e) => setMetaDate(e.target.value)}
                      className="rounded-lg bg-transparent py-1 text-right text-xs text-text focus:outline-none"
                    />
                  </div>

                  {!eventsUnavailable &&
                    (orderedEvents.length > 0 || Boolean(metaEventId)) && (
                      <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
                        <label
                          htmlFor="meta-t-event"
                          className="shrink-0 text-xs font-medium text-text"
                        >
                          Evento
                        </label>
                        <select
                          id="meta-t-event"
                          value={metaEventId}
                          onChange={(e) => setMetaEventId(e.target.value)}
                          className={`min-w-0 max-w-[65%] truncate rounded-lg bg-transparent py-1 pr-1 pl-2 text-right text-xs focus:outline-none ${
                            metaEventId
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

                  <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
                    <label
                      htmlFor="meta-t-note"
                      className="shrink-0 text-xs font-medium text-text"
                    >
                      Nota
                    </label>
                    <input
                      id="meta-t-note"
                      type="text"
                      value={metaNote}
                      onChange={(e) => setMetaNote(e.target.value)}
                      maxLength={200}
                      placeholder="Opcional"
                      className="min-w-0 flex-1 bg-transparent py-1 text-right text-xs text-text placeholder:text-text-muted/60 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={savingMeta}
                    onClick={() => setEditMetaOpen(false)}
                    className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted hover:text-text"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingMeta}
                    className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                  >
                    {savingMeta ? 'Guardando...' : 'Guardar'}
                  </button>
                </div>
              </form>
            </section>
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={deleteOpen}
        title="Eliminar torneo"
        description={`¿Seguro que quieres eliminar "${tournament.name}"? Se borrarán sus cruces y dejará de contar en el ranking de títulos.`}
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}
