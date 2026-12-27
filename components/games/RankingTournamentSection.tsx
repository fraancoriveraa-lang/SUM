'use client';

import { useEffect, useMemo, useState } from 'react';
import { computeAutoRanking, formatEntrantName } from '../../lib/games';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Member,
  RankingSortDirection,
  Tournament,
  TournamentEntrant,
  TournamentStandingEntry,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type RankingDraftRow = {
  entrant_id: string;
  tiedWithPrev: boolean;
  score_text: string;
};

type RankingTournamentSectionProps = {
  tournament: Tournament;
  memberById: Map<string, Member>;
  entrantById: Map<string, TournamentEntrant>;
  isCreator: boolean;
  onUpdated: (tournament: Tournament) => void;
};

function buildInitialDraft(tournament: Tournament): RankingDraftRow[] {
  const source: TournamentStandingEntry[] =
    tournament.standings &&
    tournament.standings.length === tournament.entrants.length
      ? tournament.standings
      : tournament.entrants.map((ent, idx) => ({
          entrant_id: ent.id,
          rank: idx + 1,
          score_text: null,
        }));

  return source.map((row, idx) => ({
    entrant_id: row.entrant_id,
    tiedWithPrev: idx > 0 && row.rank === source[idx - 1].rank,
    score_text: row.score_text ?? '',
  }));
}

