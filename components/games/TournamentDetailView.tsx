'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computeGroupStandings,
  computeLeagueStandings,
  computeSwissStandings,
  countSeriesWinsFromGames,
  formatEntrantName,
  formatMatchGamesSummary,
  formatMatchSeriesTag,
  getGroupLabel,
  getLosersRoundLabel,
  getMatchBestOf,
  getRoundLabel,
  getTournamentActiveStatusLabel,
  getTournamentChampionEntrants,
  getTournamentChampionSummary,
  getTournamentDefaultBestOf,
  getTournamentFormatLabel,
  getTournamentMatchLabel,
  getTournamentPodium,
  isTournamentCreator,
  parseScoreOrZero,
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
  TournamentMatchGameWinner,
  TournamentSeriesBestOf,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { useGroupContext } from '../group/GroupContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';
import { EditTournamentBracketModal } from './EditTournamentBracketModal';
import { GroupsKnockoutSection } from './GroupsKnockoutSection';
import { LeagueTournamentSection } from './LeagueTournamentSection';
import { RankingTournamentSection } from './RankingTournamentSection';
import { SwissTournamentSection } from './SwissTournamentSection';

type BracketViewMode = 'rounds' | 'tree';
type DoubleSectionTab = 'winners' | 'losers' | 'final';

type DraftSeriesGame = {
  score_a: string;
  score_b: string;
  winner: TournamentMatchGameWinner;
};

