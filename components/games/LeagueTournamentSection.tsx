'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeLeagueStandings,
  formatEntrantName,
  formatMatchGamesSummary,
  formatMatchSeriesTag,
} from '../../lib/games';
import type {
  Member,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
} from '../../lib/types';
import { EditScheduleModal } from './EditScheduleModal';

type LeagueViewTab = 'table' | 'rounds';

type LeagueTournamentSectionProps = {
  tournament: Tournament;
  matches: TournamentMatch[];
  memberById: Map<string, Member>;
  entrantById: Map<string, TournamentEntrant>;
  isCreator: boolean;
  completing: boolean;
  onSelectMatch: (match: TournamentMatch) => void;
  onCompleteWithChampion: (championEntrantId: string) => Promise<void>;
  onReload: () => Promise<void>;
};

export function LeagueTournamentSection({
  tournament,
  matches,
  memberById,
  entrantById,
  isCreator,
  completing,
  onSelectMatch,
  onCompleteWithChampion,
  onReload,
}: LeagueTournamentSectionProps) {
  const [viewTab, setViewTab] = useState<LeagueViewTab>('table');
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [pickedChampionId, setPickedChampionId] = useState<string>('');
  const [editScheduleOpen, setEditScheduleOpen] = useState(false);
  const initRef = useRef<string | null>(null);

  const standings = useMemo(
    () => computeLeagueStandings(tournament, matches, memberById),
    [tournament, matches, memberById]
  );

  const leagueMatches = useMemo(
    () =>
      matches
        .filter((m) => m.bracket_side === 'league')
        .sort((a, b) => a.round - b.round || a.match_index - b.match_index),
    [matches]
  );

  const totalDates = useMemo(
    () => leagueMatches.reduce((max, m) => Math.max(max, m.round), 0),
    [leagueMatches]
  );

  const matchesByRound = useMemo(() => {
    const map = new Map<number, TournamentMatch[]>();
    for (let r = 1; r <= totalDates; r++) {
      map.set(r, []);
    }
    for (const m of leagueMatches) {
      const list = map.get(m.round) ?? [];
      list.push(m);
      map.set(m.round, list);
    }
    return map;
  }, [leagueMatches, totalDates]);

  useEffect(() => {
    if (initRef.current === tournament.id) return;
    initRef.current = tournament.id;

    for (let r = 1; r <= totalDates; r++) {
      const list = matchesByRound.get(r) ?? [];
      if (list.some((m) => !m.is_bye && m.status === 'pending')) {
        setSelectedRound(r);
        return;
      }
    }
    setSelectedRound(Math.max(1, totalDates));
  }, [tournament.id, totalDates, matchesByRound]);

  const tiedLeaders = useMemo(
    () => standings.rows.filter((r) => r.rank === 1),
    [standings.rows]
  );

  useEffect(() => {
    if (tiedLeaders.length > 0 && !tiedLeaders.some((l) => l.entrantId === pickedChampionId)) {
      setPickedChampionId(tiedLeaders[0].entrantId);
    }
  }, [tiedLeaders, pickedChampionId]);

  const roundMatches = matchesByRound.get(selectedRound) ?? [];
  const playableMatches = roundMatches.filter(
    (m) => !(m.is_bye || m.status === 'bye')
  );
  const byeMatches = roundMatches.filter(
    (m) => m.is_bye || m.status === 'bye'
  );

  const canEdit = isCreator && tournament.status === 'active';

  function getName(entrantId: string | null): string {
    if (!entrantId) return 'Por definir';
    return formatEntrantName(entrantById.get(entrantId), memberById);
  }

  return (
    <div className="space-y-3">
      {/* Selector Tabla | Fechas */}
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-surface p-1.5">
        <button
          type="button"
          onClick={() => setViewTab('table')}
          className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
            viewTab === 'table'
              ? 'border-border bg-surface-elevated text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Tabla
          {viewTab === 'table' && (
            <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setViewTab('rounds')}
          className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
            viewTab === 'rounds'
              ? 'border-border bg-surface-elevated text-text'
              : 'border-transparent text-text-muted hover:text-text'
          }`}
        >
          Fechas
          {viewTab === 'rounds' && (
            <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent-bright align-middle" />
          )}
        </button>
      </div>

      {viewTab === 'table' ? (
        <div className="space-y-3">
          <section className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-4 text-center">#</span>
                <span>
                  {tournament.entry_type === 'team' ? 'Equipo' : 'Participante'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-right tabular-nums">
                <span className="w-5">PJ</span>
                <span className="w-5">G</span>
                {standings.allowDraws && <span className="w-5">E</span>}
                <span className="w-5">P</span>
                {standings.hasNumericScores && <span className="w-7">DG</span>}
                <span className="w-7 text-text">Pts</span>
              </div>
            </div>

            <ul className="divide-y divide-border/70">
              {standings.rows.map((row) => (
                <li
                  key={row.entrantId}
                  className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`w-4 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                        row.rank === 1 ? 'text-accent-bright' : 'text-text-muted'
                      }`}
                    >
                      {row.rank}
                    </span>
                    <span className="truncate font-medium text-text">
                      {row.label}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 text-right tabular-nums">
                    <span className="w-5 text-text-muted">{row.played}</span>
                    <span className="w-5 text-text-muted">{row.wins}</span>
                    {standings.allowDraws && (
                      <span className="w-5 text-text-muted">{row.draws}</span>
                    )}
                    <span className="w-5 text-text-muted">{row.losses}</span>
                    {standings.hasNumericScores && (
                      <span className="w-7 text-text-muted">
                        {row.scoreDiff > 0 ? `+${row.scoreDiff}` : row.scoreDiff}
                      </span>
                    )}
                    <span className="w-7 font-display font-bold text-text">
                      {row.points}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <p className="px-1 text-[11px] tabular-nums text-text-muted">
            {standings.completedMatches} de {standings.totalMatches} partidos
            jugados
          </p>

          {/* Finalizar liga (solo creador cuando terminaron todos los partidos) */}
          {canEdit && standings.allCompleted && tiedLeaders.length > 0 && (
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
        </div>
      ) : (
        <div className="space-y-3">
          {(totalDates > 1 || canEdit) && (
            <div className="flex items-center justify-between gap-2">
              {totalDates > 1 ? (
                <div className="-mx-1 flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-1">
                  {Array.from({ length: totalDates }, (_, i) => i + 1).map(
                    (r) => {
                      const rList = matchesByRound.get(r) ?? [];
                      const rDone =
                        rList.length > 0 &&
                        rList
                          .filter((m) => !m.is_bye)
                          .every((m) => m.status === 'completed');
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setSelectedRound(r)}
                          className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition ${
                            selectedRound === r
                              ? 'border-border bg-surface-elevated text-text'
                              : rDone
                                ? 'border-border/50 bg-transparent text-text-muted/70 hover:text-text'
                                : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                          }`}
                        >
                          F{r}
                        </button>
                      );
                    }
                  )}
                </div>
              ) : (
                <span className="text-xs text-text-muted">F1</span>
              )}

              {canEdit && (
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
            {playableMatches.map((m) => {
              const isCompleted = m.status === 'completed';
              const winA =
                isCompleted && !m.is_draw && m.winner_entrant_id === m.entrant_a_id;
              const winB =
                isCompleted && !m.is_draw && m.winner_entrant_id === m.entrant_b_id;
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

                  {(m.is_draw || canEdit) && (
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-text-muted">
                      <span>
                        {m.is_draw
                          ? 'Empate'
                          : canEdit
                            ? isCompleted
                              ? 'Editar resultado'
                              : 'Tocar para cargar resultado'
                            : ''}
                      </span>
                      {m.is_draw && canEdit && <span>Editar</span>}
                    </div>
                  )}
                </>
              );

              if (canEdit) {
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

          {byeMatches.length > 0 && (
            <div className="px-1 text-xs text-text-muted">
              {byeMatches.map((m) => {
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

      {canEdit && (
        <EditScheduleModal
          open={editScheduleOpen}
          tournament={tournament}
          matches={matches}
          bracketSide="league"
          groupIndex={null}
          memberById={memberById}
          entrantById={entrantById}
          onSaved={onReload}
          onClose={() => setEditScheduleOpen(false)}
        />
      )}
    </div>
  );
}
