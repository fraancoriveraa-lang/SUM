'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  calculateBracketSize,
  computeGroupStandings,
  formatEntrantName,
  formatMatchGamesSummary,
  formatMatchSeriesTag,
  getGroupLabel,
  proposeGroupPlayoffPairs,
} from '../../lib/games';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Member,
  Tournament,
  TournamentBracketStyle,
  TournamentEntrant,
  TournamentMatch,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { EditScheduleModal } from './EditScheduleModal';

type GroupsViewTab = 'groups' | 'matches' | 'playoffs';

type GroupsKnockoutSectionProps = {
  tournament: Tournament;
  matches: TournamentMatch[];
  memberById: Map<string, Member>;
  entrantById: Map<string, TournamentEntrant>;
  isCreator: boolean;
  onSelectMatch: (match: TournamentMatch) => void;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
  renderPlayoffsBracket: () => ReactNode;
};

type EditablePair = {
  a: string;
  b: string;
};

function shuffleIds(ids: string[]): string[] {
  const arr = [...ids];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildBalancedGroups(ids: string[], groupCount: number): string[][] {
  const out: string[][] = Array.from({ length: groupCount }, () => []);
  ids.forEach((id, idx) => {
    out[idx % groupCount].push(id);
  });
  return out;
}

export function GroupsKnockoutSection({
  tournament,
  matches,
  memberById,
  entrantById,
  isCreator,
  onSelectMatch,
  onReload,
  onError,
  renderPlayoffsBracket,
}: GroupsKnockoutSectionProps) {
  const [mounted, setMounted] = useState(false);
  const [viewTab, setViewTab] = useState<GroupsViewTab>(() =>
    tournament.current_stage === 'playoffs' ? 'playoffs' : 'groups'
  );
  const [selectedGroupIdx, setSelectedGroupIdx] = useState(0);
  const [selectedRoundByGroup, setSelectedRoundByGroup] = useState<
    Record<number, number>
  >({});

  // Modal: Editar grupos (0 partidos jugados)
  const [editGroupsOpen, setEditGroupsOpen] = useState(false);
  const [draftGroups, setDraftGroups] = useState<string[][]>([]);
  const [initialGroupsSnap, setInitialGroupsSnap] = useState('');
  const [confirmDiscardGroups, setConfirmDiscardGroups] = useState(false);
  const [savingGroups, setSavingGroups] = useState(false);
  const [groupsModalError, setGroupsModalError] = useState<string | null>(null);
  const groupsScrollRef = useRef<HTMLElement | null>(null);

  // Modal: Armar Playoffs
  const [playoffsModalOpen, setPlayoffsModalOpen] = useState(false);
  const [playoffPairs, setPlayoffPairs] = useState<EditablePair[]>([]);
  const [playoffStyle, setPlayoffStyle] =
    useState<TournamentBracketStyle>('single');
  const [playoffThird, setPlayoffThird] = useState(false);
  const [playoffReset, setPlayoffReset] = useState(true);
  const [initialPlayoffsSnap, setInitialPlayoffsSnap] = useState('');
  const [confirmDiscardPlayoffs, setConfirmDiscardPlayoffs] = useState(false);
  const [startingPlayoffs, setStartingPlayoffs] = useState(false);
  const [playoffsError, setPlayoffsError] = useState<string | null>(null);
  const playoffsScrollRef = useRef<HTMLElement | null>(null);

  // Confirmar cancelar playoffs
  const [undoPlayoffsOpen, setUndoPlayoffsOpen] = useState(false);
  const [undoingPlayoffs, setUndoingPlayoffs] = useState(false);

  // Modal: Editar fechas en fase de grupos
  const [editScheduleOpen, setEditScheduleOpen] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const settings = tournament.format_settings ?? {};
  const groupCount = settings.group_count ?? 2;
  const qualifiersPerGroup = settings.qualifiers_per_group ?? 2;
  const playoffSize = Math.max(
    2,
    Math.min(16, settings.playoff_size ?? groupCount * qualifiersPerGroup)
  );
  const playoffBracketSize = calculateBracketSize(playoffSize);
  const playoffHasDirectPasses = playoffBracketSize > playoffSize;

  const isPlayoffsStage = tournament.current_stage === 'playoffs';
  const prevStageRef = useRef<{ id: string; stage: Tournament['current_stage'] }>({
    id: tournament.id,
    stage: tournament.current_stage,
  });

  useEffect(() => {
    const prev = prevStageRef.current;
    if (prev.id !== tournament.id) {
      prevStageRef.current = { id: tournament.id, stage: tournament.current_stage };
      setViewTab(tournament.current_stage === 'playoffs' ? 'playoffs' : 'groups');
      return;
    }
    if (prev.stage !== tournament.current_stage) {
      prevStageRef.current = { id: tournament.id, stage: tournament.current_stage };
      if (tournament.current_stage === 'playoffs') {
        setViewTab('playoffs');
      } else {
        setViewTab('groups');
      }
    }
  }, [tournament.id, tournament.current_stage]);

  const groupMatches = useMemo(
    () =>
      matches
        .filter((m) => m.bracket_side === 'group')
        .sort(
          (a, b) =>
            (a.group_index ?? 0) - (b.group_index ?? 0) ||
            a.round - b.round ||
            a.match_index - b.match_index
        ),
    [matches]
  );

  const groupStandings = useMemo(() => {
    const list = [];
    for (let g = 0; g < groupCount; g++) {
      list.push(computeGroupStandings(tournament, matches, g, memberById));
    }
    return list;
  }, [tournament, matches, groupCount, memberById]);

  const { totalGroupMatches, completedGroupMatches, allGroupsCompleted } =
    useMemo(() => {
      let total = 0;
      let completed = 0;
      for (const s of groupStandings) {
        total += s.totalMatches;
        completed += s.completedMatches;
      }
      return {
        totalGroupMatches: total,
        completedGroupMatches: completed,
        allGroupsCompleted: total > 0 && completed === total,
      };
    }, [groupStandings]);

  const matchesByGroupAndRound = useMemo(() => {
    const byGroup = new Map<number, Map<number, TournamentMatch[]>>();
    for (let g = 0; g < groupCount; g++) {
      byGroup.set(g, new Map<number, TournamentMatch[]>());
    }
    for (const m of groupMatches) {
      const gIdx = m.group_index ?? 0;
      const gMap = byGroup.get(gIdx) ?? new Map<number, TournamentMatch[]>();
      const list = gMap.get(m.round) ?? [];
      list.push(m);
      gMap.set(m.round, list);
      byGroup.set(gIdx, gMap);
    }
    return byGroup;
  }, [groupMatches, groupCount]);

  // Seleccionar la primera fecha con partido pendiente por grupo
  const getActiveRoundForGroup = useCallback(
    (gIdx: number): number => {
      if (selectedRoundByGroup[gIdx] !== undefined) {
        return selectedRoundByGroup[gIdx];
      }
      const gMap = matchesByGroupAndRound.get(gIdx);
      if (!gMap || gMap.size === 0) return 1;
      const rounds = Array.from(gMap.keys()).sort((a, b) => a - b);
      for (const r of rounds) {
        const list = gMap.get(r) ?? [];
        if (list.some((m) => !m.is_bye && m.status === 'pending')) {
          return r;
        }
      }
      return rounds[rounds.length - 1] ?? 1;
    },
    [selectedRoundByGroup, matchesByGroupAndRound]
  );

  const canEditGroupsStage =
    isCreator && tournament.status === 'active' && !isPlayoffsStage;

  const canEditGroupAssignments =
    canEditGroupsStage && completedGroupMatches === 0 && groupCount > 1;

  const canUndoPlayoffs =
    isCreator &&
    tournament.status === 'active' &&
    isPlayoffsStage &&
    !matches.some(
      (m) =>
        (m.bracket_side === 'winners' ||
          m.bracket_side === 'losers' ||
          m.bracket_side === 'grand_final' ||
          m.bracket_side === 'grand_final_reset' ||
          m.bracket_side === 'third_place') &&
        m.status === 'completed'
    );

  const isGroupsModalDirty = useMemo(() => {
    if (!editGroupsOpen || !initialGroupsSnap) return false;
    return JSON.stringify(draftGroups) !== initialGroupsSnap;
  }, [editGroupsOpen, initialGroupsSnap, draftGroups]);

  const isPlayoffsModalDirty = useMemo(() => {
    if (!playoffsModalOpen || !initialPlayoffsSnap) return false;
    return (
      JSON.stringify({
        pairs: playoffPairs,
        style: playoffStyle,
        third: playoffThird,
        reset: playoffReset,
      }) !== initialPlayoffsSnap
    );
  }, [
    playoffsModalOpen,
    initialPlayoffsSnap,
    playoffPairs,
    playoffStyle,
    playoffThird,
    playoffReset,
  ]);

  const requestCloseGroupsModal = useCallback(() => {
    if (savingGroups) return;
    if (isGroupsModalDirty) {
      setConfirmDiscardGroups(true);
      groupsScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setEditGroupsOpen(false);
  }, [savingGroups, isGroupsModalDirty]);

  const requestClosePlayoffsModal = useCallback(() => {
    if (startingPlayoffs) return;
    if (isPlayoffsModalDirty) {
      setConfirmDiscardPlayoffs(true);
      playoffsScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setPlayoffsModalOpen(false);
  }, [startingPlayoffs, isPlayoffsModalDirty]);

  useEffect(() => {
    if (!editGroupsOpen && !playoffsModalOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (editGroupsOpen && !savingGroups) {
        e.preventDefault();
        if (confirmDiscardGroups) setConfirmDiscardGroups(false);
        else requestCloseGroupsModal();
      } else if (playoffsModalOpen && !startingPlayoffs) {
        e.preventDefault();
        if (confirmDiscardPlayoffs) setConfirmDiscardPlayoffs(false);
        else requestClosePlayoffsModal();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
    editGroupsOpen,
    savingGroups,
    confirmDiscardGroups,
    requestCloseGroupsModal,
    playoffsModalOpen,
    startingPlayoffs,
    confirmDiscardPlayoffs,
    requestClosePlayoffsModal,
  ]);

  function getName(entrantId: string | null): string {
    if (!entrantId) return 'Por definir';
    return formatEntrantName(entrantById.get(entrantId), memberById);
  }

  function openEditGroupsModal() {
    setGroupsModalError(null);
    setConfirmDiscardGroups(false);
    const configured = settings.groups;
    const initial: string[][] =
      Array.isArray(configured) && configured.length === groupCount
        ? configured.map((g) => [...g])
        : buildBalancedGroups(
            tournament.entrants.map((e) => e.id),
            groupCount
          );
    setDraftGroups(initial);
    setInitialGroupsSnap(JSON.stringify(initial));
    setEditGroupsOpen(true);
  }

  function handleGroupSlotChange(
    gIdx: number,
    sIdx: number,
    newEntrantId: string
  ) {
    setGroupsModalError(null);
    setDraftGroups((prev) => {
      const oldVal = prev[gIdx]?.[sIdx] ?? '';
      if (!newEntrantId || oldVal === newEntrantId) return prev;
      const next = prev.map((g) => [...g]);
      for (let gi = 0; gi < next.length; gi++) {
        for (let si = 0; si < next[gi].length; si++) {
          if (!(gi === gIdx && si === sIdx) && next[gi][si] === newEntrantId) {
            next[gi][si] = oldVal;
            break;
          }
        }
      }
      next[gIdx][sIdx] = newEntrantId;
      return next;
    });
  }

  function handleReshuffleGroups() {
    setGroupsModalError(null);
    const allIds = draftGroups.flat();
    setDraftGroups(buildBalancedGroups(shuffleIds(allIds), groupCount));
  }

  async function handleSaveGroups() {
    if (!supabase) return;
    try {
      setSavingGroups(true);
      setGroupsModalError(null);
      setConfirmDiscardGroups(false);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'update_group_assignments',
        {
          p_tournament_id: tournament.id,
          p_group_assignments: draftGroups,
        }
      );
      if (rpcError) throw rpcError;

      setEditGroupsOpen(false);
      await onReload();
    } catch (err) {
      setGroupsModalError(
        getErrorMessage(err, 'No se pudieron actualizar los grupos.')
      );
    } finally {
      setSavingGroups(false);
    }
  }

  function openPlayoffsModal() {
    setPlayoffsError(null);
    setConfirmDiscardPlayoffs(false);
    const proposed = proposeGroupPlayoffPairs(tournament, matches, memberById);
    const initPairs = proposed.map((p) => ({ a: p.a ?? '', b: p.b ?? '' }));
    const initStyle: TournamentBracketStyle =
      playoffSize >= 4 &&
      (settings.playoff_bracket_style ?? tournament.bracket_style) === 'double'
        ? 'double'
        : 'single';
    const initThird =
      initStyle === 'single' &&
      playoffSize >= 4 &&
      Boolean(settings.has_third_place ?? tournament.has_third_place);
    const initReset =
      initStyle === 'double'
        ? Boolean(settings.grand_final_reset ?? tournament.grand_final_reset)
        : true;

    setPlayoffPairs(initPairs);
    setPlayoffStyle(initStyle);
    setPlayoffThird(initThird);
    setPlayoffReset(initReset);
    setInitialPlayoffsSnap(
      JSON.stringify({
        pairs: initPairs,
        style: initStyle,
        third: initThird,
        reset: initReset,
      })
    );
    setPlayoffsModalOpen(true);
  }

  function handleSwapPlayoffSlot(
    pairIndex: number,
    side: 'a' | 'b',
    newValue: string
  ) {
    setPlayoffsError(null);
    setPlayoffPairs((prev) => {
      const oldValue = prev[pairIndex]?.[side] ?? '';
      if (oldValue === newValue) return prev;
      if (!newValue && !playoffHasDirectPasses) return prev;
      const next = prev.map((p) => ({ ...p }));
      if (newValue !== '') {
        for (let i = 0; i < next.length; i++) {
          if (!(i === pairIndex && side === 'a') && next[i].a === newValue) {
            next[i].a = oldValue;
            break;
          }
          if (!(i === pairIndex && side === 'b') && next[i].b === newValue) {
            next[i].b = oldValue;
            break;
          }
        }
      }
      next[pairIndex][side] = newValue;
      return next;
    });
  }

  const playoffValidationIssue = useMemo(() => {
    if (!playoffsModalOpen) return null;
    const seen = new Set<string>();
    for (const pair of playoffPairs) {
      if (!pair.a && !pair.b) {
        return 'Un cruce no puede quedar sin participantes de los dos lados.';
      }
      if (!playoffHasDirectPasses && (!pair.a || !pair.b)) {
        return 'Todos los lugares de playoffs deben tener participante.';
      }
      if (pair.a) {
        if (seen.has(pair.a)) return 'No podés repetir participantes en playoffs.';
        seen.add(pair.a);
      }
      if (pair.b) {
        if (seen.has(pair.b)) return 'No podés repetir participantes en playoffs.';
        seen.add(pair.b);
      }
    }
    if (seen.size !== playoffSize) {
      return `Deben quedar ubicados exactamente ${playoffSize} clasificados.`;
    }
    return null;
  }, [playoffsModalOpen, playoffPairs, playoffHasDirectPasses, playoffSize]);

  async function handleConfirmStartPlayoffs() {
    if (!supabase) return;
    if (playoffValidationIssue) {
      setPlayoffsError(playoffValidationIssue);
      return;
    }
    try {
      setStartingPlayoffs(true);
      setPlayoffsError(null);
      setConfirmDiscardPlayoffs(false);
      await ensureAnonymousSession();

      const effStyle: TournamentBracketStyle =
        playoffSize >= 4 ? playoffStyle : 'single';

      const { error: rpcError } = await supabase.rpc('start_group_playoffs', {
        p_tournament_id: tournament.id,
        p_playoff_size: playoffSize,
        p_round1_pairs: playoffPairs.map((p) => ({
          a: p.a || null,
          b: p.b || null,
        })),
        p_bracket_style: effStyle,
        p_has_third_place:
          effStyle === 'single' && playoffSize >= 4 && playoffThird,
        p_grand_final_reset: effStyle === 'double' && playoffReset,
      });

      if (rpcError) throw rpcError;

      setPlayoffsModalOpen(false);
      await onReload();
      setViewTab('playoffs');
    } catch (err) {
      setPlayoffsError(
        getErrorMessage(err, 'No se pudieron iniciar los playoffs.')
      );
    } finally {
      setStartingPlayoffs(false);
    }
  }

  async function handleConfirmUndoPlayoffs() {
    if (!supabase) return;
    try {
      setUndoingPlayoffs(true);
      onError(null);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('undo_group_playoffs', {
        p_tournament_id: tournament.id,
      });
      if (rpcError) throw rpcError;

      setUndoPlayoffsOpen(false);
      await onReload();
      setViewTab('groups');
    } catch (err) {
      setUndoPlayoffsOpen(false);
      onError(getErrorMessage(err, 'No se pudieron cancelar los playoffs.'));
    } finally {
      setUndoingPlayoffs(false);
    }
  }

  const tabs: { id: GroupsViewTab; label: string }[] = isPlayoffsStage
    ? [
        { id: 'groups', label: 'Grupos' },
        { id: 'matches', label: 'Partidos' },
        { id: 'playoffs', label: 'Playoffs' },
      ]
    : [
        { id: 'groups', label: 'Grupos' },
        { id: 'matches', label: 'Partidos' },
      ];

  const safeGroupIdx = Math.min(selectedGroupIdx, Math.max(0, groupCount - 1));
  const activeGroupRoundsMap =
    matchesByGroupAndRound.get(safeGroupIdx) ?? new Map<number, TournamentMatch[]>();
  const activeGroupRoundNumbers = Array.from(activeGroupRoundsMap.keys()).sort(
    (a, b) => a - b
  );
  const activeRound = getActiveRoundForGroup(safeGroupIdx);
  const activeRoundMatches = activeGroupRoundsMap.get(activeRound) ?? [];
  const playableRoundMatches = activeRoundMatches.filter(
    (m) => !(m.is_bye || m.status === 'bye')
  );
  const byeRoundMatches = activeRoundMatches.filter(
    (m) => m.is_bye || m.status === 'bye'
  );

  return (
    <div className="space-y-3">
      {/* Selector Grupos | Partidos (| Playoffs) */}
      <div
        className={`grid gap-1.5 rounded-2xl border border-border bg-surface p-1.5 ${
          tabs.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
        }`}
      >
        {tabs.map((tab) => {
          const active = viewTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewTab(tab.id)}
              className={`rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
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
      </div>

      {/* TAB GRUPOS */}
      {viewTab === 'groups' && (
        <div className="space-y-3">
          {canEditGroupsStage && allGroupsCompleted && (
            <button
              type="button"
              onClick={openPlayoffsModal}
              className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
            >
              Armar Playoffs (Top {playoffSize})
            </button>
          )}

          {canEditGroupAssignments && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={openEditGroupsModal}
                className="text-xs font-medium text-accent-bright transition hover:brightness-110"
              >
                Editar grupos
              </button>
            </div>
          )}

          {groupStandings.map((table, gIdx) => (
            <section
              key={gIdx}
              className="overflow-hidden rounded-2xl border border-border bg-surface"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-4 text-center">#</span>
                  <span className="truncate text-text">
                    {getGroupLabel(gIdx, groupCount)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-right tabular-nums">
                  <span className="w-5">PJ</span>
                  <span className="w-5">G</span>
                  {table.allowDraws && <span className="w-5">E</span>}
                  <span className="w-5">P</span>
                  {table.hasNumericScores && <span className="w-7">DG</span>}
                  <span className="w-7 text-text">Pts</span>
                </div>
              </div>

              <ul className="divide-y divide-border/70">
                {table.rows.map((row) => {
                  const qualifies = row.rank <= qualifiersPerGroup;
                  return (
                    <li
                      key={row.entrantId}
                      className={`flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs ${
                        qualifies ? 'border-l-2 border-l-positive bg-positive/5' : ''
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`w-4 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                            qualifies ? 'text-positive' : 'text-text-muted'
                          }`}
                        >
                          {row.rank}
                        </span>
                        <span className="truncate font-medium text-text">
                          {row.label}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 text-right tabular-nums">
                        <span className="w-5 text-text-muted">
                          {row.played}
                        </span>
                        <span className="w-5 text-text-muted">{row.wins}</span>
                        {table.allowDraws && (
                          <span className="w-5 text-text-muted">
                            {row.draws}
                          </span>
                        )}
                        <span className="w-5 text-text-muted">
                          {row.losses}
                        </span>
                        {table.hasNumericScores && (
                          <span className="w-7 text-text-muted">
                            {row.scoreDiff > 0
                              ? `+${row.scoreDiff}`
                              : row.scoreDiff}
                          </span>
                        )}
                        <span className="w-7 font-display font-bold text-text">
                          {row.points}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          <p className="px-1 text-[11px] tabular-nums text-text-muted">
            {completedGroupMatches} de {totalGroupMatches} partidos jugados ·
            Clasifican {qualifiersPerGroup}{' '}
            {groupCount > 1 ? 'por grupo' : ''} (Top {playoffSize})
          </p>
        </div>
      )}

      {/* TAB PARTIDOS */}
      {viewTab === 'matches' && (
        <div className="space-y-3">
          {groupCount > 1 && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
              {Array.from({ length: groupCount }, (_, g) => g).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setSelectedGroupIdx(g)}
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition ${
                    safeGroupIdx === g
                      ? 'border-border bg-surface-elevated text-text'
                      : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                  }`}
                >
                  {getGroupLabel(g, groupCount)}
                </button>
              ))}
            </div>
          )}

          {(activeGroupRoundNumbers.length > 1 || canEditGroupsStage) && (
            <div className="flex items-center justify-between gap-2">
              {activeGroupRoundNumbers.length > 1 ? (
                <div className="-mx-1 flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-1">
                  {activeGroupRoundNumbers.map((r) => {
                    const rList = activeGroupRoundsMap.get(r) ?? [];
                    const rDone =
                      rList.length > 0 &&
                      rList
                        .filter((m) => !m.is_bye)
                        .every((m) => m.status === 'completed');
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() =>
                          setSelectedRoundByGroup((prev) => ({
                            ...prev,
                            [safeGroupIdx]: r,
                          }))
                        }
                        className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition ${
                          activeRound === r
                            ? 'border-border bg-surface-elevated text-text'
                            : rDone
                              ? 'border-border/50 bg-transparent text-text-muted/70 hover:text-text'
                              : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                        }`}
                      >
                        F{r}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <span className="text-xs text-text-muted">F{activeRound}</span>
              )}

              {canEditGroupsStage && (
                <button
                  type="button"
                  onClick={() => setEditScheduleOpen(true)}
                  className="shrink-0 text-xs font-medium text-text-muted transition hover:text-text"
                >
                  Editar fechas
                </button>
              )}
            </div>
          )}

          <div className="space-y-2">
            {playableRoundMatches.map((m) => {
              const isCompleted = m.status === 'completed';
              const winA =
                isCompleted &&
                !m.is_draw &&
                m.winner_entrant_id === m.entrant_a_id;
              const winB =
                isCompleted &&
                !m.is_draw &&
                m.winner_entrant_id === m.entrant_b_id;
              const seriesTag = formatMatchSeriesTag(m);
              const gamesSummary = formatMatchGamesSummary(m.games);
              const hasPartialProgress = !isCompleted && Boolean(gamesSummary);

              const inner = (
                <>
                  {(seriesTag || hasPartialProgress) && (
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                        {hasPartialProgress ? 'En juego' : ''}
                      </span>
                      {seriesTag && (
                        <span className="rounded border border-border/80 bg-surface-elevated px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-text-muted">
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
                            : isCompleted && !m.is_draw
                              ? 'text-text-muted'
                              : 'font-medium text-text'
                        }`}
                      >
                        {winA && (
                          <span
                            aria-hidden="true"
                            className="mr-1 text-accent-bright"
                          >
                            ★
                          </span>
                        )}
                        {getName(m.entrant_a_id)}
                      </span>
                      {m.score_a && (
                        <span
                          className={`shrink-0 tabular-nums ${
                            winA ? 'font-semibold text-text' : 'text-text-muted'
                          }`}
                        >
                          {m.score_a}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1.5 text-xs">
                      <span
                        className={`truncate ${
                          winB
                            ? 'font-semibold text-text'
                            : isCompleted && !m.is_draw
                              ? 'text-text-muted'
                              : 'font-medium text-text'
                        }`}
                      >
                        {winB && (
                          <span
                            aria-hidden="true"
                            className="mr-1 text-accent-bright"
                          >
                            ★
                          </span>
                        )}
                        {getName(m.entrant_b_id)}
                      </span>
                      {m.score_b && (
                        <span
                          className={`shrink-0 tabular-nums ${
                            winB ? 'font-semibold text-text' : 'text-text-muted'
                          }`}
                        >
                          {m.score_b}
                        </span>
                      )}
                    </div>
                  </div>

                  {gamesSummary && (
                    <p className="mt-1.5 truncate text-[11px] tabular-nums text-text-muted">
                      ({gamesSummary})
                    </p>
                  )}

                  {(m.is_draw || canEditGroupsStage) && (
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-muted">
                      <span>
                        {m.is_draw
                          ? 'Empate'
                          : canEditGroupsStage
                            ? isCompleted
                              ? 'Editar resultado'
                              : 'Tocar para cargar resultado'
                            : ''}
                      </span>
                      {m.is_draw && canEditGroupsStage && <span>Editar</span>}
                    </div>
                  )}
                </>
              );

              if (canEditGroupsStage) {
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onSelectMatch(m)}
                    className="block w-full rounded-xl border border-border bg-surface px-3.5 py-2.5 text-left transition hover:border-text-muted/50 active:scale-[0.99]"
                  >
                    {inner}
                  </button>
                );
              }

              return (
                <div
                  key={m.id}
                  className="block w-full rounded-xl border border-border/70 bg-surface px-3.5 py-2.5 text-left"
                >
                  {inner}
                </div>
              );
            })}
          </div>

          {byeRoundMatches.length > 0 && (
            <div className="px-1 text-xs text-text-muted">
              {byeRoundMatches.map((m) => {
                const freeId = m.entrant_a_id ?? m.entrant_b_id;
                return (
                  <p key={m.id}>
                    Fecha libre:{' '}
                    <span className="font-medium text-text/90">
                      {getName(freeId)}
                    </span>
                  </p>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB PLAYOFFS */}
      {viewTab === 'playoffs' && isPlayoffsStage && (
        <div className="space-y-3">
          {renderPlayoffsBracket()}

          {canUndoPlayoffs && (
            <div className="text-right">
              <button
                type="button"
                onClick={() => setUndoPlayoffsOpen(true)}
                className="text-[11px] font-medium text-text-muted transition hover:text-text"
              >
                Cancelar playoffs
              </button>
            </div>
          )}
        </div>
      )}

      {/* Modal: Editar grupos (0 partidos jugados) */}
      {editGroupsOpen &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-groups-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                requestCloseGroupsModal();
              }
            }}
          >
            <section
              ref={groupsScrollRef}
              className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="edit-groups-title"
                  className="font-display text-base font-bold text-text"
                >
                  Editar grupos
                </h3>
                <button
                  type="button"
                  disabled={savingGroups}
                  onClick={requestCloseGroupsModal}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {confirmDiscardGroups && (
                <div className="sticky top-0 z-10 mb-3 rounded-xl border border-danger/50 bg-surface-elevated p-3 shadow-lg">
                  <p className="text-xs font-semibold text-text">
                    ¿Descartar los cambios?
                  </p>
                  <div className="mt-2.5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardGroups(false)}
                      className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text"
                    >
                      Seguir editando
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDiscardGroups(false);
                        setEditGroupsOpen(false);
                      }}
                      className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-accent-text"
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              )}

              {groupsModalError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {groupsModalError}
                </div>
              )}

              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-xs text-text-muted">
                  Elegí un lugar para intercambiar entre grupos.
                </span>
                <button
                  type="button"
                  onClick={handleReshuffleGroups}
                  className="shrink-0 text-xs font-medium text-accent-bright hover:brightness-110"
                >
                  Sortear de nuevo
                </button>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {draftGroups.map((grp, gi) => (
                  <div
                    key={gi}
                    className="space-y-1.5 rounded-xl border border-border bg-bg/60 p-2.5"
                  >
                    <p className="text-[11px] font-semibold text-text-muted">
                      {getGroupLabel(gi, groupCount)}
                    </p>
                    {grp.map((eid, si) => (
                      <select
                        key={`${gi}-${si}`}
                        aria-label={`${getGroupLabel(gi, groupCount)} lugar ${si + 1}`}
                        value={eid}
                        onChange={(e) =>
                          handleGroupSlotChange(gi, si, e.target.value)
                        }
                        className="w-full rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                      >
                        {tournament.entrants.map((ent) => (
                          <option key={ent.id} value={ent.id}>
                            {formatEntrantName(ent, memberById)}
                          </option>
                        ))}
                      </select>
                    ))}
                  </div>
                ))}
              </div>

              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={savingGroups}
                  onClick={requestCloseGroupsModal}
                  className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted hover:text-text"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={savingGroups}
                  onClick={handleSaveGroups}
                  className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                >
                  {savingGroups ? 'Guardando...' : 'Guardar grupos'}
                </button>
              </div>
            </section>
          </div>,
          document.body
        )}

      {/* Modal: Armar Playoffs con propuesta cruzada + swap automático */}
      {playoffsModalOpen &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="start-group-playoffs-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                requestClosePlayoffsModal();
              }
            }}
          >
            <section
              ref={playoffsScrollRef}
              className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="start-group-playoffs-title"
                  className="font-display text-base font-bold text-text"
                >
                  Playoffs · Top {playoffSize}
                </h3>
                <button
                  type="button"
                  disabled={startingPlayoffs}
                  onClick={requestClosePlayoffsModal}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {confirmDiscardPlayoffs && (
                <div className="sticky top-0 z-10 mb-3 rounded-xl border border-danger/50 bg-surface-elevated p-3 shadow-lg">
                  <p className="text-xs font-semibold text-text">
                    ¿Descartar los cambios?
                  </p>
                  <div className="mt-2.5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDiscardPlayoffs(false)}
                      className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text"
                    >
                      Seguir editando
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDiscardPlayoffs(false);
                        setPlayoffsModalOpen(false);
                      }}
                      className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-accent-text"
                    >
                      Descartar
                    </button>
                  </div>
                </div>
              )}

              {playoffsError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {playoffsError}
                </div>
              )}

              <div className="space-y-3.5">
                <div className="space-y-2 rounded-xl border border-border bg-bg/60 p-3">
                  {playoffHasDirectPasses && (
                    <p className="text-[11px] text-text-muted">
                      Llave de {playoffBracketSize} ({playoffBracketSize - playoffSize}{' '}
                      {playoffBracketSize - playoffSize === 1
                        ? 'pasa directo'
                        : 'pasan directo'}
                      )
                    </p>
                  )}
                  {playoffPairs.map((pair, idx) => {
                    const isDirectPass = Boolean(pair.a) !== Boolean(pair.b);
                    return (
                      <div key={idx}>
                        <div className="flex items-center gap-1.5 text-xs">
                          <select
                            aria-label={`Playoff cruce ${idx + 1} lado A`}
                            value={pair.a}
                            onChange={(e) =>
                              handleSwapPlayoffSlot(idx, 'a', e.target.value)
                            }
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                          >
                            {playoffHasDirectPasses && (
                              <option value="">Sin rival (pasa directo)</option>
                            )}
                            {tournament.entrants.map((ent) => (
                              <option key={ent.id} value={ent.id}>
                                {formatEntrantName(ent, memberById)}
                              </option>
                            ))}
                          </select>
                          <span className="shrink-0 text-[10px] text-text-muted">
                            vs
                          </span>
                          <select
                            aria-label={`Playoff cruce ${idx + 1} lado B`}
                            value={pair.b}
                            onChange={(e) =>
                              handleSwapPlayoffSlot(idx, 'b', e.target.value)
                            }
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                          >
                            {playoffHasDirectPasses && (
                              <option value="">Sin rival (pasa directo)</option>
                            )}
                            {tournament.entrants.map((ent) => (
                              <option key={ent.id} value={ent.id}>
                                {formatEntrantName(ent, memberById)}
                              </option>
                            ))}
                          </select>
                        </div>
                        {isDirectPass && (
                          <p className="mt-1 text-[10px] text-text-muted">
                            Pasa directo a la siguiente ronda.
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {playoffValidationIssue && (
                    <p className="text-[11px] text-negative">
                      {playoffValidationIssue}
                    </p>
                  )}
                </div>

                {playoffSize >= 4 && (
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                    <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                      <span className="text-xs font-medium text-text">
                        Formato
                      </span>
                      <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setPlayoffStyle('single')}
                          className={`rounded-md px-2.5 py-1 font-semibold transition ${
                            playoffStyle === 'single'
                              ? 'bg-surface-elevated text-text'
                              : 'text-text-muted hover:text-text'
                          }`}
                        >
                          Simple
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPlayoffStyle('double');
                            setPlayoffThird(false);
                          }}
                          className={`rounded-md px-2.5 py-1 font-semibold transition ${
                            playoffStyle === 'double'
                              ? 'bg-surface-elevated text-text'
                              : 'text-text-muted hover:text-text'
                          }`}
                        >
                          Doble
                        </button>
                      </div>
                    </div>

                    {playoffStyle === 'single' ? (
                      <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                        <span className="text-xs font-medium text-text">
                          Partido por el 3° puesto
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={playoffThird}
                          aria-label="Partido por el 3° puesto"
                          onClick={() => setPlayoffThird((prev) => !prev)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                            playoffThird
                              ? 'border-accent bg-accent'
                              : 'border-border bg-surface-elevated'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                              playoffThird ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    ) : (
                      <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                        <span className="text-xs font-medium text-text">
                          Reset en la Gran Final
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={playoffReset}
                          aria-label="Reset en la Gran Final"
                          onClick={() => setPlayoffReset((prev) => !prev)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                            playoffReset
                              ? 'border-accent bg-accent'
                              : 'border-border bg-surface-elevated'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                              playoffReset ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={startingPlayoffs}
                    onClick={requestClosePlayoffsModal}
                    className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted hover:text-text"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={startingPlayoffs}
                    onClick={handleConfirmStartPlayoffs}
                    className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                  >
                    {startingPlayoffs ? 'Iniciando...' : 'Iniciar Playoffs'}
                  </button>
                </div>
              </div>
            </section>
          </div>,
          document.body
        )}

      {canEditGroupsStage && (
        <EditScheduleModal
          open={editScheduleOpen}
          tournament={tournament}
          matches={matches}
          bracketSide="group"
          groupIndex={safeGroupIdx}
          memberById={memberById}
          entrantById={entrantById}
          onSaved={onReload}
          onClose={() => setEditScheduleOpen(false)}
        />
      )}

      <ConfirmDialog
        open={undoPlayoffsOpen}
        title="Cancelar playoffs"
        description="Se elimina la llave de playoffs y el torneo vuelve a la fase de grupos."
        confirmLabel="Sí, cancelar"
        tone="danger"
        loading={undoingPlayoffs}
        onConfirm={handleConfirmUndoPlayoffs}
        onClose={() => setUndoPlayoffsOpen(false)}
      />
    </div>
  );
}
