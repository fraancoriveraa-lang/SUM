'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  computeSwissStandings,
  formatEntrantName,
  formatMatchGamesSummary,
  formatMatchSeriesTag,
  proposeNextSwissRound,
  proposeSwissPlayoffPairs,
} from '../../lib/games';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Member,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { ConfirmDialog } from '../ui/ConfirmDialog';

type SwissViewTab = 'table' | 'rounds' | 'playoffs';

type SwissTournamentSectionProps = {
  tournament: Tournament;
  matches: TournamentMatch[];
  memberById: Map<string, Member>;
  entrantById: Map<string, TournamentEntrant>;
  isCreator: boolean;
  completing: boolean;
  onSelectMatch: (match: TournamentMatch) => void;
  onCompleteWithChampion: (championEntrantId: string) => Promise<void>;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
  renderPlayoffsBracket: () => ReactNode;
};

type EditablePair = {
  a: string;
  b: string;
};

export function SwissTournamentSection({
  tournament,
  matches,
  memberById,
  entrantById,
  isCreator,
  completing,
  onSelectMatch,
  onCompleteWithChampion,
  onReload,
  onError,
  renderPlayoffsBracket,
}: SwissTournamentSectionProps) {
  const [mounted, setMounted] = useState(false);
  const [viewTab, setViewTab] = useState<SwissViewTab>(() =>
    tournament.current_stage === 'playoffs' ? 'playoffs' : 'table'
  );
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [pickedChampionId, setPickedChampionId] = useState<string>('');
  const initRoundRef = useRef<string | null>(null);

  // Modal: Generar siguiente ronda
  const [nextRoundModalOpen, setNextRoundModalOpen] = useState(false);
  const [nextRoundPairs, setNextRoundPairs] = useState<EditablePair[]>([]);
  const [generatingRound, setGeneratingRound] = useState(false);
  const [nextRoundError, setNextRoundError] = useState<string | null>(null);

  // Confirmar deshacer última ronda
  const [undoRoundOpen, setUndoRoundOpen] = useState(false);
  const [undoingRound, setUndoingRound] = useState(false);

  // Modal: Armar Playoffs
  const [playoffsModalOpen, setPlayoffsModalOpen] = useState(false);
  const [playoffPairs, setPlayoffPairs] = useState<EditablePair[]>([]);
  const [startingPlayoffs, setStartingPlayoffs] = useState(false);
  const [playoffsError, setPlayoffsError] = useState<string | null>(null);

  // Confirmar cancelar playoffs
  const [undoPlayoffsOpen, setUndoPlayoffsOpen] = useState(false);
  const [undoingPlayoffs, setUndoingPlayoffs] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const standings = useMemo(
    () => computeSwissStandings(tournament, matches, memberById),
    [tournament, matches, memberById]
  );

  const swissMatches = useMemo(
    () =>
      matches
        .filter((m) => m.bracket_side === 'swiss')
        .sort((a, b) => a.round - b.round || a.match_index - b.match_index),
    [matches]
  );

  const matchesByRound = useMemo(() => {
    const map = new Map<number, TournamentMatch[]>();
    for (let r = 1; r <= standings.lastRound; r++) {
      map.set(r, []);
    }
    for (const m of swissMatches) {
      const list = map.get(m.round) ?? [];
      list.push(m);
      map.set(m.round, list);
    }
    return map;
  }, [swissMatches, standings.lastRound]);

  useEffect(() => {
    const key = `${tournament.id}:${standings.lastRound}`;
    if (initRoundRef.current === key) return;
    initRoundRef.current = key;
    if (standings.lastRound >= 1) {
      setSelectedRound(standings.lastRound);
    }
  }, [tournament.id, standings.lastRound]);

  const prevStageRef = useRef<{
    id: string;
    stage: Tournament['current_stage'];
  }>({
    id: tournament.id,
    stage: tournament.current_stage,
  });

  useEffect(() => {
    const prev = prevStageRef.current;
    if (prev.id !== tournament.id) {
      prevStageRef.current = {
        id: tournament.id,
        stage: tournament.current_stage,
      };
      setViewTab(tournament.current_stage === 'playoffs' ? 'playoffs' : 'table');
      return;
    }
    if (prev.stage !== tournament.current_stage) {
      prevStageRef.current = {
        id: tournament.id,
        stage: tournament.current_stage,
      };
      setViewTab(tournament.current_stage === 'playoffs' ? 'playoffs' : 'table');
    }
  }, [tournament.id, tournament.current_stage]);

  const tiedLeaders = useMemo(
    () => standings.rows.filter((r) => r.rank === 1),
    [standings.rows]
  );

  useEffect(() => {
    if (
      tiedLeaders.length > 0 &&
      !tiedLeaders.some((l) => l.entrantId === pickedChampionId)
    ) {
      setPickedChampionId(tiedLeaders[0].entrantId);
    }
  }, [tiedLeaders, pickedChampionId]);

  const activeEntrants = useMemo(
    () => standings.rows.filter((r) => r.swissStatus === 'active'),
    [standings.rows]
  );

  const opponentMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const row of standings.rows) {
      map.set(row.entrantId, new Set(row.opponents));
    }
    return map;
  }, [standings.rows]);

  const isPlayoffsStage = tournament.current_stage === 'playoffs';
  const canEditSwiss =
    isCreator && tournament.status === 'active' && !isPlayoffsStage;

  const canGenerateNextRound =
    canEditSwiss &&
    standings.currentRoundComplete &&
    (standings.swissMode === 'worlds'
      ? standings.activeCount >= 2
      : standings.lastRound < standings.totalConfiguredRounds);

  const swissPhaseFinished =
    standings.currentRoundComplete &&
    (standings.swissMode === 'worlds'
      ? standings.activeCount < 2 ||
        (standings.playoffSize > 0 &&
          standings.qualifiedCount >= standings.playoffSize)
      : standings.lastRound >= standings.totalConfiguredRounds);

  const canUndoLatestRound =
    canEditSwiss &&
    standings.lastRound >= 2 &&
    !(matchesByRound.get(standings.lastRound) ?? []).some(
      (m) => !m.is_bye && m.status === 'completed'
    );

  const canUndoPlayoffs =
    isCreator &&
    tournament.status === 'active' &&
    isPlayoffsStage &&
    !matches.some(
      (m) =>
        (m.bracket_side === 'winners' || m.bracket_side === 'third_place') &&
        m.status === 'completed'
    );

  function getName(entrantId: string | null): string {
    if (!entrantId) return 'Por definir';
    return formatEntrantName(entrantById.get(entrantId), memberById);
  }

  function openGenerateNextRoundModal() {
    setNextRoundError(null);
    const proposal = proposeNextSwissRound(tournament, matches, memberById);
    setNextRoundPairs(
      proposal.pairs.map((p) => ({
        a: p.a,
        b: p.b ?? '',
      }))
    );
    setNextRoundModalOpen(true);
  }

  function handleSwapSlot(
    pairs: EditablePair[],
    setPairs: (next: EditablePair[]) => void,
    pairIndex: number,
    side: 'a' | 'b',
    newValue: string
  ) {
    const oldValue = pairs[pairIndex]?.[side] ?? '';
    if (oldValue === newValue) return;
    const next = pairs.map((p) => ({ ...p }));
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
    setPairs(next);
  }

  async function handleConfirmNextRound() {
    if (!supabase) return;
    try {
      setGeneratingRound(true);
      setNextRoundError(null);
      await ensureAnonymousSession();

      const payload = nextRoundPairs.map((p) => ({
        a: p.a || null,
        b: p.b || null,
      }));

      const { error: rpcError } = await supabase.rpc(
        'generate_next_swiss_round',
        {
          p_tournament_id: tournament.id,
          p_pairs: payload,
        }
      );

      if (rpcError) throw rpcError;

      setNextRoundModalOpen(false);
      await onReload();
      setViewTab('rounds');
    } catch (err) {
      setNextRoundError(
        getErrorMessage(err, 'No se pudo generar la siguiente ronda.')
      );
    } finally {
      setGeneratingRound(false);
    }
  }

  async function handleConfirmUndoRound() {
    if (!supabase) return;
    try {
      setUndoingRound(true);
      onError(null);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'delete_latest_swiss_round',
        { p_tournament_id: tournament.id }
      );

      if (rpcError) throw rpcError;

      setUndoRoundOpen(false);
      await onReload();
    } catch (err) {
      setUndoRoundOpen(false);
      onError(getErrorMessage(err, 'No se pudo deshacer la última ronda.'));
    } finally {
      setUndoingRound(false);
    }
  }

  function openPlayoffsModal() {
    if (standings.playoffSize === 0) return;
    setPlayoffsError(null);
    const proposed = proposeSwissPlayoffPairs(
      standings.rows,
      standings.playoffSize
    );
    setPlayoffPairs(proposed.map((p) => ({ a: p.a, b: p.b })));
    setPlayoffsModalOpen(true);
  }

  async function handleConfirmStartPlayoffs() {
    if (!supabase || standings.playoffSize === 0) return;
    try {
      setStartingPlayoffs(true);
      setPlayoffsError(null);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('start_swiss_playoffs', {
        p_tournament_id: tournament.id,
        p_playoff_size: standings.playoffSize,
        p_round1_pairs: playoffPairs.map((p) => ({ a: p.a, b: p.b })),
        p_has_third_place: standings.hasThirdPlace,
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

      const { error: rpcError } = await supabase.rpc('undo_swiss_playoffs', {
        p_tournament_id: tournament.id,
      });

      if (rpcError) throw rpcError;

      setUndoPlayoffsOpen(false);
      await onReload();
      setViewTab('table');
    } catch (err) {
      setUndoPlayoffsOpen(false);
      onError(getErrorMessage(err, 'No se pudieron cancelar los playoffs.'));
    } finally {
      setUndoingPlayoffs(false);
    }
  }

  const tabs: { id: SwissViewTab; label: string }[] = isPlayoffsStage
    ? [
        { id: 'table', label: 'Tabla' },
        { id: 'rounds', label: 'Rondas' },
        { id: 'playoffs', label: 'Playoffs' },
      ]
    : [
        { id: 'table', label: 'Tabla' },
        { id: 'rounds', label: 'Rondas' },
      ];

  const currentRoundMatches = matchesByRound.get(selectedRound) ?? [];

  return (
    <div className="space-y-3">
      {/* Selector Tabla | Rondas (| Playoffs) */}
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

      {/* Acciones de avance del creador en fase suiza */}
      {canEditSwiss && (canGenerateNextRound || swissPhaseFinished || canUndoLatestRound) && (
        <div className="space-y-2">
          {canGenerateNextRound && (
            <button
              type="button"
              onClick={openGenerateNextRoundModal}
              className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
            >
              Generar ronda {standings.lastRound + 1}
            </button>
          )}

          {swissPhaseFinished && standings.playoffSize > 0 && (
            <button
              type="button"
              onClick={openPlayoffsModal}
              className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
            >
              Armar Playoffs (Top {standings.playoffSize})
            </button>
          )}

          {swissPhaseFinished &&
            standings.playoffSize === 0 &&
            tiedLeaders.length > 0 && (
              <section className="space-y-2.5 rounded-2xl border border-accent/40 bg-surface-elevated p-4">
                <p className="text-xs font-semibold text-text">
                  Finalizar torneo
                </p>
                {tiedLeaders.length === 1 ? (
                  <button
                    type="button"
                    disabled={completing}
                    onClick={() =>
                      onCompleteWithChampion(tiedLeaders[0].entrantId)
                    }
                    className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                  >
                    {completing
                      ? 'Finalizando...'
                      : `Coronar a ${tiedLeaders[0].label}`}
                  </button>
                ) : (
                  <>
                    <p className="text-xs text-text-muted">
                      Empate en el 1° puesto. Elegí al campeón:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {tiedLeaders.map((leader) => {
                        const active = pickedChampionId === leader.entrantId;
                        return (
                          <button
                            key={leader.entrantId}
                            type="button"
                            onClick={() => setPickedChampionId(leader.entrantId)}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                              active
                                ? 'border-accent-bright bg-accent/15 text-text'
                                : 'border-border bg-surface text-text-muted hover:text-text'
                            }`}
                          >
                            {leader.label}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={completing || !pickedChampionId}
                      onClick={() => onCompleteWithChampion(pickedChampionId)}
                      className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                    >
                      {completing ? 'Finalizando...' : 'Confirmar campeón'}
                    </button>
                  </>
                )}
              </section>
            )}

          {canUndoLatestRound && (
            <div className="text-right">
              <button
                type="button"
                onClick={() => setUndoRoundOpen(true)}
                className="text-[11px] font-medium text-text-muted transition hover:text-text"
              >
                Deshacer ronda {standings.lastRound}
              </button>
            </div>
          )}
        </div>
      )}

      {/* TABLA */}
      {viewTab === 'table' && (
        <div className="space-y-2">
          <section className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-4 text-center">#</span>
                <span>
                  {tournament.entry_type === 'team' ? 'Equipo' : 'Participante'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2 text-right tabular-nums">
                <span className="w-10">
                  {standings.allowDraws ? 'V-E-D' : 'V-D'}
                </span>
                <span className="w-7">BH</span>
                {standings.swissMode === 'worlds' && (
                  <span className="w-16 text-right">Estado</span>
                )}
              </div>
            </div>

            <ul className="divide-y divide-border/70">
              {standings.rows.map((row) => {
                const isEliminated = row.swissStatus === 'eliminated';
                const isQualified = row.swissStatus === 'qualified';
                const record = standings.allowDraws
                  ? `${row.wins}-${row.draws}-${row.losses}`
                  : `${row.wins}-${row.losses}`;

                return (
                  <li
                    key={row.entrantId}
                    className={`flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs ${
                      isEliminated ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`w-4 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                          row.rank === 1
                            ? 'text-accent-bright'
                            : 'text-text-muted'
                        }`}
                      >
                        {row.rank}
                      </span>
                      <span
                        className={`truncate font-medium ${
                          isEliminated
                            ? 'text-text-muted line-through'
                            : 'text-text'
                        }`}
                      >
                        {row.label}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 text-right tabular-nums">
                      <span className="w-10 font-semibold text-text">
                        {record}
                      </span>
                      <span className="w-7 text-text-muted">
                        {row.buchholz}
                      </span>
                      {standings.swissMode === 'worlds' && (
                        <span
                          className={`w-16 truncate text-right text-[10px] font-medium ${
                            isQualified
                              ? 'text-positive'
                              : isEliminated
                                ? 'text-text-muted/80'
                                : 'text-text-muted'
                          }`}
                        >
                          {isQualified
                            ? 'Clasificado'
                            : isEliminated
                              ? 'Eliminado'
                              : 'En juego'}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <p className="px-1 text-[11px] tabular-nums text-text-muted">
            {standings.swissMode === 'worlds'
              ? `Clasifica con ${standings.winsToAdvance}V · Eliminado con ${standings.lossesToEliminate}D · BH: Buchholz`
              : `Ronda ${standings.lastRound} de ${standings.totalConfiguredRounds} · BH: Buchholz`}
          </p>
        </div>
      )}

      {/* RONDAS */}
      {viewTab === 'rounds' && (
        <div className="space-y-3">
          {standings.lastRound > 1 && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
              {Array.from({ length: standings.lastRound }, (_, i) => i + 1).map(
                (r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setSelectedRound(r)}
                    className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition ${
                      selectedRound === r
                        ? 'border-border bg-surface-elevated text-text'
                        : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                    }`}
                  >
                    R{r}
                  </button>
                )
              )}
            </div>
          )}

          <div className="space-y-2">
            {currentRoundMatches.map((m) => {
              if (m.is_bye || m.status === 'bye') {
                const presentId =
                  m.winner_entrant_id ?? m.entrant_a_id ?? m.entrant_b_id;
                return (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-surface/50 px-3.5 py-2.5 text-xs"
                  >
                    <span className="truncate font-medium text-text/90">
                      {getName(presentId)}
                    </span>
                    <span className="shrink-0 text-[11px] text-text-muted">
                      Libre (+1 victoria)
                    </span>
                  </div>
                );
              }

              const isCompleted = m.status === 'completed';
              const winA =
                isCompleted &&
                !m.is_draw &&
                m.winner_entrant_id === m.entrant_a_id;
              const winB =
                isCompleted &&
                !m.is_draw &&
                m.winner_entrant_id === m.entrant_b_id;
              const editable = canEditSwiss;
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

                  {(m.is_draw || editable) && (
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-muted">
                      <span>
                        {m.is_draw
                          ? 'Empate'
                          : editable
                            ? isCompleted
                              ? 'Editar resultado'
                              : 'Tocar para cargar resultado'
                            : ''}
                      </span>
                      {m.is_draw && editable && <span>Editar</span>}
                    </div>
                  )}
                </>
              );

              if (editable) {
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
        </div>
      )}

      {/* PLAYOFFS */}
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

      {/* Modal: Generar ronda siguiente con propuesta + swap automático */}
      {nextRoundModalOpen &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="next-swiss-round-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !generatingRound) {
                setNextRoundModalOpen(false);
              }
            }}
          >
            <section className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="next-swiss-round-title"
                  className="font-display text-base font-bold text-text"
                >
                  Ronda {standings.lastRound + 1}
                </h3>
                <button
                  type="button"
                  disabled={generatingRound}
                  onClick={() => setNextRoundModalOpen(false)}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {nextRoundError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {nextRoundError}
                </div>
              )}

              <div className="space-y-2.5">
                {nextRoundPairs.map((pair, idx) => {
                  const isRematch =
                    Boolean(pair.a && pair.b) &&
                    (opponentMap.get(pair.a)?.has(pair.b) ?? false);
                  const isByePair = Boolean(pair.a) !== Boolean(pair.b);
                  return (
                    <div key={idx}>
                      <div className="flex items-center gap-1.5 text-xs">
                        <select
                          aria-label={`Cruce ${idx + 1} lado A`}
                          value={pair.a}
                          onChange={(e) =>
                            handleSwapSlot(
                              nextRoundPairs,
                              setNextRoundPairs,
                              idx,
                              'a',
                              e.target.value
                            )
                          }
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                        >
                          {activeEntrants.length % 2 === 1 && (
                            <option value="">Libre (+1 victoria)</option>
                          )}
                          {activeEntrants.map((r) => (
                            <option key={r.entrantId} value={r.entrantId}>
                              {r.label} ({r.wins}-{r.losses})
                            </option>
                          ))}
                        </select>
                        <span className="shrink-0 text-[10px] text-text-muted">
                          vs
                        </span>
                        <select
                          aria-label={`Cruce ${idx + 1} lado B`}
                          value={pair.b}
                          onChange={(e) =>
                            handleSwapSlot(
                              nextRoundPairs,
                              setNextRoundPairs,
                              idx,
                              'b',
                              e.target.value
                            )
                          }
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                        >
                          {activeEntrants.length % 2 === 1 && (
                            <option value="">Libre (+1 victoria)</option>
                          )}
                          {activeEntrants.map((r) => (
                            <option key={r.entrantId} value={r.entrantId}>
                              {r.label} ({r.wins}-{r.losses})
                            </option>
                          ))}
                        </select>
                      </div>
                      {isRematch && (
                        <p className="mt-1 text-[10px] font-medium text-negative">
                          Revancha
                        </p>
                      )}
                      {isByePair && (
                        <p className="mt-1 text-[10px] text-text-muted">
                          Libre (+1 victoria)
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={generatingRound}
                  onClick={() => setNextRoundModalOpen(false)}
                  className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-text-muted hover:text-text"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={generatingRound}
                  onClick={handleConfirmNextRound}
                  className="flex-[1.5] rounded-xl bg-accent px-3.5 py-2.5 text-xs font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                >
                  {generatingRound ? 'Generando...' : 'Confirmar ronda'}
                </button>
              </div>
            </section>
          </div>,
          document.body
        )}

      {/* Modal: Armar Playoffs (Top N) */}
      {playoffsModalOpen &&
        mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="start-playoffs-title"
            className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !startingPlayoffs) {
                setPlayoffsModalOpen(false);
              }
            }}
          >
            <section className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h3
                  id="start-playoffs-title"
                  className="font-display text-base font-bold text-text"
                >
                  Playoffs · Top {standings.playoffSize}
                </h3>
                <button
                  type="button"
                  disabled={startingPlayoffs}
                  onClick={() => setPlayoffsModalOpen(false)}
                  className="text-xs font-medium text-text-muted hover:text-text"
                >
                  Cerrar
                </button>
              </div>

              {playoffsError && (
                <div className="mb-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-accent-bright">
                  {playoffsError}
                </div>
              )}

              <div className="space-y-2.5">
                {playoffPairs.map((pair, idx) => (
                  <div key={idx} className="flex items-center gap-1.5 text-xs">
                    <select
                      aria-label={`Playoff ${idx + 1} lado A`}
                      value={pair.a}
                      onChange={(e) =>
                        handleSwapSlot(
                          playoffPairs,
                          setPlayoffPairs,
                          idx,
                          'a',
                          e.target.value
                        )
                      }
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                    >
                      {standings.rows.map((r) => (
                        <option key={r.entrantId} value={r.entrantId}>
                          {r.rank}° {r.label}
                        </option>
                      ))}
                    </select>
                    <span className="shrink-0 text-[10px] text-text-muted">
                      vs
                    </span>
                    <select
                      aria-label={`Playoff ${idx + 1} lado B`}
                      value={pair.b}
                      onChange={(e) =>
                        handleSwapSlot(
                          playoffPairs,
                          setPlayoffPairs,
                          idx,
                          'b',
                          e.target.value
                        )
                      }
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                    >
                      {standings.rows.map((r) => (
                        <option key={r.entrantId} value={r.entrantId}>
                          {r.rank}° {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={startingPlayoffs}
                  onClick={() => setPlayoffsModalOpen(false)}
                  className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-text-muted hover:text-text"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={startingPlayoffs}
                  onClick={handleConfirmStartPlayoffs}
                  className="flex-[1.5] rounded-xl bg-accent px-3.5 py-2.5 text-xs font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                >
                  {startingPlayoffs ? 'Armando...' : 'Confirmar Playoffs'}
                </button>
              </div>
            </section>
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={undoRoundOpen}
        title={`Deshacer ronda ${standings.lastRound}`}
        description={`Se eliminan los cruces de la ronda ${standings.lastRound} para volver a editar la ronda anterior.`}
        confirmLabel="Sí, deshacer"
        tone="warning"
        loading={undoingRound}
        onConfirm={handleConfirmUndoRound}
        onClose={() => setUndoRoundOpen(false)}
      />

      <ConfirmDialog
        open={undoPlayoffsOpen}
        title="Cancelar playoffs"
        description="Se eliminan las llaves de playoffs y el torneo vuelve a la fase suiza."
        confirmLabel="Sí, cancelar"
        tone="warning"
        loading={undoingPlayoffs}
        onConfirm={handleConfirmUndoPlayoffs}
        onClose={() => setUndoPlayoffsOpen(false)}
      />
    </div>
  );
}