export function RankingTournamentSection({
  tournament,
  memberById,
  entrantById,
  isCreator,
  onUpdated,
}: RankingTournamentSectionProps) {
  const showScoreCol = Boolean(tournament.format_settings?.show_score_label);
  const initialSort: RankingSortDirection =
    tournament.format_settings?.ranking_sort === 'asc' ? 'asc' : 'desc';

  const [rankingSort, setRankingSort] =
    useState<RankingSortDirection>(initialSort);
  const [rows, setRows] = useState<RankingDraftRow[]>(() =>
    buildInitialDraft(tournament)
  );
  const [saving, setSaving] = useState<'draft' | 'finalize' | null>(null);
  const [confirmTieFinalize, setConfirmTieFinalize] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const nextSort: RankingSortDirection =
      tournament.format_settings?.ranking_sort === 'asc' ? 'asc' : 'desc';
    setRankingSort(nextSort);
    setRows(buildInitialDraft(tournament));
    setConfirmTieFinalize(false);
    setError(null);
  }, [tournament]);

  // En modo auto-ranking (showScoreCol = true): calculamos puestos en vivo sin saltar el DOM al tipear
  const autoRankedResult = useMemo(
    () => computeAutoRanking(rows, rankingSort),
    [rows, rankingSort]
  );

  const liveAutoRankById = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const item of autoRankedResult) {
      map.set(item.entrant_id, item.rank);
    }
    return map;
  }, [autoRankedResult]);

  // En modo manual (showScoreCol = false): usamos orden actual y botón '='
  const manualComputedRows = useMemo(() => {
    let currentRank = 1;
    return rows.map((row, idx) => {
      if (idx === 0) {
        currentRank = 1;
      } else if (!row.tiedWithPrev) {
        currentRank = idx + 1;
      }
      return {
        ...row,
        rank: currentRank as number | null,
      };
    });
  }, [rows]);

  const displayedRows = useMemo(() => {
    if (!showScoreCol) return manualComputedRows;
    return rows.map((row) => ({
      ...row,
      rank: liveAutoRankById.get(row.entrant_id) ?? null,
    }));
  }, [showScoreCol, manualComputedRows, rows, liveAutoRankById]);

  const autoFirstPlaceCount = useMemo(
    () => autoRankedResult.filter((r) => r.rank === 1).length,
    [autoRankedResult]
  );

  const manualFirstPlaceCount = useMemo(
    () => manualComputedRows.filter((r) => r.rank === 1).length,
    [manualComputedRows]
  );

  const firstPlaceCount = showScoreCol
    ? autoFirstPlaceCount
    : manualFirstPlaceCount;

  const scorePlaceholder =
    tournament.format_settings?.score_label?.trim() || 'Puntaje';
  const canEdit = isCreator && tournament.status === 'active';

  function reorderNow(direction: RankingSortDirection = rankingSort) {
    setRows((prev) => {
      const sorted = computeAutoRanking(prev, direction);
      return sorted.map((item, idx) => ({
        entrant_id: item.entrant_id,
        score_text: item.score_text,
        tiedWithPrev:
          idx > 0 &&
          item.rank !== null &&
          sorted[idx - 1].rank !== null &&
          item.rank === sorted[idx - 1].rank,
      }));
    });
  }

  function handleSortDirectionChange(nextDir: RankingSortDirection) {
    if (nextDir === rankingSort) return;
    setRankingSort(nextDir);
    setConfirmTieFinalize(false);
    setSavedNotice(null);
    setError(null);
    reorderNow(nextDir);
  }

  function moveRow(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    setConfirmTieFinalize(false);
    setSavedNotice(null);
    setError(null);
    setRows((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next.map((r, i) => (i === 0 ? { ...r, tiedWithPrev: false } : r));
    });
  }

  function toggleTie(index: number) {
    if (index <= 0) return;
    setConfirmTieFinalize(false);
    setSavedNotice(null);
    setError(null);
    setRows((prev) =>
      prev.map((r, i) =>
        i === index ? { ...r, tiedWithPrev: !r.tiedWithPrev } : r
      )
    );
  }

  function updateScore(index: number, value: string) {
    setConfirmTieFinalize(false);
    setSavedNotice(null);
    setError(null);
    setRows((prev) =>
      prev.map((r, i) => (i === index ? { ...r, score_text: value } : r))
    );
  }

  async function handleSave(finalize: boolean) {
    if (!supabase) return;

    let payload: {
      entrant_id: string;
      rank: number;
      score_text: string | null;
    }[];

    if (showScoreCol) {
      const sorted = computeAutoRanking(rows, rankingSort);
      const validFirstCount = sorted.filter((r) => r.rank === 1).length;

      if (finalize && validFirstCount < 1) {
        setError('Cargá al menos un puntaje numérico para definir el 1° puesto.');
        return;
      }

      // Reordenar visualmente y armar payload garantizando rank >= 1
      setRows(
        sorted.map((item, idx) => ({
          entrant_id: item.entrant_id,
          score_text: item.score_text,
          tiedWithPrev:
            idx > 0 &&
            item.rank !== null &&
            sorted[idx - 1].rank !== null &&
            item.rank === sorted[idx - 1].rank,
        }))
      );

      payload = sorted.map((r, idx) => ({
        entrant_id: r.entrant_id,
        rank: r.rank ?? idx + 1,
        score_text: r.score_text.trim() || null,
      }));
    } else {
      if (finalize && manualFirstPlaceCount < 1) {
        setError('Definí al menos un 1° puesto antes de finalizar.');
        return;
      }

      payload = manualComputedRows.map((r, idx) => ({
        entrant_id: r.entrant_id,
        rank: r.rank ?? idx + 1,
        score_text: r.score_text.trim() || null,
      }));
    }

    try {
      setSaving(finalize ? 'finalize' : 'draft');
      setConfirmTieFinalize(false);
      setError(null);
      setSavedNotice(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'save_ranking_standings',
        {
          p_tournament_id: tournament.id,
          p_standings: payload,
          p_finalize: finalize,
          p_ranking_sort: showScoreCol ? rankingSort : null,
        }
      );

      if (rpcError) throw rpcError;

      onUpdated(data as Tournament);
      if (!finalize) {
        setSavedNotice('Borrador guardado');
        setTimeout(() => setSavedNotice(null), 2000);
      }
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo guardar la clasificación.'));
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
          {error}
        </div>
      )}

      {savedNotice && (
        <div className="rounded-xl border border-positive/40 bg-positive/10 px-3.5 py-2 text-xs text-text">
          {savedNotice}
        </div>
      )}

      {/* Control de orden automático (solo creador, torneo activo, con puntaje) */}
      {canEdit && showScoreCol && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Criterio de orden"
            className="inline-flex rounded-xl border border-border bg-surface p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rankingSort === 'desc'}
              onClick={() => handleSortDirectionChange('desc')}
              className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                rankingSort === 'desc'
                  ? 'bg-surface-elevated text-text'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Mayor gana
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rankingSort === 'asc'}
              onClick={() => handleSortDirectionChange('asc')}
              className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                rankingSort === 'asc'
                  ? 'bg-surface-elevated text-text'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Menor gana
            </button>
          </div>

          <button
            type="button"
            onClick={() => reorderNow()}
            className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text transition hover:border-text-muted/60"
          >
            Ordenar
          </button>
        </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-bg/40 px-3.5 py-2 text-[10px] font-semibold tracking-wide text-text-muted uppercase">
          <div className="flex items-center gap-2.5">
            <span className="w-5 text-center">#</span>
            <span>
              {tournament.entry_type === 'team' ? 'Equipo' : 'Participante'}
            </span>
          </div>
          {showScoreCol && (
            <span className="shrink-0">{scorePlaceholder}</span>
          )}
        </div>

        <ul className="divide-y divide-border/70">
          {displayedRows.map((row, idx) => {
            const entrant = entrantById.get(row.entrant_id);
            const firstPlayer = entrant?.players[0];
            const isSoloGuest =
              tournament.entry_type === 'solo' &&
              firstPlayer?.member_id === null;
            const claimed =
              !firstPlayer || firstPlayer.member_id === null
                ? false
                : (memberById.get(firstPlayer.member_id)?.user_id ?? null) !==
                  null;

            return (
              <li
                key={row.entrant_id}
                className="flex items-center justify-between gap-2 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className={`w-5 shrink-0 text-center font-display text-xs font-bold tabular-nums ${
                      row.rank === 1 ? 'text-accent-bright' : 'text-text-muted'
                    }`}
                  >
                    {row.rank ?? '—'}
                  </span>

                  {firstPlayer && (
                    <MemberAvatar
                      name={firstPlayer.display_name}
                      seed={firstPlayer.member_id ?? firstPlayer.display_name}
                      size="xs"
                      claimed={claimed}
                    />
                  )}

                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-text">
                      {formatEntrantName(entrant, memberById)}
                    </span>
                    {isSoloGuest && (
                      <span className="shrink-0 text-[10px] text-text-muted">
                        Inv.
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {showScoreCol &&
                    (canEdit ? (
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`${scorePlaceholder} de ${formatEntrantName(entrant, memberById)}`}
                        value={row.score_text}
                        onChange={(e) => updateScore(idx, e.target.value)}
                        onBlur={() => reorderNow()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            reorderNow();
                            e.currentTarget.blur();
                          }
                        }}
                        maxLength={24}
                        placeholder={scorePlaceholder}
                        className="w-24 rounded-lg border border-border bg-surface-elevated px-2 py-1 text-right text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                      />
                    ) : row.score_text ? (
                      <span className="text-xs font-medium tabular-nums text-text-muted">
                        {row.score_text}
                      </span>
                    ) : null)}

                  {canEdit && !showScoreCol && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label="Empatar con el de arriba"
                        title="Empatar con el de arriba"
                        onClick={() => toggleTie(idx)}
                        className={`flex h-7 w-6 items-center justify-center rounded-md border text-[11px] font-bold transition disabled:invisible ${
                          row.tiedWithPrev
                            ? 'border-accent-bright bg-accent/15 text-accent-bright'
                            : 'border-border bg-bg/60 text-text-muted hover:text-text'
                        }`}
                      >
                        =
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label="Subir puesto"
                        onClick={() => moveRow(idx, -1)}
                        className="flex h-7 w-6 items-center justify-center rounded-md border border-border bg-bg/60 text-xs text-text-muted transition hover:text-text disabled:opacity-30"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={idx === rows.length - 1}
                        aria-label="Bajar puesto"
                        onClick={() => moveRow(idx, 1)}
                        className="flex h-7 w-6 items-center justify-center rounded-md border border-border bg-bg/60 text-xs text-text-muted transition hover:text-text disabled:opacity-30"
                      >
                        ↓
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {canEdit && (
        <div className="space-y-2">
          {firstPlaceCount > 1 && (
            <p className="text-[11px] text-text-muted">
              Empate en el 1° puesto: los {firstPlaceCount} ganan y suman 1
              título.
            </p>
          )}
          {showScoreCol && firstPlaceCount === 0 && (
            <p className="text-[11px] text-text-muted">
              Cargá números o tiempos (MM:SS) para ordenar automáticamente.
            </p>
          )}

          {confirmTieFinalize && firstPlaceCount > 1 && (
            <div className="rounded-xl border border-accent/40 bg-surface-elevated p-3">
              <p className="text-xs font-semibold text-text">
                ¿Finalizar con {firstPlaceCount} campeones empatados?
              </p>
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => setConfirmTieFinalize(false)}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => handleSave(true)}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text hover:brightness-105 disabled:opacity-50"
                >
                  {saving === 'finalize'
                    ? 'Finalizando...'
                    : 'Sí, finalizar con empate'}
                </button>
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving !== null}
              onClick={() => handleSave(false)}
              className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-xs font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-50"
            >
              {saving === 'draft' ? 'Guardando...' : 'Guardar borrador'}
            </button>
            <button
              type="button"
              disabled={saving !== null || firstPlaceCount < 1}
              onClick={() => {
                if (firstPlaceCount > 1) {
                  setConfirmTieFinalize(true);
                } else {
                  handleSave(true);
                }
              }}
              className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving === 'finalize'
                ? 'Finalizando...'
                : firstPlaceCount > 1
                  ? 'Finalizar con empate'
                  : 'Finalizar torneo'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
