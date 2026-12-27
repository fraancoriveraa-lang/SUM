'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateGameRanking,
  calculateTitleRanking,
  formatEntrantName,
  formatSideDisplayName,
  getGameCatalog,
  getGameFormatLabel,
  getTournamentActiveStatusLabel,
  getTournamentChampionSummary,
  getTournamentGameCatalog,
  getTournamentShortTag,
  normalizeGameKey,
  sortGameMatches,
  sortTournaments,
} from '../../lib/games';
import { formatLinkGuestResultMessage } from '../../lib/guests';
import { formatEventDateRange, formatShortDate } from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GameMatch,
  GroupEvent,
  LinkGuestResult,
  Member,
  Tournament,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { LinkGuestModal } from '../group/LinkGuestModal';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { CreateTournamentModal } from './CreateTournamentModal';
import { GameMatchModal } from './GameMatchModal';

type GamesSubTab = 'torneos' | 'ranking' | 'partidas';
type RankingScope = 'torneos' | 'partidas';

const TOURNAMENTS_YEAR_LIMIT = 12;
const MATCHES_YEAR_LIMIT = 15;

function extractYearKey(isoDate: string | null | undefined): string {
  const trimmed = isoDate?.trim() ?? '';
  if (/^\d{4}/.test(trimmed)) return trimmed.slice(0, 4);
  return 'Sin fecha';
}

function compareYearKeysDesc(a: string, b: string): number {
  const aIsYear = /^\d{4}$/.test(a);
  const bIsYear = /^\d{4}$/.test(b);
  if (aIsYear && bIsYear) return b.localeCompare(a);
  if (aIsYear) return -1;
  if (bIsYear) return 1;
  return a.localeCompare(b);
}

function matchesNormalizedSearch(
  parts: (string | null | undefined)[],
  normalizedQuery: string
): boolean {
  if (!normalizedQuery) return true;
  const haystack = normalizeGameKey(parts.filter(Boolean).join(' '));
  if (!haystack) return false;
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return tokens.every((token) => haystack.includes(token));
}

function ChevronRightIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5 shrink-0 text-text-muted/70"
    >
      <path d="M8 5l5 5-5 5" />
    </svg>
  );
}

function ChevronDownIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-3.5 w-3.5 shrink-0 text-text-muted transition-transform ${
        open ? 'rotate-180' : ''
      }`}
    >
      <path d="M5 8l5 5 5-5" />
    </svg>
  );
}

export function GamesModule({
  initialEventId = null,
  initialNewMode = null,
}: {
  initialEventId?: string | null;
  initialNewMode?: 'tournament' | 'match' | null;
} = {}) {
  const router = useRouter();
  const {
    group,
    members,
    activeMembers,
    isAdmin,
    events,
    eventsUnavailable,
    gameMatches,
    gameMatchesUnavailable,
    tournaments,
    tournamentMatches,
    tournamentsUnavailable,
    onGameMatchSaved,
    onGameMatchDeleted,
    reload,
    setError,
  } = useGroupContext();

  const [subTab, setSubTab] = useState<GamesSubTab>(() => {
    if (initialEventId && !initialNewMode) {
      const hasEventTournament = tournaments.some(
        (t) => t.event_id === initialEventId
      );
      if (!hasEventTournament && gameMatches.some((m) => m.event_id === initialEventId)) {
        return 'partidas';
      }
    }
    return 'torneos';
  });
  const [rankingScope, setRankingScope] = useState<RankingScope>('torneos');
  const [rankingGameKey, setRankingGameKey] = useState<string>('all');
  const [tournamentQuery, setTournamentQuery] = useState<string>('');
  const [tournamentGameKey, setTournamentGameKey] = useState<string>('all');
  const [matchQuery, setMatchQuery] = useState<string>('');
  const [matchGameKey, setMatchGameKey] = useState<string>('all');
  const [eventFilterId, setEventFilterId] = useState<string | null>(() =>
    initialEventId && !initialNewMode ? initialEventId : null
  );

  // Acordeones y límites por año
  const [tournamentYearOpen, setTournamentYearOpen] = useState<
    Record<string, boolean>
  >({});
  const [tournamentFilteredCollapsed, setTournamentFilteredCollapsed] =
    useState<Record<string, boolean>>({});
  const [tournamentYearExpandedLimit, setTournamentYearExpandedLimit] =
    useState<Record<string, boolean>>({});

  const [matchYearOpen, setMatchYearOpen] = useState<Record<string, boolean>>(
    {}
  );
  const [matchFilteredCollapsed, setMatchFilteredCollapsed] = useState<
    Record<string, boolean>
  >({});
  const [matchYearExpandedLimit, setMatchYearExpandedLimit] = useState<
    Record<string, boolean>
  >({});

  // Modales
  const [tournamentModalOpen, setTournamentModalOpen] = useState(
    () => initialNewMode === 'tournament' && !tournamentsUnavailable
  );
  const [matchModalOpen, setMatchModalOpen] = useState(
    () => initialNewMode === 'match' && !gameMatchesUnavailable
  );
  const [modalDefaultEventId, setModalDefaultEventId] = useState<string | null>(
    () => (initialNewMode ? initialEventId : null)
  );
  const [editingMatch, setEditingMatch] = useState<GameMatch | null>(null);
  const autoOpenedRef = useRef(Boolean(initialNewMode));

  const [matchToDelete, setMatchToDelete] = useState<GameMatch | null>(null);
  const [deletingMatch, setDeletingMatch] = useState(false);
  const [copiedRanking, setCopiedRanking] = useState(false);
  const [linkingGuestName, setLinkingGuestName] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);

  useEffect(() => {
    if (autoOpenedRef.current || !initialNewMode) return;
    if (initialNewMode === 'tournament' && !tournamentsUnavailable) {
      autoOpenedRef.current = true;
      setModalDefaultEventId(initialEventId);
      setTournamentModalOpen(true);
    } else if (initialNewMode === 'match' && !gameMatchesUnavailable) {
      autoOpenedRef.current = true;
      setModalDefaultEventId(initialEventId);
      setEditingMatch(null);
      setMatchModalOpen(true);
    }
  }, [
    initialNewMode,
    initialEventId,
    tournamentsUnavailable,
    gameMatchesUnavailable,
  ]);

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

  const effectiveRankingScope: RankingScope =
    rankingScope === 'partidas' && gameMatches.length > 0
      ? 'partidas'
      : 'torneos';

  const tournamentGameCatalog = useMemo(
    () => getTournamentGameCatalog(tournaments, []),
    [tournaments]
  );

  const matchGameCatalog = useMemo(
    () => getGameCatalog(gameMatches),
    [gameMatches]
  );

  const rankingGameCatalog =
    effectiveRankingScope === 'partidas'
      ? matchGameCatalog
      : tournamentGameCatalog;

  const effectiveTournamentGameKey = useMemo(() => {
    if (tournamentGameKey === 'all') return 'all';
    return tournamentGameCatalog.some((g) => g.key === tournamentGameKey)
      ? tournamentGameKey
      : 'all';
  }, [tournamentGameKey, tournamentGameCatalog]);

  const effectiveMatchGameKey = useMemo(() => {
    if (matchGameKey === 'all') return 'all';
    return matchGameCatalog.some((g) => g.key === matchGameKey)
      ? matchGameKey
      : 'all';
  }, [matchGameKey, matchGameCatalog]);

  const effectiveRankingGameKey = useMemo(() => {
    if (rankingGameKey === 'all') return 'all';
    return rankingGameCatalog.some((g) => g.key === rankingGameKey)
      ? rankingGameKey
      : 'all';
  }, [rankingGameKey, rankingGameCatalog]);

  const selectedRankingGameName = useMemo(() => {
    if (effectiveRankingGameKey === 'all') return 'General';
    return (
      rankingGameCatalog.find((g) => g.key === effectiveRankingGameKey)?.name ??
      'General'
    );
  }, [effectiveRankingGameKey, rankingGameCatalog]);

  const normalizedTournamentQuery = useMemo(
    () => normalizeGameKey(tournamentQuery),
    [tournamentQuery]
  );

  const normalizedMatchQuery = useMemo(
    () => normalizeGameKey(matchQuery),
    [matchQuery]
  );

  const isTournamentFiltered =
    normalizedTournamentQuery.length > 0 ||
    effectiveTournamentGameKey !== 'all' ||
    eventFilterId !== null;

  const isMatchFiltered =
    normalizedMatchQuery.length > 0 ||
    effectiveMatchGameKey !== 'all' ||
    eventFilterId !== null;

  useEffect(() => {
    setTournamentFilteredCollapsed({});
  }, [normalizedTournamentQuery, effectiveTournamentGameKey, eventFilterId]);

  useEffect(() => {
    setMatchFilteredCollapsed({});
  }, [normalizedMatchQuery, effectiveMatchGameKey, eventFilterId]);

  const filteredTournaments = useMemo(() => {
    let list = sortTournaments(tournaments);
    if (effectiveTournamentGameKey !== 'all') {
      list = list.filter(
        (t) =>
          (t.game_key || normalizeGameKey(t.game_name)) ===
          effectiveTournamentGameKey
      );
    }
    if (eventFilterId) {
      list = list.filter((t) => t.event_id === eventFilterId);
    }
    if (normalizedTournamentQuery) {
      list = list.filter((t) => {
        const champ = getTournamentChampionSummary(t, memberById);
        const parts: (string | null | undefined)[] = [
          t.name,
          t.game_name,
          champ?.names,
        ];
        for (const ent of t.entrants) {
          parts.push(ent.label, formatEntrantName(ent, memberById));
          for (const p of ent.players) {
            parts.push(p.display_name);
            if (p.member_id) {
              parts.push(memberById.get(p.member_id)?.display_name);
            }
          }
        }
        return matchesNormalizedSearch(parts, normalizedTournamentQuery);
      });
    }
    return list;
  }, [
    tournaments,
    effectiveTournamentGameKey,
    eventFilterId,
    normalizedTournamentQuery,
    memberById,
  ]);

  const { activeTournaments, completedTournamentYears } = useMemo(() => {
    const active: Tournament[] = [];
    const byYear = new Map<string, Tournament[]>();

    for (const t of filteredTournaments) {
      if (t.status === 'active') {
        active.push(t);
      } else {
        const year = extractYearKey(t.played_at);
        const bucket = byYear.get(year) ?? [];
        bucket.push(t);
        byYear.set(year, bucket);
      }
    }

    const years = Array.from(byYear.entries())
      .sort(([yearA], [yearB]) => compareYearKeysDesc(yearA, yearB))
      .map(([year, items]) => ({ year, items }));

    return {
      activeTournaments: active,
      completedTournamentYears: years,
    };
  }, [filteredTournaments]);

  const titleRanking = useMemo(
    () => calculateTitleRanking(tournaments, members, effectiveRankingGameKey),
    [tournaments, members, effectiveRankingGameKey]
  );

  const matchRanking = useMemo(
    () => calculateGameRanking(gameMatches, members, effectiveRankingGameKey),
    [gameMatches, members, effectiveRankingGameKey]
  );

  const filteredMatches = useMemo(() => {
    let list = sortGameMatches(gameMatches);
    if (effectiveMatchGameKey !== 'all') {
      list = list.filter(
        (m) =>
          (m.game_key || normalizeGameKey(m.game_name)) === effectiveMatchGameKey
      );
    }
    if (eventFilterId) {
      list = list.filter((m) => m.event_id === eventFilterId);
    }
    if (normalizedMatchQuery) {
      list = list.filter((m) => {
        const parts: (string | null | undefined)[] = [m.game_name, m.note];
        for (const side of m.sides) {
          parts.push(side.label, formatSideDisplayName(side, memberById));
          for (const p of side.players) {
            parts.push(p.display_name);
            if (p.member_id) {
              parts.push(memberById.get(p.member_id)?.display_name);
            }
          }
        }
        return matchesNormalizedSearch(parts, normalizedMatchQuery);
      });
    }
    return list;
  }, [
    gameMatches,
    effectiveMatchGameKey,
    eventFilterId,
    normalizedMatchQuery,
    memberById,
  ]);

  const matchYearGroups = useMemo(() => {
    const byYear = new Map<string, GameMatch[]>();
    for (const m of filteredMatches) {
      const year = extractYearKey(m.played_at);
      const bucket = byYear.get(year) ?? [];
      bucket.push(m);
      byYear.set(year, bucket);
    }
    return Array.from(byYear.entries())
      .sort(([yearA], [yearB]) => compareYearKeysDesc(yearA, yearB))
      .map(([year, items]) => ({ year, items }));
  }, [filteredMatches]);

  const activeEventFilter = eventFilterId
    ? (eventById.get(eventFilterId) ?? null)
    : null;

  const basePath = `/g/${group.id}`;

  async function handleCopyRanking() {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : '';
    const link = origin
      ? `${origin}${basePath}/juegos`
      : `${basePath}/juegos`;

    let lines: string[] = [];

    if (effectiveRankingScope === 'torneos') {
      if (titleRanking.length === 0) return;
      lines = [
        `Títulos · ${selectedRankingGameName} (${group.name})`,
        ...titleRanking
          .slice(0, 15)
          .map((row) => `${row.rank}° ${row.displayName} — ${row.titles}`),
        link,
      ];
    } else {
      if (matchRanking.rows.length === 0) return;
      lines = [
        `Partidas · ${selectedRankingGameName} (${group.name})`,
        ...matchRanking.rows.slice(0, 15).map((row) => {
          const streak = row.winStreak >= 2 ? ` (×${row.winStreak})` : '';
          return `${row.rank}° ${row.displayName} — ${row.wins}G / ${row.played}PJ (${row.winRate}%)${streak}`;
        }),
        link,
      ];
    }

    const ok = await copyText(lines.join('\n'));
    if (ok) {
      setCopiedRanking(true);
      setTimeout(() => setCopiedRanking(false), 2000);
    }
  }

  async function handleConfirmDeleteMatch() {
    if (!supabase || !matchToDelete) return;
    const targetId = matchToDelete.id;
    try {
      setDeletingMatch(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_game_match', {
        p_match_id: targetId,
      });

      if (rpcError) throw rpcError;

      setMatchToDelete(null);
      onGameMatchDeleted(targetId);
    } catch (err) {
      setMatchToDelete(null);
      setError(getErrorMessage(err, 'No se pudo eliminar la partida.'));
    } finally {
      setDeletingMatch(false);
    }
  }

  async function handleTournamentCreated(created: Tournament) {
    setTournamentModalOpen(false);
    setModalDefaultEventId(null);
    await reload();
    if (created.mode !== 'quick') {
      router.push(`${basePath}/juegos/torneos/${created.id}`);
    }
  }

  async function handleGuestLinked(result: LinkGuestResult) {
    setLinkingGuestName(null);
    setLinkNotice(formatLinkGuestResultMessage(result));
    await reload();
  }

  function openCreateTournament() {
    setError(null);
    setModalDefaultEventId(eventFilterId);
    setTournamentModalOpen(true);
  }

  function openCreateMatch() {
    setError(null);
    setEditingMatch(null);
    setModalDefaultEventId(eventFilterId);
    setMatchModalOpen(true);
  }

  function clearTournamentFilters() {
    setTournamentQuery('');
    setTournamentGameKey('all');
    setEventFilterId(null);
  }

  function clearMatchFilters() {
    setMatchQuery('');
    setMatchGameKey('all');
    setEventFilterId(null);
  }

  function toggleTournamentYear(year: string, currentlyOpen: boolean) {
    if (isTournamentFiltered) {
      setTournamentFilteredCollapsed((prev) => ({
        ...prev,
        [year]: currentlyOpen,
      }));
    } else {
      setTournamentYearOpen((prev) => ({
        ...prev,
        [year]: !currentlyOpen,
      }));
    }
  }

  function toggleMatchYear(year: string, currentlyOpen: boolean) {
    if (isMatchFiltered) {
      setMatchFilteredCollapsed((prev) => ({
        ...prev,
        [year]: currentlyOpen,
      }));
    } else {
      setMatchYearOpen((prev) => ({
        ...prev,
        [year]: !currentlyOpen,
      }));
    }
  }

  function renderTournamentRow(t: Tournament, highlightActive = false) {
    const isActive = t.status === 'active';
    const champSummary = getTournamentChampionSummary(t, memberById);
    const dateLabel = formatEventDateRange(t.played_at, null);
    const linkedEvent = t.event_id
      ? (eventById.get(t.event_id) ?? null)
      : null;
    const shortTag = getTournamentShortTag(t);
    const activeLabel = getTournamentActiveStatusLabel(t, tournamentMatches);

    return (
      <li key={t.id}>
        <Link
          href={`${basePath}/juegos/torneos/${t.id}`}
          className={`block py-3 transition hover:opacity-85 active:scale-[0.99] ${
            highlightActive
              ? 'border-l-[3px] border-l-accent-bright pl-3'
              : ''
          }`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate font-display text-sm font-bold text-text">
              {t.name}
            </p>
            <div className="flex shrink-0 items-center gap-1">
              {dateLabel && (
                <span className="text-xs tabular-nums text-text-muted">
                  {dateLabel}
                </span>
              )}
              <ChevronRightIcon />
            </div>
          </div>

          <p className="mt-1 truncate text-xs text-text-muted">
            <span className="text-text/90">{t.game_name}</span>
            {shortTag ? ` · ${shortTag}` : ''}
            {' · '}
            {isActive ? (
              <span className="font-medium text-accent-bright">
                {activeLabel}
              </span>
            ) : champSummary ? (
              <span>
                {champSummary.label}:{' '}
                <strong className="font-semibold text-text">
                  {champSummary.names}
                </strong>
              </span>
            ) : (
              <span>Finalizado</span>
            )}
          </p>

          <p className="mt-0.5 truncate text-[11px] tabular-nums text-text-muted">
            {t.entrants.length}{' '}
            {t.entry_type === 'team'
              ? t.entrants.length === 1
                ? 'equipo'
                : 'equipos'
              : t.entrants.length === 1
                ? 'participante'
                : 'participantes'}
            {linkedEvent ? ` · ${linkedEvent.title}` : ''}
          </p>
        </Link>
      </li>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      {tournamentsUnavailable && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-text">
          Falta ejecutar{' '}
          <span className="font-mono font-semibold">
            supabase/011_tournaments.sql
          </span>{' '}
          en Supabase.
        </div>
      )}

      {/* Header con + Torneo como único CTA sólido */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-sm font-bold text-text-muted">
          Torneos
        </h2>
        <button
          type="button"
          disabled={tournamentsUnavailable}
          onClick={openCreateTournament}
          className="rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
        >
          + Torneo
        </button>
      </div>

      {/* Sub-tabs Torneos | Ranking | Partidas */}
      <nav
        aria-label="Vistas de torneos"
        className="grid grid-cols-3 gap-1 rounded-2xl border border-border bg-surface p-1.5"
      >
        {(
          [
            { id: 'torneos', label: 'Torneos' },
            { id: 'ranking', label: 'Ranking' },
            { id: 'partidas', label: 'Partidas' },
          ] as const
        ).map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                active
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {tab.label}
              {active && (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Filtro por evento si vino por ?eventId= */}
      {eventFilterId && (subTab === 'torneos' || subTab === 'partidas') && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-xs">
          <span className="truncate text-text-muted">
            Evento:{' '}
            <strong className="font-semibold text-text">
              {activeEventFilter?.title ?? 'Evento'}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => setEventFilterId(null)}
            className="shrink-0 text-xs font-medium text-accent-bright hover:brightness-110"
          >
            Ver todos
          </button>
        </div>
      )}

      {/* Sub-tab 1: TORNEOS */}
      {subTab === 'torneos' && (
        <div className="space-y-4">
          {tournaments.length > 0 && (
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type="search"
                  value={tournamentQuery}
                  onChange={(e) => setTournamentQuery(e.target.value)}
                  placeholder="Buscar torneo, juego o jugador"
                  aria-label="Buscar torneos"
                  className="w-full rounded-xl border border-border bg-surface px-3 py-2 pr-7 text-xs text-text placeholder:text-text-muted/70 focus:border-text-muted/60 focus:outline-none"
                />
                {tournamentQuery && (
                  <button
                    type="button"
                    aria-label="Limpiar búsqueda"
                    onClick={() => setTournamentQuery('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 px-1 text-xs text-text-muted hover:text-text"
                  >
                    ×
                  </button>
                )}
              </div>

              <select
                aria-label="Filtrar torneos por juego"
                value={effectiveTournamentGameKey}
                onChange={(e) => setTournamentGameKey(e.target.value)}
                className="max-w-[9rem] shrink-0 rounded-xl border border-border bg-surface px-2.5 py-2 text-xs text-text focus:border-text-muted/60 focus:outline-none"
              >
                <option value="all">Juego: Todos</option>
                {tournamentGameCatalog.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {tournaments.length === 0 ? (
            <button
              type="button"
              disabled={tournamentsUnavailable}
              onClick={openCreateTournament}
              className="block w-full rounded-2xl border border-dashed border-border bg-surface/40 px-4 py-5 text-left transition hover:border-text-muted/50 hover:bg-surface/70 active:scale-[0.99] disabled:opacity-50"
            >
              <p className="text-sm font-semibold text-text">
                + Creá el primer torneo
              </p>
              <p className="mt-0.5 text-xs text-text-muted">
                Con llave o solo campeón histórico
              </p>
            </button>
          ) : activeTournaments.length === 0 &&
            completedTournamentYears.length === 0 ? (
            <div className="flex items-center justify-between gap-3 border-y border-border/60 py-5">
              <p className="text-xs text-text-muted">Sin resultados</p>
              <button
                type="button"
                onClick={clearTournamentFilters}
                className="text-xs font-medium text-accent-bright transition hover:brightness-110"
              >
                Limpiar
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {activeTournaments.length > 0 && (
                <section>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <h3 className="text-[11px] font-semibold tracking-wide text-accent-bright uppercase">
                      En curso
                    </h3>
                    <span className="text-[11px] tabular-nums text-text-muted">
                      {activeTournaments.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-border/60 border-y border-border/60">
                    {activeTournaments.map((t) => renderTournamentRow(t, true))}
                  </ul>
                </section>
              )}

              {completedTournamentYears.length > 0 && (
                <div className="divide-y divide-border/60 border-t border-border/60">
                  {completedTournamentYears.map((groupYear, idx) => {
                    const isOpen = isTournamentFiltered
                      ? !tournamentFilteredCollapsed[groupYear.year]
                      : (tournamentYearOpen[groupYear.year] ?? idx === 0);
                    const limitExpanded = Boolean(
                      tournamentYearExpandedLimit[groupYear.year]
                    );
                    const visibleItems =
                      isTournamentFiltered || limitExpanded
                        ? groupYear.items
                        : groupYear.items.slice(0, TOURNAMENTS_YEAR_LIMIT);
                    const hiddenCount = Math.max(
                      0,
                      groupYear.items.length - visibleItems.length
                    );

                    return (
                      <section key={groupYear.year} className="py-1">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() =>
                            toggleTournamentYear(groupYear.year, isOpen)
                          }
                          className="flex w-full items-center justify-between gap-2 py-2 text-left transition hover:text-text"
                        >
                          <span className="text-xs font-semibold tabular-nums text-text-muted">
                            {groupYear.year}{' '}
                            <span className="font-normal opacity-80">
                              ({groupYear.items.length})
                            </span>
                          </span>
                          <ChevronDownIcon open={isOpen} />
                        </button>

                        {isOpen && (
                          <div className="pb-1">
                            <ul className="divide-y divide-border/60 border-t border-border/50">
                              {visibleItems.map((t) =>
                                renderTournamentRow(t, false)
                              )}
                            </ul>

                            {!isTournamentFiltered &&
                              groupYear.items.length >
                                TOURNAMENTS_YEAR_LIMIT && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTournamentYearExpandedLimit((prev) => ({
                                      ...prev,
                                      [groupYear.year]: !limitExpanded,
                                    }))
                                  }
                                  className="mt-1 py-1 text-xs font-medium text-text-muted transition hover:text-text"
                                >
                                  {limitExpanded
                                    ? 'Ver menos'
                                    : `Ver ${hiddenCount} más`}
                                </button>
                              )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: RANKING (objetivo, solo Títulos; sin puntos) */}
      {subTab === 'ranking' && (
        <div className="space-y-3">
          {rankingGameCatalog.length >= 2 && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
              <button
                type="button"
                onClick={() => setRankingGameKey('all')}
                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                  effectiveRankingGameKey === 'all'
                    ? 'border-border bg-surface-elevated text-text'
                    : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                }`}
              >
                Todos
              </button>
              {rankingGameCatalog.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setRankingGameKey(item.key)}
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                    effectiveRankingGameKey === item.key
                      ? 'border-border bg-surface-elevated text-text'
                      : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                  }`}
                >
                  {item.name}
                </button>
              ))}
            </div>
          )}
          {linkNotice && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-positive/40 bg-positive/10 px-3.5 py-2.5 text-xs text-text">
              <span>{linkNotice}</span>
              <button
                type="button"
                onClick={() => setLinkNotice(null)}
                className="shrink-0 text-text-muted hover:text-text"
              >
                ×
              </button>
            </div>
          )}

          {gameMatches.length > 0 && (
            <div className="inline-flex rounded-xl border border-border bg-bg/60 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setRankingScope('torneos')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  effectiveRankingScope === 'torneos'
                    ? 'bg-surface-elevated text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Torneos
              </button>
              <button
                type="button"
                onClick={() => setRankingScope('partidas')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  effectiveRankingScope === 'partidas'
                    ? 'bg-surface-elevated text-text'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Partidas
              </button>
            </div>
          )}

          {effectiveRankingScope === 'torneos' ? (
            titleRanking.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-xs text-text-muted">
                Todavía no hay campeones registrados.
              </p>
            ) : (
              <>
                <section className="overflow-hidden rounded-2xl border border-border bg-surface">
                  <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                    <div className="flex items-center gap-2.5">
                      <span className="w-4 text-center">#</span>
                      <span>Jugador</span>
                    </div>
                    <span>Títulos</span>
                  </div>

                  <ul className="divide-y divide-border/70">
                    {titleRanking.map((row) => (
                      <li
                        key={row.identityKey}
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`w-4 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                              row.rank === 1
                                ? 'text-accent-bright'
                                : 'text-text-muted'
                            }`}
                          >
                            {row.rank}
                          </span>
                          <MemberAvatar
                            name={row.displayName}
                            seed={row.memberId ?? row.displayName}
                            size="xs"
                            claimed={row.claimed}
                          />
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-text">
                              {row.displayName}
                            </span>
                            {row.isGuest && (
                              <span className="shrink-0 text-[10px] text-text-muted">
                                Inv.
                              </span>
                            )}
                            {isAdmin && row.isGuest && (
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setLinkNotice(null);
                                  setLinkingGuestName(row.displayName);
                                }}
                                className="shrink-0 rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                              >
                                Vincular
                              </button>
                            )}
                          </div>
                        </div>

                        <span className="shrink-0 font-display text-sm font-bold tabular-nums text-text">
                          {row.titles}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>

                <button
                  type="button"
                  onClick={handleCopyRanking}
                  className="w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                >
                  {copiedRanking ? 'Copiado' : 'Copiar ranking'}
                </button>
              </>
            )
          ) : matchRanking.rows.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-xs text-text-muted">
              Sin partidas todavía.
            </p>
          ) : (
            <>
              <section className="overflow-hidden rounded-2xl border border-border bg-surface">
                <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                  <div className="flex items-center gap-2.5">
                    <span className="w-4 text-center">#</span>
                    <span>Jugador</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-right tabular-nums">
                    <span className="w-6">G</span>
                    <span className="w-6">P</span>
                    {matchRanking.hasDraws && <span className="w-6">E</span>}
                    <span className="w-6">PJ</span>
                    <span className="w-9">%</span>
                  </div>
                </div>

                <ul className="divide-y divide-border/70">
                  {matchRanking.rows.map((row) => (
                    <li
                      key={row.identityKey}
                      className="flex items-center justify-between gap-2 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`w-4 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                            row.rank === 1
                              ? 'text-accent-bright'
                              : 'text-text-muted'
                          }`}
                        >
                          {row.rank}
                        </span>
                        <MemberAvatar
                          name={row.displayName}
                          seed={row.memberId ?? row.displayName}
                          size="xs"
                          claimed={row.claimed}
                        />
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-text">
                            {row.displayName}
                          </span>
                          {row.isGuest && (
                            <span className="shrink-0 text-[10px] text-text-muted">
                              Inv.
                            </span>
                          )}
                          {isAdmin && row.isGuest && (
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setLinkNotice(null);
                                setLinkingGuestName(row.displayName);
                              }}
                              className="shrink-0 rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                            >
                              Vincular
                            </button>
                          )}
                          {row.winStreak >= 2 && (
                            <span className="shrink-0 text-[10px] font-semibold tabular-nums text-accent-bright">
                              ×{row.winStreak}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 text-right text-xs tabular-nums">
                        <span className="w-6 font-bold text-text">
                          {row.wins}
                        </span>
                        <span className="w-6 text-text-muted">
                          {row.losses}
                        </span>
                        {matchRanking.hasDraws && (
                          <span className="w-6 text-text-muted">
                            {row.draws}
                          </span>
                        )}
                        <span className="w-6 text-text-muted">
                          {row.played}
                        </span>
                        <span className="w-9 text-[11px] text-text-muted">
                          {row.winRate}%
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>

              <button
                type="button"
                onClick={handleCopyRanking}
                className="w-full rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
              >
                {copiedRanking ? 'Copiado' : 'Copiar ranking'}
              </button>
            </>
          )}
        </div>
      )}

      {/* Sub-tab 3: PARTIDAS */}
      {subTab === 'partidas' && (
        <div className="space-y-3">
          {gameMatchesUnavailable && (
            <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4 text-xs text-text">
              Falta ejecutar{' '}
              <span className="font-mono font-semibold">
                supabase/010_games_module.sql
              </span>{' '}
              en Supabase.
            </div>
          )}

          {gameMatches.length > 0 && (
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  type="search"
                  value={matchQuery}
                  onChange={(e) => setMatchQuery(e.target.value)}
                  placeholder="Buscar juego, jugador o nota"
                  aria-label="Buscar partidas"
                  className="w-full rounded-xl border border-border bg-surface px-3 py-2 pr-7 text-xs text-text placeholder:text-text-muted/70 focus:border-text-muted/60 focus:outline-none"
                />
                {matchQuery && (
                  <button
                    type="button"
                    aria-label="Limpiar búsqueda"
                    onClick={() => setMatchQuery('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 px-1 text-xs text-text-muted hover:text-text"
                  >
                    ×
                  </button>
                )}
              </div>

              {matchGameCatalog.length >= 2 && (
                <select
                  aria-label="Filtrar partidas por juego"
                  value={effectiveMatchGameKey}
                  onChange={(e) => setMatchGameKey(e.target.value)}
                  className="max-w-[9rem] shrink-0 rounded-xl border border-border bg-surface px-2.5 py-2 text-xs text-text focus:border-text-muted/60 focus:outline-none"
                >
                  <option value="all">Juego: Todos</option>
                  {matchGameCatalog.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs tabular-nums text-text-muted">
              {filteredMatches.length}{' '}
              {filteredMatches.length === 1 ? 'partida' : 'partidas'}
            </span>
            <button
              type="button"
              disabled={gameMatchesUnavailable}
              onClick={openCreateMatch}
              className="rounded-xl border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50 disabled:opacity-40"
            >
              + Partida
            </button>
          </div>

          {gameMatches.length === 0 ? (
            <button
              type="button"
              disabled={gameMatchesUnavailable}
              onClick={openCreateMatch}
              className="block w-full rounded-2xl border border-dashed border-border bg-surface/40 px-4 py-5 text-left transition hover:border-text-muted/50 hover:bg-surface/70 active:scale-[0.99] disabled:opacity-50"
            >
              <p className="text-sm font-semibold text-text">
                + Registrá una partida suelta
              </p>
              <p className="mt-0.5 text-xs text-text-muted">
                1v1, equipos o todos contra todos
              </p>
            </button>
          ) : matchYearGroups.length === 0 ? (
            <div className="flex items-center justify-between gap-3 border-y border-border/60 py-5">
              <p className="text-xs text-text-muted">Sin resultados</p>
              <button
                type="button"
                onClick={clearMatchFilters}
                className="text-xs font-medium text-accent-bright transition hover:brightness-110"
              >
                Limpiar
              </button>
            </div>
          ) : (
            <div className="divide-y divide-border/60 border-t border-border/60">
              {matchYearGroups.map((groupYear, idx) => {
                const isOpen = isMatchFiltered
                  ? !matchFilteredCollapsed[groupYear.year]
                  : (matchYearOpen[groupYear.year] ?? idx === 0);
                const limitExpanded = Boolean(
                  matchYearExpandedLimit[groupYear.year]
                );
                const visibleItems =
                  isMatchFiltered || limitExpanded
                    ? groupYear.items
                    : groupYear.items.slice(0, MATCHES_YEAR_LIMIT);
                const hiddenCount = Math.max(
                  0,
                  groupYear.items.length - visibleItems.length
                );

                return (
                  <section key={groupYear.year} className="py-1">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleMatchYear(groupYear.year, isOpen)}
                      className="flex w-full items-center justify-between gap-2 py-2 text-left transition hover:text-text"
                    >
                      <span className="text-xs font-semibold tabular-nums text-text-muted">
                        {groupYear.year}{' '}
                        <span className="font-normal opacity-80">
                          ({groupYear.items.length})
                        </span>
                      </span>
                      <ChevronDownIcon open={isOpen} />
                    </button>

                    {isOpen && (
                      <div className="pb-1">
                        <ul className="divide-y divide-border/60 border-t border-border/50">
                          {visibleItems.map((match) => {
                            const linkedEvent = match.event_id
                              ? (eventById.get(match.event_id) ?? null)
                              : null;

                            return (
                              <li key={match.id} className="py-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="font-display text-sm font-bold text-text">
                                        {match.game_name}
                                      </p>
                                      <span className="text-[11px] text-text-muted">
                                        · {getGameFormatLabel(match.format)}
                                      </span>
                                      <span className="text-[11px] tabular-nums text-text-muted">
                                        · {formatShortDate(match.played_at)}
                                      </span>
                                    </div>

                                    {linkedEvent && (
                                      <Link
                                        href={`${basePath}/eventos/${linkedEvent.id}`}
                                        className="mt-0.5 inline-block text-[11px] text-text-muted underline decoration-border underline-offset-2 transition hover:text-text"
                                      >
                                        {linkedEvent.title}
                                      </Link>
                                    )}
                                  </div>

                                  <div className="flex shrink-0 items-center gap-2.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setError(null);
                                        setEditingMatch(match);
                                        setModalDefaultEventId(null);
                                        setMatchModalOpen(true);
                                      }}
                                      className="text-[11px] font-medium text-text-muted transition hover:text-text"
                                    >
                                      Editar
                                    </button>
                                    {isAdmin && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setError(null);
                                          setMatchToDelete(match);
                                        }}
                                        className="text-[11px] font-medium text-text-muted transition hover:text-text"
                                      >
                                        Eliminar
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="mt-2 space-y-1">
                                  {match.sides.map((side) => {
                                    const sideName = formatSideDisplayName(
                                      side,
                                      memberById
                                    );
                                    const isWinner =
                                      match.outcome === 'win' && side.is_winner;

                                    return (
                                      <div
                                        key={side.id}
                                        className="flex items-center justify-between gap-2 text-xs"
                                      >
                                        <div className="flex min-w-0 items-center gap-1.5">
                                          {isWinner && (
                                            <span
                                              aria-hidden="true"
                                              className="text-accent-bright"
                                            >
                                              ★
                                            </span>
                                          )}
                                          <span
                                            className={`truncate ${
                                              isWinner
                                                ? 'font-semibold text-text'
                                                : 'text-text-muted'
                                            }`}
                                          >
                                            {sideName}
                                          </span>
                                        </div>
                                        {side.score && (
                                          <span
                                            className={`shrink-0 tabular-nums ${
                                              isWinner
                                                ? 'font-semibold text-text'
                                                : 'text-text-muted'
                                            }`}
                                          >
                                            {side.score}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  })}

                                  {match.outcome === 'draw' && (
                                    <p className="pt-0.5 text-[11px] font-medium text-text-muted">
                                      Empate
                                    </p>
                                  )}
                                </div>

                                {match.note && (
                                  <p className="mt-2 text-xs text-text-muted">
                                    {match.note}
                                  </p>
                                )}
                              </li>
                            );
                          })}
                        </ul>

                        {!isMatchFiltered &&
                          groupYear.items.length > MATCHES_YEAR_LIMIT && (
                            <button
                              type="button"
                              onClick={() =>
                                setMatchYearExpandedLimit((prev) => ({
                                  ...prev,
                                  [groupYear.year]: !limitExpanded,
                                }))
                              }
                              className="mt-1 py-1 text-xs font-medium text-text-muted transition hover:text-text"
                            >
                              {limitExpanded
                                ? 'Ver menos'
                                : `Ver ${hiddenCount} más`}
                            </button>
                          )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      <CreateTournamentModal
        open={tournamentModalOpen}
        groupId={group.id}
        members={members}
        events={events}
        eventsUnavailable={eventsUnavailable}
        existingTournaments={tournaments}
        existingMatches={gameMatches}
        defaultEventId={modalDefaultEventId}
        onCreated={handleTournamentCreated}
        onClose={() => {
          setTournamentModalOpen(false);
          setModalDefaultEventId(null);
        }}
      />

      <GameMatchModal
        open={matchModalOpen}
        groupId={group.id}
        members={members}
        events={events}
        eventsUnavailable={eventsUnavailable}
        existingMatches={gameMatches}
        defaultEventId={modalDefaultEventId}
        initialMatch={editingMatch}
        onSaved={(saved) => {
          setMatchModalOpen(false);
          setEditingMatch(null);
          setModalDefaultEventId(null);
          onGameMatchSaved(saved);
        }}
        onClose={() => {
          setMatchModalOpen(false);
          setEditingMatch(null);
          setModalDefaultEventId(null);
        }}
      />

      {isAdmin && linkingGuestName !== null && (
        <LinkGuestModal
          open={true}
          groupId={group.id}
          guestName={linkingGuestName}
          activeMembers={activeMembers}
          onLinked={handleGuestLinked}
          onClose={() => setLinkingGuestName(null)}
        />
      )}

      <ConfirmDialog
        open={matchToDelete !== null}
        title="Eliminar partida"
        description={
          matchToDelete
            ? `¿Seguro que quieres eliminar la partida de "${matchToDelete.game_name}" (${formatShortDate(matchToDelete.played_at)})?`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingMatch}
        onConfirm={handleConfirmDeleteMatch}
        onClose={() => setMatchToDelete(null)}
      />
    </div>
  );
}