export function TournamentDetailView({
  tournamentId,
}: {
  tournamentId: string;
}) {
  const router = useRouter();
  const {
    userId,
    group,
    members,
    mySeat,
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
  const [doubleSection, setDoubleSection] =
    useState<DoubleSectionTab>('winners');
  const [selectedWinnersRound, setSelectedWinnersRound] = useState<number>(1);
  const [selectedLosersRound, setSelectedLosersRound] = useState<number>(1);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);

  // Modal de reporte de cruce
  const [reportingMatch, setReportingMatch] = useState<TournamentMatch | null>(
    null
  );
  const [pickedWinnerId, setPickedWinnerId] = useState<string>('');
  const [pickedIsDraw, setPickedIsDraw] = useState(false);
  const [scoreA, setScoreA] = useState('0');
  const [scoreB, setScoreB] = useState('0');
  const [bestOf, setBestOf] = useState<TournamentSeriesBestOf>(1);
  const [seriesGlobalOnly, setSeriesGlobalOnly] = useState(false);
  const [gameRows, setGameRows] = useState<DraftSeriesGame[]>([]);
  const [savingMatch, setSavingMatch] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);

  // Modal de editar llave / participantes
  const [editBracketOpen, setEditBracketOpen] = useState(false);

  // Finalizar Liga / Suizo con campeón
  const [completingWithChamp, setCompletingWithChamp] = useState(false);

  // Modal de editar metadata
  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [metaName, setMetaName] = useState('');
  const [metaGame, setMetaGame] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [metaEventId, setMetaEventId] = useState('');
  const [metaNote, setMetaNote] = useState('');
  const [confirmDiscardMeta, setConfirmDiscardMeta] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const metaScrollRef = useRef<HTMLElement | null>(null);

  // Reabrir torneo finalizado
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopening, setReopening] = useState(false);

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

  const swissMaxRound = useMemo(
    () =>
      matches
        .filter((m) => m.bracket_side === 'swiss')
        .reduce((max, m) => Math.max(max, m.round), 0),
    [matches]
  );

  const isBracketLike =
    tournament?.mode === 'bracket' ||
    ((tournament?.mode === 'swiss' ||
      tournament?.mode === 'groups_knockout') &&
      tournament.current_stage === 'playoffs');
  const isDouble =
    (tournament?.mode === 'bracket' ||
      (tournament?.mode === 'groups_knockout' &&
        tournament.current_stage === 'playoffs')) &&
    tournament.bracket_style === 'double';
  const totalWinnersRounds = tournament?.total_rounds ?? 1;
  const totalLosersRounds = isDouble
    ? Math.max(0, 2 * (totalWinnersRounds - 1))
    : 0;

  const {
    winnersByRound,
    losersByRound,
    thirdPlaceMatch,
    grandFinalMatch,
    grandFinalResetMatch,
  } = useMemo(() => {
    const wMap = new Map<number, TournamentMatch[]>();
    for (let r = 1; r <= totalWinnersRounds; r++) {
      wMap.set(r, []);
    }
    const lMap = new Map<number, TournamentMatch[]>();
    for (let r = 1; r <= totalLosersRounds; r++) {
      lMap.set(r, []);
    }
    let third: TournamentMatch | null = null;
    let gf: TournamentMatch | null = null;
    let gfReset: TournamentMatch | null = null;

    for (const m of matches) {
      const side = m.bracket_side ?? 'winners';
      if (side === 'winners') {
        const list = wMap.get(m.round) ?? [];
        list.push(m);
        wMap.set(m.round, list);
      } else if (side === 'losers') {
        const list = lMap.get(m.round) ?? [];
        list.push(m);
        lMap.set(m.round, list);
      } else if (side === 'third_place') {
        third = m;
      } else if (side === 'grand_final') {
        gf = m;
      } else if (side === 'grand_final_reset') {
        gfReset = m;
      }
    }

    return {
      winnersByRound: wMap,
      losersByRound: lMap,
      thirdPlaceMatch: third,
      grandFinalMatch: gf,
      grandFinalResetMatch: gfReset,
    };
  }, [matches, totalWinnersRounds, totalLosersRounds]);

  const initializedTournamentRef = useRef<string | null>(null);

  useEffect(() => {
    if (!tournament || !isBracketLike) return;
    const initKey = `${tournament.id}:${tournament.current_stage}`;
    if (initializedTournamentRef.current === initKey) return;
    initializedTournamentRef.current = initKey;

    if (isDouble) {
      if (tournament.status === 'completed') {
        setDoubleSection('final');
        setSelectedWinnersRound(totalWinnersRounds);
        setSelectedLosersRound(Math.max(1, totalLosersRounds));
        return;
      }

      if (
        grandFinalResetMatch?.status === 'pending' ||
        (grandFinalMatch?.status === 'pending' &&
          grandFinalMatch.entrant_a_id &&
          grandFinalMatch.entrant_b_id)
      ) {
        setDoubleSection('final');
        return;
      }

      for (let r = 1; r <= totalWinnersRounds; r++) {
        const list = winnersByRound.get(r) ?? [];
        if (
          list.some(
            (m) => m.status === 'pending' && m.entrant_a_id && m.entrant_b_id
          )
        ) {
          setDoubleSection('winners');
          setSelectedWinnersRound(r);
          return;
        }
      }

      for (let r = 1; r <= totalLosersRounds; r++) {
        const list = losersByRound.get(r) ?? [];
        if (
          list.some(
            (m) => m.status === 'pending' && m.entrant_a_id && m.entrant_b_id
          )
        ) {
          setDoubleSection('losers');
          setSelectedLosersRound(r);
          return;
        }
      }

      setDoubleSection('winners');
      setSelectedWinnersRound(1);
      setSelectedLosersRound(1);
      return;
    }

    if (tournament.status === 'completed') {
      setSelectedWinnersRound(totalWinnersRounds);
      return;
    }
    for (let r = 1; r <= totalWinnersRounds; r++) {
      const list = winnersByRound.get(r) ?? [];
      if (list.some((m) => m.status === 'pending')) {
        setSelectedWinnersRound(r);
        return;
      }
    }
    setSelectedWinnersRound(1);
  }, [
    tournament,
    isBracketLike,
    isDouble,
    totalWinnersRounds,
    totalLosersRounds,
    winnersByRound,
    losersByRound,
    grandFinalMatch,
    grandFinalResetMatch,
  ]);

  const isMetaDirty = useMemo(() => {
    if (!editMetaOpen || !tournament) return false;
    return (
      metaName !== tournament.name ||
      metaGame !== tournament.game_name ||
      metaDate !== tournament.played_at ||
      metaEventId !== (tournament.event_id ?? '') ||
      metaNote !== (tournament.note ?? '')
    );
  }, [
    editMetaOpen,
    tournament,
    metaName,
    metaGame,
    metaDate,
    metaEventId,
    metaNote,
  ]);

  const requestCloseMeta = useCallback(() => {
    if (savingMeta) return;
    if (isMetaDirty) {
      setConfirmDiscardMeta(true);
      metaScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setEditMetaOpen(false);
  }, [savingMeta, isMetaDirty]);

  useEffect(() => {
    if (!reportingMatch && !editMetaOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (reportingMatch && !savingMatch) {
        setReportingMatch(null);
      } else if (editMetaOpen && !savingMeta) {
        if (confirmDiscardMeta) {
          setConfirmDiscardMeta(false);
        } else {
          requestCloseMeta();
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
    reportingMatch,
    savingMatch,
    editMetaOpen,
    savingMeta,
    confirmDiscardMeta,
    requestCloseMeta,
  ]);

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

  const isCreator = isTournamentCreator(tournament, mySeat, userId);
  const canReopen =
    isCreator && tournament.mode !== 'quick' && tournament.status === 'completed';
  const canEditStructure =
    isCreator && tournament.status === 'active' && tournament.mode !== 'quick';
  const canEditBracketLayout =
    tournament.mode === 'bracket' ||
    (tournament.mode === 'swiss' &&
      (tournament.current_stage === 'playoffs' || swissMaxRound <= 1)) ||
    (tournament.mode === 'groups_knockout' &&
      tournament.current_stage === 'playoffs');
  const defaultSeriesBestOf = getTournamentDefaultBestOf(tournament);

  const championSummary = getTournamentChampionSummary(tournament, memberById);
  const championEntrants = getTournamentChampionEntrants(tournament);
  const championName = championSummary?.names ?? null;
  const podium = getTournamentPodium(tournament, matches, memberById);
  const secondName = podium.secondId
    ? formatEntrantName(entrantById.get(podium.secondId), memberById)
    : null;
  const thirdName = podium.thirdId
    ? formatEntrantName(entrantById.get(podium.thirdId), memberById)
    : null;
  const dateLabel = formatEventDateRange(tournament.played_at, null);
  const formatLabel = getTournamentFormatLabel(tournament);

  function canEditMatch(match: TournamentMatch): boolean {
    if (!isCreator || !tournament) return false;
    if (match.status === 'bye' || match.is_bye) return false;
    if (!match.entrant_a_id || !match.entrant_b_id) return false;
    if (tournament.status === 'completed') {
      return match.bracket_side === 'third_place' && match.status === 'pending';
    }
    if (
      (match.bracket_side === 'swiss' || match.bracket_side === 'group') &&
      tournament.current_stage === 'playoffs'
    ) {
      return false;
    }
    return true;
  }

  const reportingAllowsDraw = Boolean(
    reportingMatch &&
      (reportingMatch.bracket_side === 'league' ||
        reportingMatch.bracket_side === 'swiss' ||
        reportingMatch.bracket_side === 'group') &&
      tournament.format_settings?.allow_draws
  );

  function openReportModal(match: TournamentMatch) {
    if (!canEditMatch(match) || !tournament) return;
    setMatchError(null);
    setReportingMatch(match);
    setPickedIsDraw(Boolean(match.is_draw));
    setPickedWinnerId(match.is_draw ? '' : (match.winner_entrant_id ?? ''));
    const nextBestOf = getMatchBestOf(match, tournament);
    setBestOf(nextBestOf);
    const existingGames = Array.isArray(match.games) ? match.games : [];
    const openGlobalOnly =
      nextBestOf === 1 ||
      (match.status === 'completed' && existingGames.length === 0);
    setSeriesGlobalOnly(openGlobalOnly);
    setGameRows(
      existingGames.length > 0
        ? existingGames.map((g) => ({
            score_a: g.score_a || '0',
            score_b: g.score_b || '0',
            winner: g.winner ?? null,
          }))
        : [{ score_a: '0', score_b: '0', winner: null }]
    );
    setScoreA(
      match.status === 'completed' || existingGames.length > 0
        ? (match.score_a ?? '0')
        : '0'
    );
    setScoreB(
      match.status === 'completed' || existingGames.length > 0
        ? (match.score_b ?? '0')
        : '0'
    );
  }

  function applyScoreAutoPick(nextA: string, nextB: string) {
    if (!reportingMatch) return;
    const aIsDefault = nextA.trim() === '' || nextA.trim() === '0';
    const bIsDefault = nextB.trim() === '' || nextB.trim() === '0';
    if (aIsDefault && bIsDefault) return;

    const numA = parseScoreOrZero(nextA);
    const numB = parseScoreOrZero(nextB);
    if (numA === null || numB === null) return;

    if (numA > numB && reportingMatch.entrant_a_id) {
      setPickedIsDraw(false);
      setPickedWinnerId(reportingMatch.entrant_a_id);
    } else if (numB > numA && reportingMatch.entrant_b_id) {
      setPickedIsDraw(false);
      setPickedWinnerId(reportingMatch.entrant_b_id);
    } else if (numA === numB && reportingAllowsDraw) {
      setPickedIsDraw(true);
      setPickedWinnerId('');
    }
  }

  function handleScoreAChange(nextA: string) {
    setScoreA(nextA);
    applyScoreAutoPick(nextA, scoreB);
  }

  function handleScoreBChange(nextB: string) {
    setScoreB(nextB);
    applyScoreAutoPick(scoreA, nextB);
  }

  function stepScore(side: 'a' | 'b', delta: number) {
    const raw = side === 'a' ? scoreA : scoreB;
    const parsed = parseScoreOrZero(raw);
    const base = parsed !== null ? Math.floor(parsed) : 0;
    const nextVal = String(Math.max(0, base + delta));
    if (side === 'a') {
      handleScoreAChange(nextVal);
    } else {
      handleScoreBChange(nextVal);
    }
  }

  function syncSeriesFromGames(nextRows: DraftSeriesGame[]) {
    if (!reportingMatch) return;
    const { winsA, winsB } = countSeriesWinsFromGames(nextRows);
    setScoreA(String(winsA));
    setScoreB(String(winsB));
    if (winsA > winsB && reportingMatch.entrant_a_id) {
      setPickedIsDraw(false);
      setPickedWinnerId(reportingMatch.entrant_a_id);
    } else if (winsB > winsA && reportingMatch.entrant_b_id) {
      setPickedIsDraw(false);
      setPickedWinnerId(reportingMatch.entrant_b_id);
    } else if (winsA === winsB && winsA > 0 && reportingAllowsDraw) {
      setPickedIsDraw(true);
      setPickedWinnerId('');
    }
  }

  function handleGameScoreChange(
    idx: number,
    side: 'a' | 'b',
    rawValue: string
  ) {
    const nextRows = gameRows.map((row, i) => {
      if (i !== idx) return row;
      const nextA = side === 'a' ? rawValue : row.score_a;
      const nextB = side === 'b' ? rawValue : row.score_b;
      const numA = parseScoreOrZero(nextA);
      const numB = parseScoreOrZero(nextB);
      let nextWinner: TournamentMatchGameWinner = row.winner;
      if (numA !== null && numB !== null) {
        if (numA > numB) nextWinner = 'a';
        else if (numB > numA) nextWinner = 'b';
        else nextWinner = null;
      }
      return {
        score_a: nextA,
        score_b: nextB,
        winner: nextWinner,
      };
    });
    setGameRows(nextRows);
    syncSeriesFromGames(nextRows);
  }

  function handleGameWinnerPick(idx: number, side: 'a' | 'b') {
    const nextRows = gameRows.map((row, i) => {
      if (i !== idx) return row;
      return {
        ...row,
        winner: (row.winner === side ? null : side) as TournamentMatchGameWinner,
      };
    });
    setGameRows(nextRows);
    syncSeriesFromGames(nextRows);
  }

  function handleAddGameRow() {
    if (gameRows.length >= bestOf) return;
    setGameRows((prev) => [
      ...prev,
      { score_a: '0', score_b: '0', winner: null },
    ]);
  }

  function handleRemoveGameRow(idx: number) {
    if (gameRows.length <= 1) return;
    const nextRows = gameRows.filter((_, i) => i !== idx);
    setGameRows(nextRows);
    syncSeriesFromGames(nextRows);
  }

  function buildGamesPayload(): {
    game: number;
    score_a: string;
    score_b: string;
    winner: TournamentMatchGameWinner;
  }[] {
    if (bestOf <= 1 || seriesGlobalOnly) return [];
    return gameRows.map((g, idx) => ({
      game: idx + 1,
      score_a: g.score_a.trim() === '' ? '0' : g.score_a.trim(),
      score_b: g.score_b.trim() === '' ? '0' : g.score_b.trim(),
      winner: g.winner,
    }));
  }

  async function handleSavePartialProgress() {
    if (!supabase || !reportingMatch) return;
    const gamesPayload = buildGamesPayload();
    if (gamesPayload.length === 0) return;

    try {
      setSavingMatch(true);
      setMatchError(null);

      await ensureAnonymousSession();

      const { winsA, winsB } = countSeriesWinsFromGames(gameRows);

      const { error: rpcError } = await supabase.rpc(
        'report_tournament_match',
        {
          p_match_id: reportingMatch.id,
          p_winner_entrant_id: null,
          p_score_a: String(winsA),
          p_score_b: String(winsB),
          p_is_draw: false,
          p_best_of: bestOf,
          p_games: gamesPayload,
        }
      );

      if (rpcError) throw rpcError;

      setReportingMatch(null);
      await reload();
    } catch (err) {
      setMatchError(getErrorMessage(err, 'No se pudo guardar el avance.'));
    } finally {
      setSavingMatch(false);
    }
  }

  async function handleSaveMatchResult(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !reportingMatch) return;
    if (!pickedIsDraw && !pickedWinnerId) {
      setMatchError(
        reportingAllowsDraw
          ? 'Elige un ganador o marca empate.'
          : 'Elige quién ganó este cruce.'
      );
      return;
    }

    try {
      setSavingMatch(true);
      setMatchError(null);

      await ensureAnonymousSession();

      const normalizedA = scoreA.trim() === '' ? '0' : scoreA.trim();
      const normalizedB = scoreB.trim() === '' ? '0' : scoreB.trim();
      const gamesPayload = buildGamesPayload();

      const { error: rpcError } = await supabase.rpc(
        'report_tournament_match',
        {
          p_match_id: reportingMatch.id,
          p_winner_entrant_id: pickedIsDraw ? null : pickedWinnerId,
          p_score_a: normalizedA,
          p_score_b: normalizedB,
          p_is_draw: pickedIsDraw,
          p_best_of: bestOf,
          p_games: gamesPayload,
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
          p_is_draw: false,
          p_best_of: null,
          p_games: [],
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

  async function handleCompleteWithChampion(championEntrantId: string) {
    if (!supabase || !tournament) return;
    try {
      setCompletingWithChamp(true);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'complete_tournament_with_champion',
        {
          p_tournament_id: tournament.id,
          p_champion_entrant_id: championEntrantId,
        }
      );

      if (rpcError) throw rpcError;

      onTournamentUpdated(data as Tournament);
      await reload();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo finalizar el torneo.'));
    } finally {
      setCompletingWithChamp(false);
    }
  }

  async function handleConfirmReopen() {
    if (!supabase || !tournament) return;
    try {
      setReopening(true);
      setError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('reopen_tournament', {
        p_tournament_id: tournament.id,
      });

      if (rpcError) throw rpcError;

      setReopenOpen(false);
      await reload();
    } catch (err) {
      setReopenOpen(false);
      setError(getErrorMessage(err, 'No se pudo reabrir el torneo.'));
    } finally {
      setReopening(false);
    }
  }

  function openEditMeta() {
    if (!tournament || !isCreator) return;
    setMetaName(tournament.name);
    setMetaGame(tournament.game_name);
    setMetaDate(tournament.played_at);
    setMetaEventId(tournament.event_id ?? '');
    setMetaNote(tournament.note ?? '');
    setConfirmDiscardMeta(false);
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
      setConfirmDiscardMeta(false);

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

    const seriesSuffix =
      defaultSeriesBestOf > 1 ? ` · Bo${defaultSeriesBestOf}` : '';
    const lines = [
      `Torneo en ${group.name}: ${tournament.name} (${tournament.game_name} · ${formatLabel}${seriesSuffix})`,
    ];

    if (tournament.mode === 'league') {
      const league = computeLeagueStandings(tournament, matches, memberById);
      if (championName) {
        lines.push(`Campeón: ${championName}`);
      }
      for (const row of league.rows.slice(0, 5)) {
        lines.push(`${row.rank}° ${row.label} — ${row.points} pts`);
      }
    } else if (tournament.mode === 'swiss') {
      const swiss = computeSwissStandings(tournament, matches, memberById);
      if (championName) {
        lines.push(`1° ${championName}`);
        if (secondName) lines.push(`2° ${secondName}`);
        if (thirdName) lines.push(`3° ${thirdName}`);
      } else {
        for (const row of swiss.rows.slice(0, 5)) {
          const rec = swiss.allowDraws
            ? `${row.wins}-${row.draws}-${row.losses}`
            : `${row.wins}-${row.losses}`;
          lines.push(`${row.rank}° ${row.label} (${rec})`);
        }
      }
    } else if (tournament.mode === 'groups_knockout') {
      if (championSummary) {
        const finalMatch =
          grandFinalResetMatch ??
          grandFinalMatch ??
          matches.find(
            (m) =>
              m.bracket_side === 'winners' &&
              m.round === totalWinnersRounds &&
              m.status === 'completed'
          );
        const finalGames = formatMatchGamesSummary(finalMatch?.games);
        lines.push(
          championSummary.isCoChampion
            ? `${championSummary.label}: ${championSummary.names}`
            : `1° ${championSummary.names}${finalGames ? ` (${finalGames})` : ''}`
        );
        if (secondName) lines.push(`2° ${secondName}`);
        if (thirdName) lines.push(`3° ${thirdName}`);
      } else if (tournament.current_stage === 'playoffs') {
        lines.push(
          `Playoffs · Top ${tournament.format_settings?.playoff_size ?? tournament.bracket_size ?? ''}`
        );
        if (thirdName) lines.push(`3° ${thirdName}`);
      } else {
        const activeLabel = getTournamentActiveStatusLabel(tournament, matches);
        lines.push(activeLabel);
        const gc = tournament.format_settings?.group_count ?? 2;
        if (gc <= 1) {
          const table = computeGroupStandings(
            tournament,
            matches,
            0,
            memberById
          );
          for (const row of table.rows.slice(0, 5)) {
            lines.push(`${row.rank}° ${row.label} — ${row.points} pts`);
          }
        } else {
          for (let g = 0; g < Math.min(gc, 4); g++) {
            const table = computeGroupStandings(
              tournament,
              matches,
              g,
              memberById
            );
            const leader = table.rows[0];
            if (leader) {
              lines.push(
                `${getGroupLabel(g, gc)}: 1° ${leader.label} (${leader.points} pts)`
              );
            }
          }
        }
      }
    } else if (tournament.mode === 'ranking') {
      if (championSummary) {
        lines.push(`${championSummary.label}: ${championSummary.names}`);
      }
      const list = tournament.standings ?? [];
      for (const row of list.slice(0, 5)) {
        const label = formatEntrantName(
          entrantById.get(row.entrant_id),
          memberById
        );
        lines.push(
          row.score_text
            ? `${row.rank}° ${label} — ${row.score_text}`
            : `${row.rank}° ${label}`
        );
      }
    } else if (championSummary) {
      const finalMatch =
        grandFinalResetMatch ??
        grandFinalMatch ??
        matches.find(
          (m) =>
            m.bracket_side === 'winners' &&
            m.round === totalWinnersRounds &&
            m.status === 'completed'
        );
      const finalGames = formatMatchGamesSummary(finalMatch?.games);
      lines.push(
        championSummary.isCoChampion
          ? `${championSummary.label}: ${championSummary.names}`
          : `1° ${championSummary.names}${finalGames ? ` (${finalGames})` : ''}`
      );
      if (secondName) lines.push(`2° ${secondName}`);
      if (thirdName) lines.push(`3° ${thirdName}`);
    } else {
      lines.push(
        `En curso · ${tournament.entrants.length} ${
          tournament.entry_type === 'team' ? 'equipos' : 'participantes'
        }`
      );
      if (thirdName) lines.push(`3° ${thirdName}`);
    }

    lines.push(link);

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

  function getDirectPassDestinationLabel(match: TournamentMatch): string {
    if (match.bracket_side === 'winners' && match.round < totalWinnersRounds) {
      const nextRound = match.round + 1;
      const nextLabel =
        isDouble && nextRound === totalWinnersRounds
          ? 'Final Ganadores'
          : getRoundLabel(nextRound, totalWinnersRounds);
      return `Pasa directo a ${nextLabel}`;
    }
    if (match.bracket_side === 'losers' && match.round < totalLosersRounds) {
      return `Pasa directo a ${getLosersRoundLabel(
        match.round + 1,
        totalLosersRounds
      )}`;
    }
    return 'Pasa directo';
  }

  function renderMatchCard(
    match: TournamentMatch,
    options: { compact?: boolean; tag?: string | null } = {}
  ) {
    const { compact = false, tag = null } = options;
    const isDirectPass = match.status === 'bye' || match.is_bye;
    const isEmptyDoublePass =
      isDirectPass && !match.entrant_a_id && !match.entrant_b_id;

    if (isEmptyDoublePass) {
      if (!compact) return null;
      return <div key={match.id} className="h-[58px]" aria-hidden="true" />;
    }

    if (isDirectPass) {
      const presentId = match.entrant_a_id ?? match.entrant_b_id;
      const presentName = renderEntrantLabel(presentId);

      if (compact) {
        return (
          <div
            key={match.id}
            className="rounded-xl border border-border/50 bg-surface/50 px-2.5 py-2"
          >
            <p className="truncate text-xs font-medium text-text/90">
              {presentName}
            </p>
            <p className="mt-0.5 text-[10px] text-text-muted">Pasa directo</p>
          </div>
        );
      }

      return (
        <div
          key={match.id}
          className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-surface/50 px-3.5 py-2.5 text-xs"
        >
          <span className="truncate font-medium text-text/90">
            {presentName}
          </span>
          <span className="shrink-0 text-[11px] text-text-muted">
            {getDirectPassDestinationLabel(match)}
          </span>
        </div>
      );
    }

    const editable = canEditMatch(match);
    const isCompleted = match.status === 'completed';
    const hasPendingDirectPassSlot = match.slot_a_is_bye || match.slot_b_is_bye;

    const nameA = match.entrant_a_id
      ? renderEntrantLabel(match.entrant_a_id)
      : match.slot_a_is_bye
        ? 'Sin rival (pasa directo)'
        : 'Por definir';
    const nameB = match.entrant_b_id
      ? renderEntrantLabel(match.entrant_b_id)
      : match.slot_b_is_bye
        ? 'Sin rival (pasa directo)'
        : 'Por definir';

    const winA = isCompleted && match.winner_entrant_id === match.entrant_a_id;
    const winB = isCompleted && match.winner_entrant_id === match.entrant_b_id;

    const footerText = !compact
      ? editable
        ? isCompleted
          ? 'Editar resultado'
          : 'Tocar para cargar ganador'
        : hasPendingDirectPassSlot
          ? 'Pasa directo al definirse'
          : !match.entrant_a_id || !match.entrant_b_id
            ? 'Esperando rival'
            : null
      : null;

    const seriesTag = formatMatchSeriesTag(match);
    const gamesSummary = formatMatchGamesSummary(match.games);
    const hasPartialProgress = !isCompleted && Boolean(gamesSummary);

    const innerContent = (
      <>
        {(tag || seriesTag || hasPartialProgress) && (
          <div className="mb-1.5 flex items-center justify-between gap-1.5">
            <span className="truncate text-[10px] font-semibold tracking-wide text-text-muted uppercase">
              {tag ?? (hasPartialProgress ? 'En juego' : '')}
            </span>
            {seriesTag && (
              <span className="shrink-0 rounded border border-border/80 bg-surface-elevated px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-text-muted">
                {seriesTag}
              </span>
            )}
          </div>
        )}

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

        {!compact && gamesSummary && (
          <p className="mt-1.5 truncate text-[11px] tabular-nums text-text-muted">
            ({gamesSummary})
          </p>
        )}

        {footerText && (
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-muted">
            <span>{footerText}</span>
          </div>
        )}
      </>
    );

    if (editable) {
      return (
        <button
          key={match.id}
          type="button"
          onClick={() => openReportModal(match)}
          className={`block w-full rounded-xl border border-border bg-surface text-left transition hover:border-text-muted/50 active:scale-[0.99] ${
            compact ? 'px-2.5 py-2' : 'px-3.5 py-2.5'
          }`}
        >
          {innerContent}
        </button>
      );
    }

    return (
      <div
        key={match.id}
        className={`block w-full rounded-xl border text-left ${
          compact ? 'px-2.5 py-2' : 'px-3.5 py-2.5'
        } ${
          isCompleted
            ? 'border-border/70 bg-surface'
            : 'border-border/60 bg-surface/60 opacity-80'
        }`}
      >
        {innerContent}
      </div>
    );
  }

  function renderTreeColumns(
    roundMap: Map<number, TournamentMatch[]>,
    count: number,
    labelForRound: (r: number) => string,
    connectLastRound = false
  ) {
    return (
      <div className="overflow-x-auto rounded-2xl border border-border bg-bg/50 p-3">
        <div className="flex min-w-max items-stretch gap-5">
          {Array.from({ length: count }, (_, i) => i + 1).map((r) => {
            const roundMatches = roundMap.get(r) ?? [];
            const hasConnector = r < count || connectLastRound;
            return (
              <div key={r} className="flex w-44 shrink-0 flex-col">
                <p className="mb-2.5 text-center text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                  {labelForRound(r)}
                </p>
                <div className="flex flex-1 flex-col justify-around gap-3">
                  {roundMatches.map((m) => {
                    const isEmptyDoublePass =
                      (m.status === 'bye' || m.is_bye) &&
                      !m.entrant_a_id &&
                      !m.entrant_b_id;
                    return (
                      <div key={m.id} className="relative">
                        {renderMatchCard(m, { compact: true })}
                        {hasConnector && !isEmptyDoublePass && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-1/2 -right-5 h-px w-5 bg-border"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const visibleWinnersRoundMatches = (
    winnersByRound.get(selectedWinnersRound) ?? []
  ).filter(
    (m) =>
      !((m.status === 'bye' || m.is_bye) && !m.entrant_a_id && !m.entrant_b_id)
  );

  const visibleLosersRoundMatches = (
    losersByRound.get(selectedLosersRound) ?? []
  ).filter(
    (m) =>
      !((m.status === 'bye' || m.is_bye) && !m.entrant_a_id && !m.entrant_b_id)
  );

  function renderBracketView() {
    return (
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

        {!isDouble ? (
          viewMode === 'rounds' ? (
            <div className="space-y-3">
              {totalWinnersRounds > 1 && (
                <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                  {Array.from(
                    { length: totalWinnersRounds },
                    (_, i) => i + 1
                  ).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setSelectedWinnersRound(r)}
                      className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                        selectedWinnersRound === r
                          ? 'border-border bg-surface-elevated text-text'
                          : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                      }`}
                    >
                      {getRoundLabel(r, totalWinnersRounds)}
                    </button>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                {visibleWinnersRoundMatches.map((m) => renderMatchCard(m))}
              </div>

              {selectedWinnersRound === totalWinnersRounds &&
                thirdPlaceMatch && (
                  <div className="space-y-2 pt-1">
                    <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                      3° puesto
                    </p>
                    {renderMatchCard(thirdPlaceMatch)}
                  </div>
                )}
            </div>
          ) : (
            <div className="space-y-3">
              {renderTreeColumns(winnersByRound, totalWinnersRounds, (r) =>
                getRoundLabel(r, totalWinnersRounds)
              )}

              {thirdPlaceMatch && (
                <div className="space-y-2 rounded-2xl border border-border bg-bg/50 p-3">
                  <p className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                    3° puesto
                  </p>
                  <div className="max-w-xs">
                    {renderMatchCard(thirdPlaceMatch, { compact: false })}
                  </div>
                </div>
              )}
            </div>
          )
        ) : viewMode === 'rounds' ? (
          <div className="space-y-3">
            <div
              role="tablist"
              aria-label="Secciones de doble eliminación"
              className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-bg/70 p-1"
            >
              {(
                [
                  { id: 'winners', label: 'Ganadores' },
                  { id: 'losers', label: 'Perdedores' },
                  { id: 'final', label: 'Final' },
                ] as const
              ).map((sec) => {
                const active = doubleSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setDoubleSection(sec.id)}
                    className={`rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'border-border bg-surface-elevated text-text'
                        : 'border-transparent text-text-muted hover:text-text'
                    }`}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </div>

            {doubleSection === 'winners' && (
              <div className="space-y-3">
                <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                  {Array.from(
                    { length: totalWinnersRounds },
                    (_, i) => i + 1
                  ).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setSelectedWinnersRound(r)}
                      className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                        selectedWinnersRound === r
                          ? 'border-border bg-surface-elevated text-text'
                          : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                      }`}
                    >
                      {r === totalWinnersRounds
                        ? 'Final Ganadores'
                        : getRoundLabel(r, totalWinnersRounds)}
                    </button>
                  ))}
                </div>
                <div className="space-y-2">
                  {visibleWinnersRoundMatches.map((m) => renderMatchCard(m))}
                </div>
              </div>
            )}

            {doubleSection === 'losers' && (
              <div className="space-y-3">
                <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                  {Array.from(
                    { length: totalLosersRounds },
                    (_, i) => i + 1
                  ).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setSelectedLosersRound(r)}
                      className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                        selectedLosersRound === r
                          ? 'border-border bg-surface-elevated text-text'
                          : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                      }`}
                    >
                      {r === totalLosersRounds
                        ? 'Final'
                        : r === totalLosersRounds - 1 && totalLosersRounds >= 2
                          ? 'Semis'
                          : `R${r}`}
                    </button>
                  ))}
                </div>
                {visibleLosersRoundMatches.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-text-muted">
                    Sin cruces en esta ronda.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {visibleLosersRoundMatches.map((m) =>
                      renderMatchCard(m, { tag: 'Perdedores' })
                    )}
                  </div>
                )}
              </div>
            )}

            {doubleSection === 'final' && (
              <div className="space-y-3">
                {grandFinalMatch &&
                  renderMatchCard(grandFinalMatch, { tag: 'Gran Final' })}
                {grandFinalResetMatch &&
                  renderMatchCard(grandFinalResetMatch, {
                    tag: 'Reset · Desempate',
                  })}
                {!grandFinalResetMatch &&
                  tournament.grand_final_reset &&
                  tournament.status === 'active' && (
                    <p className="px-1 text-[11px] text-text-muted">
                      Si gana quien viene de perdedores, se habilita el
                      desempate (reset).
                    </p>
                  )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                Llave de ganadores
              </p>
              {renderTreeColumns(winnersByRound, totalWinnersRounds, (r) =>
                r === totalWinnersRounds
                  ? 'Final Ganadores'
                  : getRoundLabel(r, totalWinnersRounds)
              )}
            </div>

            {totalLosersRounds > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold tracking-wide text-text-muted uppercase">
                  Llave de perdedores
                </p>
                {renderTreeColumns(losersByRound, totalLosersRounds, (r) =>
                  getLosersRoundLabel(r, totalLosersRounds)
                )}
              </div>
            )}

            {grandFinalMatch && (
              <div className="space-y-2 rounded-2xl border border-border bg-bg/50 p-3">
                <p className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                  Gran Final
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {renderMatchCard(grandFinalMatch, { tag: 'Gran Final' })}
                  {grandFinalResetMatch &&
                    renderMatchCard(grandFinalResetMatch, {
                      tag: 'Reset · Desempate',
                    })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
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
              <span>· {formatLabel}</span>
              {defaultSeriesBestOf > 1 && (
                <span className="tabular-nums">· Bo{defaultSeriesBestOf}</span>
              )}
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
            <p className="mt-0.5 text-[11px] text-text-muted">
              Organiza: {tournament.created_by_name}
            </p>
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

        {championSummary && (
          <div className="mt-3.5 space-y-2 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {championEntrants.length > 0 && (
                  <div className="flex shrink-0 -space-x-1.5">
                    {championEntrants.slice(0, 3).map((ce) => {
                      const fp = ce.players[0];
                      if (!fp) return null;
                      return (
                        <MemberAvatar
                          key={ce.id}
                          name={fp.display_name}
                          seed={fp.member_id ?? fp.display_name}
                          size="xs"
                          claimed={
                            fp.member_id === null
                              ? false
                              : (memberById.get(fp.member_id)?.user_id ??
                                  null) !== null
                          }
                        />
                      );
                    })}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold tracking-wide text-accent-bright uppercase">
                    {championSummary.isCoChampion
                      ? '1° Co-campeones'
                      : '1° Campeón'}
                  </p>
                  <p className="truncate font-display text-sm font-bold text-text">
                    {championSummary.names}
                  </p>
                </div>
              </div>
              <span className="shrink-0 text-[10px] font-medium text-text-muted">
                Finalizado
              </span>
            </div>

            {(secondName || thirdName) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-accent/20 pt-2 text-xs text-text-muted">
                {secondName && (
                  <span className="truncate">
                    <strong className="font-semibold text-text/90">2°</strong>{' '}
                    {secondName}
                  </span>
                )}
                {thirdName && (
                  <span className="truncate">
                    <strong className="font-semibold text-text/90">3°</strong>{' '}
                    {thirdName}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {!championName && thirdName && (
          <div className="mt-3 rounded-xl border border-border/70 bg-bg/50 px-3 py-2 text-xs text-text-muted">
            <strong className="font-semibold text-text">3° puesto:</strong>{' '}
            {thirdName}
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

          {isCreator && (
            <div className="flex flex-wrap items-center gap-3">
              {canReopen && (
                <button
                  type="button"
                  onClick={() => setReopenOpen(true)}
                  className="text-xs font-medium text-accent-bright transition hover:brightness-110"
                >
                  Reabrir torneo
                </button>
              )}
              {canEditStructure && (
                <button
                  type="button"
                  onClick={() => setEditBracketOpen(true)}
                  className="text-xs font-medium text-text transition hover:text-accent-bright"
                >
                  {canEditBracketLayout
                    ? 'Editar llave'
                    : 'Editar participantes'}
                </button>
              )}
              <button
                type="button"
                onClick={openEditMeta}
                className="text-xs font-medium text-text-muted transition hover:text-text"
              >
                Editar
              </button>
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                className="text-xs font-medium text-text-muted transition hover:text-text"
              >
                Eliminar
              </button>
            </div>
          )}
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
                          seed={
                            firstPlayer.member_id ?? firstPlayer.display_name
                          }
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
      ) : tournament.mode === 'league' ? (
        <LeagueTournamentSection
          tournament={tournament}
          matches={matches}
          memberById={memberById}
          entrantById={entrantById}
          isCreator={isCreator}
          completing={completingWithChamp}
          onSelectMatch={openReportModal}
          onCompleteWithChampion={handleCompleteWithChampion}
        />
      ) : tournament.mode === 'swiss' ? (
        <SwissTournamentSection
          tournament={tournament}
          matches={matches}
          memberById={memberById}
          entrantById={entrantById}
          isCreator={isCreator}
          completing={completingWithChamp}
          onSelectMatch={openReportModal}
          onCompleteWithChampion={handleCompleteWithChampion}
          onReload={reload}
          onError={setError}
          renderPlayoffsBracket={renderBracketView}
        />
      ) : tournament.mode === 'groups_knockout' ? (
        <GroupsKnockoutSection
          tournament={tournament}
          matches={matches}
          memberById={memberById}
          entrantById={entrantById}
          isCreator={isCreator}
          onSelectMatch={openReportModal}
          onReload={reload}
          onError={setError}
          renderPlayoffsBracket={renderBracketView}
        />
      ) : tournament.mode === 'ranking' ? (
        <RankingTournamentSection
          tournament={tournament}
          memberById={memberById}
          entrantById={entrantById}
          isCreator={isCreator}
          onUpdated={onTournamentUpdated}
        />
      ) : (
        renderBracketView()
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
                  {getTournamentMatchLabel(
                    reportingMatch,
                    totalWinnersRounds,
                    totalLosersRounds,
                    isDouble,
                    tournament.format_settings?.group_count ?? 2
                  )}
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
                {/* Selector de serie: Único | Bo3 | Bo5 */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-text-muted">
                      Serie
                    </span>
                    <div
                      role="tablist"
                      aria-label="Tipo de serie"
                      className="inline-flex rounded-lg border border-border bg-bg/70 p-0.5 text-[11px]"
                    >
                      {(
                        [
                          { value: 1 as const, label: 'Único' },
                          { value: 3 as const, label: 'Bo3' },
                          { value: 5 as const, label: 'Bo5' },
                        ]
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="tab"
                          aria-selected={bestOf === opt.value}
                          onClick={() => {
                            setBestOf(opt.value);
                            if (opt.value === 1) {
                              setSeriesGlobalOnly(true);
                            } else {
                              setSeriesGlobalOnly(false);
                              setGameRows((prev) => {
                                const sliced = prev.slice(0, opt.value);
                                return sliced.length > 0
                                  ? sliced
                                  : [{ score_a: '0', score_b: '0', winner: null }];
                              });
                            }
                          }}
                          className={`rounded-md px-2.5 py-1 font-semibold transition ${
                            bestOf === opt.value
                              ? 'bg-surface-elevated text-text'
                              : 'text-text-muted hover:text-text'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {bestOf > 1 && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setSeriesGlobalOnly((prev) => !prev)}
                        className="text-[11px] font-medium text-text-muted underline decoration-border underline-offset-2 transition hover:text-text"
                      >
                        {seriesGlobalOnly ? 'Cargar por partido' : 'Solo global'}
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {[
                    {
                      side: 'a' as const,
                      entrantId: reportingMatch.entrant_a_id!,
                      score: scoreA,
                      onScoreChange: handleScoreAChange,
                    },
                    {
                      side: 'b' as const,
                      entrantId: reportingMatch.entrant_b_id!,
                      score: scoreB,
                      onScoreChange: handleScoreBChange,
                    },
                  ].map(({ side, entrantId, score, onScoreChange }) => {
                    const selected =
                      !pickedIsDraw && pickedWinnerId === entrantId;
                    const label = renderEntrantLabel(entrantId);
                    const parsedCurrent = parseScoreOrZero(score);
                    const canDecrement =
                      parsedCurrent === null ? false : parsedCurrent > 0;
                    const perGameMode = bestOf > 1 && !seriesGlobalOnly;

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
                          onClick={() => {
                            setPickedIsDraw(false);
                            setPickedWinnerId(entrantId);
                          }}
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

                        {perGameMode ? (
                          <span className="w-8 shrink-0 text-center font-display text-base font-bold tabular-nums text-text">
                            {score}
                          </span>
                        ) : (
                          <div className="flex shrink-0 items-center gap-1">
                            {bestOf > 1 && (
                              <button
                                type="button"
                                aria-label={`Restar punto a ${label}`}
                                disabled={!canDecrement}
                                onClick={() => stepScore(side, -1)}
                                className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text transition hover:border-text-muted/60 disabled:opacity-40"
                              >
                                −
                              </button>
                            )}
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Marcador de ${label}`}
                              value={score}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => onScoreChange(e.target.value)}
                              maxLength={16}
                              placeholder="0"
                              className={`rounded-lg border border-border bg-surface-elevated py-1.5 text-center text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none ${
                                bestOf > 1 ? 'w-11 px-1' : 'w-14 px-2'
                              }`}
                            />
                            {bestOf > 1 && (
                              <button
                                type="button"
                                aria-label={`Sumar punto a ${label}`}
                                onClick={() => stepScore(side, 1)}
                                className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text transition hover:border-text-muted/60"
                              >
                                +
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Filas por partido (Bo3 / Bo5 cuando no es Solo global) */}
                  {bestOf > 1 && !seriesGlobalOnly && (
                    <div className="space-y-2 rounded-xl border border-border bg-bg/50 p-3">
                      <div className="flex items-center justify-between text-[11px] text-text-muted">
                        <span>Partidos</span>
                        <span className="tabular-nums">
                          {gameRows.length}/{bestOf}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {gameRows.map((row, idx) => (
                          <div
                            key={idx}
                            className="flex items-center gap-1.5 text-xs"
                          >
                            <span className="w-6 shrink-0 text-[11px] font-medium tabular-nums text-text-muted">
                              P{idx + 1}
                            </span>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Partido ${idx + 1} marcador A`}
                              value={row.score_a}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) =>
                                handleGameScoreChange(idx, 'a', e.target.value)
                              }
                              maxLength={16}
                              placeholder="0"
                              className="w-11 shrink-0 rounded-lg border border-border bg-surface-elevated px-1.5 py-1 text-center text-xs tabular-nums text-text focus:border-accent-bright focus:outline-none"
                            />
                            <span className="text-[10px] text-text-muted">-</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Partido ${idx + 1} marcador B`}
                              value={row.score_b}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) =>
                                handleGameScoreChange(idx, 'b', e.target.value)
                              }
                              maxLength={16}
                              placeholder="0"
                              className="w-11 shrink-0 rounded-lg border border-border bg-surface-elevated px-1.5 py-1 text-center text-xs tabular-nums text-text focus:border-accent-bright focus:outline-none"
                            />
                            <div className="ml-auto inline-flex shrink-0 rounded-lg border border-border bg-surface p-0.5 text-[10px]">
                              <button
                                type="button"
                                aria-label={`Ganó A partido ${idx + 1}`}
                                onClick={() => handleGameWinnerPick(idx, 'a')}
                                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                  row.winner === 'a'
                                    ? 'bg-accent text-accent-text'
                                    : 'text-text-muted hover:text-text'
                                }`}
                              >
                                A
                              </button>
                              <button
                                type="button"
                                aria-label={`Ganó B partido ${idx + 1}`}
                                onClick={() => handleGameWinnerPick(idx, 'b')}
                                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                                  row.winner === 'b'
                                    ? 'bg-accent text-accent-text'
                                    : 'text-text-muted hover:text-text'
                                }`}
                              >
                                B
                              </button>
                            </div>
                            {gameRows.length > 1 && (
                              <button
                                type="button"
                                aria-label={`Quitar partido ${idx + 1}`}
                                onClick={() => handleRemoveGameRow(idx)}
                                className="shrink-0 px-0.5 text-xs text-text-muted hover:text-text"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {gameRows.length < bestOf && (
                        <button
                          type="button"
                          onClick={handleAddGameRow}
                          className="w-full rounded-lg border border-dashed border-border py-1.5 text-[11px] font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                        >
                          + Partido {gameRows.length + 1}
                        </button>
                      )}
                    </div>
                  )}

                  {reportingAllowsDraw && (
                    <button
                      type="button"
                      onClick={() => {
                        setPickedIsDraw(true);
                        setPickedWinnerId('');
                      }}
                      className={`w-full rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        pickedIsDraw
                          ? 'border-accent-bright bg-accent/15 text-text'
                          : 'border-border bg-bg/60 text-text-muted hover:text-text'
                      }`}
                    >
                      {pickedIsDraw ? 'Empate ✓' : 'Empate'}
                    </button>
                  )}
                </div>

                {bestOf > 1 &&
                  !seriesGlobalOnly &&
                  reportingMatch.status === 'pending' && (
                    <button
                      type="button"
                      disabled={savingMatch}
                      onClick={handleSavePartialProgress}
                      className="w-full rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-50"
                    >
                      {savingMatch ? 'Guardando...' : 'Guardar avance'}
                    </button>
                  )}

                <button
                  type="submit"
                  disabled={savingMatch || (!pickedWinnerId && !pickedIsDraw)}
                  className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                >
                  {savingMatch ? 'Guardando...' : 'Guardar resultado'}
                </button>

                {(reportingMatch.status === 'completed' ||
                  reportingMatch.games.length > 0) && (
                  <button
                    type="button"
                    disabled={savingMatch}
                    onClick={handleUndoMatchResult}
                    className="w-full rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
                  >
                    {reportingMatch.status === 'completed'
                      ? 'Deshacer resultado'
                      : 'Borrar avance'}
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
              if (e.target === e.currentTarget) {
                requestCloseMeta();
              }
            }}
          >
            <section
              ref={metaScrollRef}
              className="max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
            >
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
                  onClick={requestCloseMeta}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {confirmDiscardMeta && (
                <div className="sticky top-0 z-10 mb-3 rounded-xl border border-danger/50 bg-surface-elevated p-3 shadow-lg">
                  <p className="text-xs font-semibold text-text">
                    ¿Descartar los cambios?
                  </p>
                  <div className="mt-2.5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardMeta(false)}
                      className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50"
                    >
                      Seguir editando
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDiscardMeta(false);
                        setEditMetaOpen(false);
                      }}
                      className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              )}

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
                    onClick={requestCloseMeta}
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

      {canEditStructure && (
        <EditTournamentBracketModal
          open={editBracketOpen}
          tournament={tournament}
          matches={matches}
          members={members}
          onSaved={reload}
          onClose={() => setEditBracketOpen(false)}
        />
      )}

      <ConfirmDialog
        open={reopenOpen}
        title="Reabrir torneo"
        description={
          isBracketLike
            ? 'La final vuelve a quedar pendiente para poder corregir resultados.'
            : 'El torneo vuelve a quedar en curso para poder editar resultados.'
        }
        confirmLabel="Sí, reabrir"
        tone="neutral"
        loading={reopening}
        onConfirm={handleConfirmReopen}
        onClose={() => setReopenOpen(false)}
      />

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
