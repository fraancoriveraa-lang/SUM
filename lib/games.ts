import type {
  GameFormat,
  GameMatch,
  GameMatchPlayer,
  GameMatchSide,
  Member,
  RankingSortDirection,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
  TournamentMatchGame,
  TournamentSeriesBestOf,
} from './types';

export type GameCatalogEntry = {
  key: string;
  name: string;
  count: number;
};

export type TitleRankingRow = {
  rank: number;
  identityKey: string;
  memberId: string | null;
  displayName: string;
  isGuest: boolean;
  claimed: boolean;
  titles: number;
};

export type GameRankingRow = {
  rank: number;
  identityKey: string;
  memberId: string | null;
  displayName: string;
  isGuest: boolean;
  claimed: boolean;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  winRate: number;
  winStreak: number;
};

export type TournamentPodium = {
  firstId: string | null;
  secondId: string | null;
  thirdId: string | null;
};

export type LeagueStandingRow = {
  rank: number;
  entrantId: string;
  label: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  scoreFor: number;
  scoreAgainst: number;
  scoreDiff: number;
};

export type LeagueStandingsResult = {
  rows: LeagueStandingRow[];
  hasNumericScores: boolean;
  allowDraws: boolean;
  completedMatches: number;
  totalMatches: number;
  allCompleted: boolean;
};

export type SwissEntrantStatus = 'qualified' | 'eliminated' | 'active';

export type SwissStandingRow = {
  rank: number;
  entrantId: string;
  label: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  byes: number;
  buchholz: number;
  opponents: string[];
  swissStatus: SwissEntrantStatus;
  scoreFor: number;
  scoreAgainst: number;
  scoreDiff: number;
};

export type SwissStandingsResult = {
  rows: SwissStandingRow[];
  swissMode: 'worlds' | 'fixed';
  allowDraws: boolean;
  winsToAdvance: number;
  lossesToEliminate: number;
  totalConfiguredRounds: number;
  playoffSize: 0 | 2 | 4 | 8;
  hasThirdPlace: boolean;
  lastRound: number;
  currentRoundComplete: boolean;
  activeCount: number;
  qualifiedCount: number;
  hasNumericScores: boolean;
};

export type ProposedSwissRound = {
  pairs: { a: string; b: string | null }[];
  rematches: { pairIndex: number }[];
};

/**
 * Standard competition ranking ("1, 1, 3"):
 * Si un ítem empata con el anterior hereda su puesto; si no, toma índice + 1.
 */
export function assignCompetitionRanks<T>(
  items: T[],
  isTied: (prev: T, curr: T) => boolean
): (T & { rank: number })[] {
  let currentRank = 1;
  return items.map((item, idx) => {
    if (idx > 0 && !isTied(items[idx - 1], item)) {
      currentRank = idx + 1;
    }
    return { ...item, rank: currentRank };
  });
}

/**
 * Valida propiedad exclusiva del creador del torneo (misma regla que en Postgres;
 * NO incluye al admin del grupo).
 */
export function isTournamentCreator(
  tournament: Tournament,
  mySeat: Member | null,
  userId: string | null
): boolean {
  if (!userId || !mySeat || mySeat.status !== 'active') return false;
  if (tournament.created_by_member_id !== null) {
    return tournament.created_by_member_id === mySeat.id;
  }
  return tournament.created_by_user_id === userId;
}

/**
 * Parsea un marcador estrictamente numérico (entero o decimal con "." o ",").
 * Rechaza textos como "2-1", "W/O" o vacíos devolviendo null.
 */
export function parseStrictNumericScore(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+([.,]\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed.replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

export const parseNumericScore = parseStrictNumericScore;

/**
 * Parsea un marcador numérico tratando cadenas vacías como 0.
 * Si el texto no es numérico (ej. "W/O"), devuelve null.
 */
export function parseScoreOrZero(raw: string): number | null {
  if (raw.trim() === '') return 0;
  return parseStrictNumericScore(raw);
}

export function getTournamentDefaultBestOf(
  tournament: Tournament
): TournamentSeriesBestOf {
  const value = tournament.format_settings?.default_best_of;
  if (value === 3 || value === 5) return value;
  return 1;
}

export function getMatchBestOf(
  match: TournamentMatch,
  tournament: Tournament
): TournamentSeriesBestOf {
  if (match.best_of === 3 || match.best_of === 5) return match.best_of;
  if (match.best_of === 1) return 1;
  return getTournamentDefaultBestOf(tournament);
}

export function formatMatchSeriesTag(match: TournamentMatch): string | null {
  if (match.best_of && match.best_of > 1) {
    return `Bo${match.best_of}`;
  }
  return null;
}

export function formatMatchGamesSummary(
  games: TournamentMatchGame[] | null | undefined
): string | null {
  if (!Array.isArray(games) || games.length === 0) return null;
  return games
    .map((g) => `${g.score_a || '0'}-${g.score_b || '0'}`)
    .join(', ');
}

export function countSeriesWinsFromGames(
  games: { winner: TournamentMatchGame['winner'] }[]
): { winsA: number; winsB: number } {
  let winsA = 0;
  let winsB = 0;
  for (const g of games) {
    if (g.winner === 'a') winsA += 1;
    else if (g.winner === 'b') winsB += 1;
  }
  return { winsA, winsB };
}

/**
 * Parsea una métrica de ranking: número decimal/entero o tiempo MM:SS(.d) / HH:MM:SS(.d) en segundos.
 * Vacío o texto no interpretable devuelve null.
 */
export function parseRankingMetric(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const num = parseStrictNumericScore(trimmed);
  if (num !== null) return num;

  const mmss = /^(\d+):([0-5]?\d)(?:[.,](\d+))?$/.exec(trimmed);
  if (mmss) {
    const mins = Number(mmss[1]);
    const secs = Number(mmss[2]);
    const frac = mmss[3] ? Number(`0.${mmss[3]}`) : 0;
    const total = mins * 60 + secs + frac;
    return Number.isFinite(total) ? total : null;
  }

  const hhmmss = /^(\d+):([0-5]?\d):([0-5]?\d)(?:[.,](\d+))?$/.exec(trimmed);
  if (hhmmss) {
    const hrs = Number(hhmmss[1]);
    const mins = Number(hhmmss[2]);
    const secs = Number(hhmmss[3]);
    const frac = hhmmss[4] ? Number(`0.${hhmmss[4]}`) : 0;
    const total = hrs * 3600 + mins * 60 + secs + frac;
    return Number.isFinite(total) ? total : null;
  }

  return null;
}

/**
 * Ordena filas de ranking automáticamente por métrica válida (mayor o menor gana),
 * aplica standard competition ranking (1, 1, 3) y deja sin métrica al final con rank null.
 */
export function computeAutoRanking<T extends { score_text: string }>(
  rows: T[],
  direction: RankingSortDirection = 'desc'
): (T & { metric: number | null; rank: number | null })[] {
  const indexed = rows.map((row, originalIndex) => ({
    row,
    originalIndex,
    metric: parseRankingMetric(row.score_text),
  }));

  const valid = indexed
    .filter((item): item is { row: T; originalIndex: number; metric: number } =>
      item.metric !== null
    )
    .sort((a, b) => {
      const diff =
        direction === 'asc' ? a.metric - b.metric : b.metric - a.metric;
      if (Math.abs(diff) > 1e-9) return diff;
      return a.originalIndex - b.originalIndex;
    });

  const rankedValid = assignCompetitionRanks(
    valid,
    (prev, curr) => Math.abs(prev.metric - curr.metric) <= 1e-9
  ).map((item) => ({
    ...item.row,
    metric: item.metric,
    rank: item.rank as number | null,
  }));

  const invalid = indexed
    .filter((item) => item.metric === null)
    .map((item) => ({
      ...item.row,
      metric: null as number | null,
      rank: null as number | null,
    }));

  return [...rankedValid, ...invalid];
}

export function getGroupLabel(groupIndex: number, groupCount: number): string {
  if (groupCount <= 1) return 'Tabla única';
  const letter = String.fromCharCode(65 + Math.max(0, Math.min(25, groupIndex)));
  return `Grupo ${letter}`;
}

export type GameRankingResult = {
  rows: GameRankingRow[];
  hasDraws: boolean;
  totalMatches: number;
};

const ACCENT_MAP: Record<string, string> = {
  á: 'a',
  à: 'a',
  ä: 'a',
  â: 'a',
  é: 'e',
  è: 'e',
  ë: 'e',
  ê: 'e',
  í: 'i',
  ì: 'i',
  ï: 'i',
  î: 'i',
  ó: 'o',
  ò: 'o',
  ö: 'o',
  ô: 'o',
  ú: 'u',
  ù: 'u',
  ü: 'u',
  û: 'u',
};

/**
 * Normaliza un nombre de juego o invitado sin depender de Intl/extensiones:
 * trim, colapsar espacios, minúsculas y sin tildes.
 */
export function normalizeGameKey(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[áàäâéèëêíìïîóòöôúùüû]/g, (ch) => ACCENT_MAP[ch] ?? ch);
}

export function getGameFormatLabel(format: GameFormat): string {
  if (format === '1v1') return '1v1';
  if (format === 'teams') return 'Equipos';
  return 'Todos';
}

export function sortGameMatches(matches: GameMatch[]): GameMatch[] {
  return [...matches].sort((a, b) => {
    const dateDiff = b.played_at.localeCompare(a.played_at);
    if (dateDiff !== 0) return dateDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}

export function getGameCatalog(matches: GameMatch[]): GameCatalogEntry[] {
  const ordered = sortGameMatches(matches);
  const byKey = new Map<string, GameCatalogEntry>();

  for (const match of ordered) {
    const key = match.game_key || normalizeGameKey(match.game_name);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      byKey.set(key, {
        key,
        name: match.game_name,
        count: 1,
      });
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );
}

export function getPlayerIdentityKey(player: GameMatchPlayer): string {
  if (player.member_id !== null) {
    return `member:${player.member_id}`;
  }
  return `guest:${normalizeGameKey(player.display_name)}`;
}

export function resolvePlayerDisplayName(
  player: GameMatchPlayer,
  memberById: Map<string, Member>
): string {
  if (player.member_id !== null) {
    const found = memberById.get(player.member_id);
    if (found) return found.display_name;
  }
  return player.display_name;
}

export function formatSideDisplayName(
  side: GameMatchSide,
  memberById: Map<string, Member>
): string {
  const label = side.label?.trim();
  if (label) return label;
  return side.players
    .map((p) => resolvePlayerDisplayName(p, memberById))
    .join(' y ');
}

export function formatMatchResultSummary(
  match: GameMatch,
  memberById: Map<string, Member>
): string {
  if (match.outcome === 'draw') {
    return 'Empate';
  }
  const winners = match.sides.filter((s) => s.is_winner);
  if (winners.length === 0) {
    return 'Sin resultado';
  }
  return winners
    .map((s) => formatSideDisplayName(s, memberById))
    .join(', ');
}

export function calculateGameRanking(
  matches: GameMatch[],
  members: Member[],
  filterGameKey: string | 'all' = 'all'
): GameRankingResult {
  const memberById = new Map<string, Member>();
  for (const m of members) {
    memberById.set(m.id, m);
  }

  const filtered = sortGameMatches(
    filterGameKey === 'all'
      ? matches
      : matches.filter(
          (m) => (m.game_key || normalizeGameKey(m.game_name)) === filterGameKey
        )
  );

  type Acc = {
    identityKey: string;
    memberId: string | null;
    displayName: string;
    isGuest: boolean;
    claimed: boolean;
    played: number;
    wins: number;
    draws: number;
    losses: number;
    winStreak: number;
    streakOpen: boolean;
  };

  const map = new Map<string, Acc>();
  let hasDraws = false;

  // Como filtered está ordenado por played_at desc, created_at desc,
  // la racha actual cuenta victorias consecutivas hasta el primer empate o derrota.
  for (const match of filtered) {
    if (match.outcome === 'draw') {
      hasDraws = true;
    }

    for (const side of match.sides) {
      const outcomeForSide: 'win' | 'draw' | 'loss' =
        match.outcome === 'draw'
          ? 'draw'
          : side.is_winner
            ? 'win'
            : 'loss';

      for (const player of side.players) {
        const identityKey = getPlayerIdentityKey(player);
        let entry = map.get(identityKey);

        if (!entry) {
          const isGuest = player.member_id === null;
          const member =
            player.member_id !== null
              ? memberById.get(player.member_id)
              : undefined;

          entry = {
            identityKey,
            memberId: player.member_id,
            displayName: member ? member.display_name : player.display_name,
            isGuest,
            claimed: isGuest ? false : member ? member.user_id !== null : true,
            played: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            winStreak: 0,
            streakOpen: true,
          };
          map.set(identityKey, entry);
        }

        entry.played += 1;
        if (outcomeForSide === 'win') {
          entry.wins += 1;
          if (entry.streakOpen) {
            entry.winStreak += 1;
          }
        } else if (outcomeForSide === 'draw') {
          entry.draws += 1;
          entry.streakOpen = false;
        } else {
          entry.losses += 1;
          entry.streakOpen = false;
        }
      }
    }
  }

  const sorted = Array.from(map.values())
    .map((entry) => ({
      identityKey: entry.identityKey,
      memberId: entry.memberId,
      displayName: entry.displayName,
      isGuest: entry.isGuest,
      claimed: entry.claimed,
      played: entry.played,
      wins: entry.wins,
      draws: entry.draws,
      losses: entry.losses,
      winRate:
        entry.played > 0 ? Math.round((entry.wins / entry.played) * 100) : 0,
      winStreak: entry.winStreak,
    }))
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (b.played !== a.played) return b.played - a.played;
      return a.displayName.localeCompare(b.displayName);
    });

  const rows: GameRankingRow[] = assignCompetitionRanks(
    sorted,
    (prev, curr) => prev.wins === curr.wins && prev.winRate === curr.winRate
  );

  return {
    rows,
    hasDraws,
    totalMatches: filtered.length,
  };
}

export function calculateBracketSize(count: number): 2 | 4 | 8 | 16 {
  if (count <= 2) return 2;
  if (count <= 4) return 4;
  if (count <= 8) return 8;
  return 16;
}

export function buildSeedOrder(bracketSize: 2 | 4 | 8 | 16): number[] {
  if (bracketSize === 2) return [1, 2];
  if (bracketSize === 4) return [1, 4, 2, 3];
  if (bracketSize === 8) return [1, 8, 4, 5, 2, 7, 3, 6];
  return [1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11];
}

export function getTournamentChampionIds(tournament: Tournament): string[] {
  if (tournament.status !== 'completed') return [];
  if (
    Array.isArray(tournament.champion_entrant_ids) &&
    tournament.champion_entrant_ids.length > 0
  ) {
    return tournament.champion_entrant_ids;
  }
  return tournament.champion_entrant_id ? [tournament.champion_entrant_id] : [];
}

export function formatNamesList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} y ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

export function getRoundLabel(round: number, totalRounds: number): string {
  const fromEnd = totalRounds - round;
  if (fromEnd === 0) return 'Final';
  if (fromEnd === 1) return 'Semis';
  if (fromEnd === 2) return 'Cuartos';
  if (fromEnd === 3) return 'Octavos';
  return `Ronda ${round}`;
}

export function getLosersRoundLabel(
  round: number,
  totalLosersRounds: number
): string {
  if (round === totalLosersRounds) return 'Final Perdedores';
  if (round === totalLosersRounds - 1 && totalLosersRounds >= 2) {
    return 'Semis Perdedores';
  }
  return `Perdedores R${round}`;
}

export function getTournamentFormatLabel(tournament: Tournament): string {
  if (tournament.mode === 'league') return 'Liga';
  if (tournament.mode === 'swiss') {
    return tournament.format_settings?.swiss_mode === 'worlds'
      ? 'Suizo · Worlds'
      : 'Suizo';
  }
  if (tournament.mode === 'groups_knockout') {
    const gc = tournament.format_settings?.group_count ?? 2;
    return gc <= 1 ? 'Liguilla + Playoffs' : `Mundial · ${gc} grupos`;
  }
  if (tournament.mode === 'ranking') return 'Ranking único';
  if (tournament.mode === 'quick') return 'Solo campeón';
  return tournament.bracket_style === 'double'
    ? 'Elim. doble'
    : 'Elim. simple';
}

export function getTournamentShortTag(tournament: Tournament): string | null {
  if (tournament.mode === 'league') return 'Liga';
  if (tournament.mode === 'swiss') return 'Suizo';
  if (tournament.mode === 'groups_knockout') {
    return (tournament.format_settings?.group_count ?? 2) <= 1
      ? 'Liguilla'
      : 'Mundial';
  }
  if (tournament.mode === 'ranking') return 'Ranking';
  if (tournament.mode === 'bracket' && tournament.bracket_style === 'double') {
    return 'Doble';
  }
  return null;
}

export function getTournamentActiveStatusLabel(
  tournament: Tournament,
  matches: TournamentMatch[]
): string {
  if (tournament.status === 'completed') return 'Finalizado';

  if (tournament.mode === 'groups_knockout') {
    if (tournament.current_stage === 'playoffs') return 'Playoffs';
    const groupMatches = matches.filter(
      (m) => m.tournament_id === tournament.id && m.bracket_side === 'group'
    );
    const pendingRounds = groupMatches
      .filter((m) => !m.is_bye && m.status === 'pending')
      .map((m) => m.round);
    if (pendingRounds.length > 0) {
      return `Grupos · F${Math.min(...pendingRounds)}`;
    }
    if (groupMatches.length > 0) return 'Grupos completos';
    return 'En curso';
  }

  if (tournament.mode === 'league') {
    const leagueMatches = matches.filter(
      (m) => m.tournament_id === tournament.id && m.bracket_side === 'league'
    );
    const pendingRounds = leagueMatches
      .filter((m) => !m.is_bye && m.status === 'pending')
      .map((m) => m.round);
    if (pendingRounds.length > 0) {
      return `Fecha ${Math.min(...pendingRounds)}`;
    }
    if (leagueMatches.length > 0) return 'Por finalizar';
    return 'En curso';
  }

  if (tournament.mode === 'swiss') {
    if (tournament.current_stage === 'playoffs') return 'Playoffs';
    const swissRounds = matches
      .filter(
        (m) => m.tournament_id === tournament.id && m.bracket_side === 'swiss'
      )
      .map((m) => m.round);
    if (swissRounds.length > 0) {
      return `Ronda ${Math.max(...swissRounds)}`;
    }
    return 'En curso';
  }

  return 'En curso';
}

export function getTournamentMatchLabel(
  match: TournamentMatch,
  totalWinnersRounds: number,
  totalLosersRounds: number,
  isDoubleElimination: boolean,
  groupCount = 2
): string {
  if (match.bracket_side === 'group') {
    const gLabel = getGroupLabel(match.group_index ?? 0, groupCount);
    return groupCount <= 1
      ? `Fecha ${match.round}`
      : `${gLabel} · Fecha ${match.round}`;
  }
  if (match.bracket_side === 'league') return `Fecha ${match.round}`;
  if (match.bracket_side === 'swiss') return `Ronda ${match.round}`;
  if (match.bracket_side === 'third_place') return '3° puesto';
  if (match.bracket_side === 'grand_final') return 'Gran Final';
  if (match.bracket_side === 'grand_final_reset') return 'Gran Final (reset)';
  if (match.bracket_side === 'losers') {
    return getLosersRoundLabel(match.round, totalLosersRounds);
  }
  if (isDoubleElimination && match.round === totalWinnersRounds) {
    return 'Final Ganadores';
  }
  return getRoundLabel(match.round, totalWinnersRounds);
}

export function computeLeagueStandings(
  tournament: Tournament,
  matches: TournamentMatch[],
  memberById: Map<string, Member>,
  options?: {
    bracketSide?: 'league' | 'group';
    groupIndex?: number;
    entrantIds?: string[];
  }
): LeagueStandingsResult {
  const bracketSide = options?.bracketSide ?? 'league';
  const allowDraws = tournament.format_settings?.allow_draws ?? true;
  const leagueMatches = matches.filter(
    (m) =>
      m.tournament_id === tournament.id &&
      m.bracket_side === bracketSide &&
      (bracketSide !== 'group' ||
        options?.groupIndex === undefined ||
        (m.group_index ?? 0) === options.groupIndex)
  );

  const allowedEntrantSet = options?.entrantIds
    ? new Set(options.entrantIds)
    : null;

  type Acc = Omit<LeagueStandingRow, 'rank'>;
  const map = new Map<string, Acc>();

  for (const ent of tournament.entrants) {
    if (allowedEntrantSet && !allowedEntrantSet.has(ent.id)) continue;
    map.set(ent.id, {
      entrantId: ent.id,
      label: formatEntrantName(ent, memberById),
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      scoreFor: 0,
      scoreAgainst: 0,
      scoreDiff: 0,
    });
  }

  let hasNumericScores = false;
  let totalMatches = 0;
  let completedMatches = 0;

  for (const m of leagueMatches) {
    if (m.is_bye || m.status === 'bye') continue;
    totalMatches += 1;
    if (m.status !== 'completed') continue;
    completedMatches += 1;

    const a = m.entrant_a_id ? map.get(m.entrant_a_id) : undefined;
    const b = m.entrant_b_id ? map.get(m.entrant_b_id) : undefined;
    if (!a || !b) continue;

    a.played += 1;
    b.played += 1;

    if (m.is_draw) {
      a.draws += 1;
      b.draws += 1;
      a.points += 1;
      b.points += 1;
    } else if (m.winner_entrant_id === m.entrant_a_id) {
      a.wins += 1;
      a.points += 3;
      b.losses += 1;
    } else if (m.winner_entrant_id === m.entrant_b_id) {
      b.wins += 1;
      b.points += 3;
      a.losses += 1;
    }

    const numA = m.score_a ? parseStrictNumericScore(m.score_a) : null;
    const numB = m.score_b ? parseStrictNumericScore(m.score_b) : null;
    if (numA !== null && numB !== null) {
      hasNumericScores = true;
      a.scoreFor += numA;
      a.scoreAgainst += numB;
      a.scoreDiff = a.scoreFor - a.scoreAgainst;
      b.scoreFor += numB;
      b.scoreAgainst += numA;
      b.scoreDiff = b.scoreFor - b.scoreAgainst;
    }
  }

  const sorted = Array.from(map.values()).sort((x, y) => {
    if (y.points !== x.points) return y.points - x.points;
    if (y.scoreDiff !== x.scoreDiff) return y.scoreDiff - x.scoreDiff;
    if (y.scoreFor !== x.scoreFor) return y.scoreFor - x.scoreFor;
    if (y.wins !== x.wins) return y.wins - x.wins;
    return x.label.localeCompare(y.label);
  });

  const rows = assignCompetitionRanks(
    sorted,
    (prev, curr) =>
      prev.points === curr.points &&
      prev.scoreDiff === curr.scoreDiff &&
      prev.scoreFor === curr.scoreFor &&
      prev.wins === curr.wins
  );

  return {
    rows,
    hasNumericScores,
    allowDraws,
    completedMatches,
    totalMatches,
    allCompleted: totalMatches > 0 && completedMatches === totalMatches,
  };
}

export function computeSwissStandings(
  tournament: Tournament,
  matches: TournamentMatch[],
  memberById: Map<string, Member>
): SwissStandingsResult {
  const settings = tournament.format_settings ?? {};
  const swissMode = settings.swiss_mode === 'fixed' ? 'fixed' : 'worlds';
  const allowDraws =
    settings.allow_draws ?? (swissMode === 'fixed' ? true : false);
  const winsToAdvance =
    settings.wins_to_advance ?? (tournament.entrants.length >= 12 ? 3 : 2);
  const lossesToEliminate =
    settings.losses_to_eliminate ?? (tournament.entrants.length >= 12 ? 3 : 2);
  const totalConfiguredRounds =
    settings.total_rounds ??
    Math.max(2, Math.ceil(Math.log2(Math.max(4, tournament.entrants.length))));
  const playoffSize = (settings.playoff_size ?? 0) as 0 | 2 | 4 | 8;
  const hasThirdPlace = Boolean(settings.has_third_place) && playoffSize >= 4;

  const swissMatches = matches.filter(
    (m) => m.tournament_id === tournament.id && m.bracket_side === 'swiss'
  );

  type Acc = Omit<SwissStandingRow, 'rank'>;
  const map = new Map<string, Acc>();

  for (const ent of tournament.entrants) {
    map.set(ent.id, {
      entrantId: ent.id,
      label: formatEntrantName(ent, memberById),
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      byes: 0,
      buchholz: 0,
      opponents: [],
      swissStatus: 'active',
      scoreFor: 0,
      scoreAgainst: 0,
      scoreDiff: 0,
    });
  }

  let lastRound = 0;
  let hasNumericScores = false;

  for (const m of swissMatches) {
    if (m.round > lastRound) lastRound = m.round;

    if (m.is_bye || m.status === 'bye') {
      const winnerId = m.winner_entrant_id ?? m.entrant_a_id ?? m.entrant_b_id;
      const entry = winnerId ? map.get(winnerId) : undefined;
      if (entry) {
        entry.played += 1;
        entry.wins += 1;
        entry.byes += 1;
      }
      continue;
    }

    if (m.status !== 'completed') continue;

    const a = m.entrant_a_id ? map.get(m.entrant_a_id) : undefined;
    const b = m.entrant_b_id ? map.get(m.entrant_b_id) : undefined;
    if (!a || !b) continue;

    a.played += 1;
    b.played += 1;
    a.opponents.push(b.entrantId);
    b.opponents.push(a.entrantId);

    if (m.is_draw) {
      a.draws += 1;
      b.draws += 1;
    } else if (m.winner_entrant_id === m.entrant_a_id) {
      a.wins += 1;
      b.losses += 1;
    } else if (m.winner_entrant_id === m.entrant_b_id) {
      b.wins += 1;
      a.losses += 1;
    }

    const numA = m.score_a ? parseStrictNumericScore(m.score_a) : null;
    const numB = m.score_b ? parseStrictNumericScore(m.score_b) : null;
    if (numA !== null && numB !== null) {
      hasNumericScores = true;
      a.scoreFor += numA;
      a.scoreAgainst += numB;
      a.scoreDiff = a.scoreFor - a.scoreAgainst;
      b.scoreFor += numB;
      b.scoreAgainst += numA;
      b.scoreDiff = b.scoreFor - b.scoreAgainst;
    }
  }

  let activeCount = 0;
  let qualifiedCount = 0;

  for (const entry of map.values()) {
    entry.points = allowDraws ? entry.wins * 3 + entry.draws : entry.wins;
    entry.buchholz = entry.opponents.reduce(
      (sum, oppId) => sum + (map.get(oppId)?.wins ?? 0),
      0
    );

    if (swissMode === 'worlds') {
      if (entry.wins >= winsToAdvance) {
        entry.swissStatus = 'qualified';
        qualifiedCount += 1;
      } else if (entry.losses >= lossesToEliminate) {
        entry.swissStatus = 'eliminated';
      } else {
        entry.swissStatus = 'active';
        activeCount += 1;
      }
    } else {
      entry.swissStatus = 'active';
      activeCount += 1;
    }
  }

  const statusOrder: Record<SwissEntrantStatus, number> = {
    qualified: 0,
    active: 1,
    eliminated: 2,
  };

  const sorted = Array.from(map.values()).sort((x, y) => {
    const stDiff = statusOrder[x.swissStatus] - statusOrder[y.swissStatus];
    if (stDiff !== 0) return stDiff;
    const primaryX = allowDraws ? x.points : x.wins;
    const primaryY = allowDraws ? y.points : y.wins;
    if (primaryY !== primaryX) return primaryY - primaryX;
    if (x.losses !== y.losses) return x.losses - y.losses;
    if (y.buchholz !== x.buchholz) return y.buchholz - x.buchholz;
    if (y.scoreDiff !== x.scoreDiff) return y.scoreDiff - x.scoreDiff;
    if (y.scoreFor !== x.scoreFor) return y.scoreFor - x.scoreFor;
    return x.label.localeCompare(y.label);
  });

  const rows = assignCompetitionRanks(sorted, (prev, curr) => {
    const primaryPrev = allowDraws ? prev.points : prev.wins;
    const primaryCurr = allowDraws ? curr.points : curr.wins;
    return (
      prev.swissStatus === curr.swissStatus &&
      primaryPrev === primaryCurr &&
      prev.losses === curr.losses &&
      prev.buchholz === curr.buchholz &&
      prev.scoreDiff === curr.scoreDiff &&
      prev.scoreFor === curr.scoreFor
    );
  });

  const currentRoundComplete =
    lastRound > 0 &&
    !swissMatches.some((m) => m.round === lastRound && m.status === 'pending');

  return {
    rows,
    swissMode,
    allowDraws,
    winsToAdvance,
    lossesToEliminate,
    totalConfiguredRounds,
    playoffSize,
    hasThirdPlace,
    lastRound,
    currentRoundComplete,
    activeCount,
    qualifiedCount,
    hasNumericScores,
  };
}

/**
 * Propone los cruces de la siguiente ronda suiza agrupando por récord y evitando revanchas
 * mediante backtracking acotado (rápido para <= 16 participantes).
 */
export function proposeNextSwissRound(
  tournament: Tournament,
  matches: TournamentMatch[],
  memberById: Map<string, Member>
): ProposedSwissRound {
  const standings = computeSwissStandings(tournament, matches, memberById);
  const activeRows = standings.rows.filter((r) => r.swissStatus === 'active');

  if (activeRows.length < 2) {
    return { pairs: [], rematches: [] };
  }

  let byeEntrant: SwissStandingRow | null = null;
  let pool = [...activeRows];

  if (pool.length % 2 === 1) {
    // Elegir al de menor récord con menor cantidad de pases libres previos
    let bestIdx = pool.length - 1;
    let minByes = pool[bestIdx].byes;
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].byes < minByes) {
        minByes = pool[i].byes;
        bestIdx = i;
        if (minByes === 0) break;
      }
    }
    byeEntrant = pool[bestIdx];
    pool = pool.filter((_, idx) => idx !== bestIdx);
  }

  const oppSets = new Map<string, Set<string>>();
  for (const row of pool) {
    oppSets.set(row.entrantId, new Set(row.opponents));
  }

  // Asignar índice de grupo de récord (wins-losses) para priorizar emparejar mismo récord
  const recordKeys = Array.from(
    new Set(pool.map((r) => `${r.wins}-${r.losses}`))
  );
  const recordIdxMap = new Map<string, number>();
  recordKeys.forEach((k, idx) => recordIdxMap.set(k, idx));
  const poolRecIdx = pool.map(
    (r) => recordIdxMap.get(`${r.wins}-${r.losses}`) ?? 0
  );

  let bestPairs: [number, number][] | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  let steps = 0;
  const MAX_STEPS = 4000;

  const used = new Array<boolean>(pool.length).fill(false);
  const current: [number, number][] = [];

  function search(costSoFar: number) {
    if (steps >= MAX_STEPS || costSoFar >= bestCost) return;
    steps += 1;

    let first = -1;
    for (let i = 0; i < pool.length; i++) {
      if (!used[i]) {
        first = i;
        break;
      }
    }

    if (first === -1) {
      bestCost = costSoFar;
      bestPairs = [...current];
      return;
    }

    used[first] = true;
    const firstId = pool[first].entrantId;
    const firstOpps = oppSets.get(firstId);

    // Ordenar candidatos por menor penalización (sin revancha primero, mismo récord primero)
    const candidates: { idx: number; edgeCost: number }[] = [];
    for (let j = first + 1; j < pool.length; j++) {
      if (used[j]) continue;
      const isRematch = firstOpps?.has(pool[j].entrantId) ?? false;
      const recDist = Math.abs(poolRecIdx[first] - poolRecIdx[j]);
      const edgeCost = (isRematch ? 1000 : 0) + recDist * 10 + (j - first - 1);
      candidates.push({ idx: j, edgeCost });
    }
    candidates.sort((a, b) => a.edgeCost - b.edgeCost);

    for (const cand of candidates) {
      if (costSoFar + cand.edgeCost >= bestCost) break;
      used[cand.idx] = true;
      current.push([first, cand.idx]);
      search(costSoFar + cand.edgeCost);
      current.pop();
      used[cand.idx] = false;
      if (bestCost === 0) break;
    }

    used[first] = false;
  }

  search(0);

  const chosen: [number, number][] =
    bestPairs ??
    Array.from({ length: pool.length / 2 }, (_, i) => [i * 2, i * 2 + 1]);

  const pairs: { a: string; b: string | null }[] = chosen.map(([i, j]) => ({
    a: pool[i].entrantId,
    b: pool[j].entrantId,
  }));

  const rematches: { pairIndex: number }[] = [];
  pairs.forEach((p, idx) => {
    if (p.b && oppSets.get(p.a)?.has(p.b)) {
      rematches.push({ pairIndex: idx });
    }
  });

  if (byeEntrant) {
    pairs.push({ a: byeEntrant.entrantId, b: null });
  }

  return { pairs, rematches };
}

export function proposeSwissPlayoffPairs(
  standings: SwissStandingRow[],
  playoffSize: 2 | 4 | 8
): { a: string; b: string }[] {
  const top = standings.slice(0, playoffSize);
  if (top.length < playoffSize) return [];

  const order: [number, number][] =
    playoffSize === 2
      ? [[0, 1]]
      : playoffSize === 4
        ? [
            [0, 3],
            [1, 2],
          ]
        : [
            [0, 7],
            [3, 4],
            [1, 6],
            [2, 5],
          ];

  return order.map(([i, j]) => ({
    a: top[i].entrantId,
    b: top[j].entrantId,
  }));
}

export function computeGroupStandings(
  tournament: Tournament,
  matches: TournamentMatch[],
  groupIndex: number,
  memberById: Map<string, Member> = new Map()
): LeagueStandingsResult {
  const configured = tournament.format_settings?.groups?.[groupIndex];
  let entrantIds: string[];
  if (Array.isArray(configured) && configured.length > 0) {
    entrantIds = configured;
  } else {
    const idSet = new Set<string>();
    for (const m of matches) {
      if (
        m.tournament_id === tournament.id &&
        m.bracket_side === 'group' &&
        (m.group_index ?? 0) === groupIndex
      ) {
        if (m.entrant_a_id) idSet.add(m.entrant_a_id);
        if (m.entrant_b_id) idSet.add(m.entrant_b_id);
      }
    }
    entrantIds = Array.from(idSet);
  }

  return computeLeagueStandings(tournament, matches, memberById, {
    bracketSide: 'group',
    groupIndex,
    entrantIds,
  });
}

export function proposeGroupPlayoffPairs(
  tournament: Tournament,
  matches: TournamentMatch[],
  memberById: Map<string, Member> = new Map()
): { a: string | null; b: string | null }[] {
  const groupCount = tournament.format_settings?.group_count ?? 2;
  const q = tournament.format_settings?.qualifiers_per_group ?? 2;
  const playoffSize = Math.max(
    2,
    Math.min(16, tournament.format_settings?.playoff_size ?? groupCount * q)
  );
  const bracketSize = calculateBracketSize(playoffSize);

  const byGroup: string[][] = [];
  for (let g = 0; g < groupCount; g++) {
    const table = computeGroupStandings(tournament, matches, g, memberById);
    byGroup.push(table.rows.slice(0, q).map((r) => r.entrantId));
  }

  const pick = (g: number, seed: number): string | undefined =>
    byGroup[g]?.[seed];

  const buildFromCoords = (
    coords: [[number, number], [number, number]][]
  ): { a: string | null; b: string | null }[] | null => {
    const result: { a: string | null; b: string | null }[] = [];
    for (const [[g1, s1], [g2, s2]] of coords) {
      const a = pick(g1, s1);
      const b = pick(g2, s2);
      if (!a || !b) return null;
      result.push({ a, b });
    }
    return result;
  };

  // Cruces clásicos cruzados A↔B / C↔D / Mundial cuando encajan en potencia de 2
  if (groupCount > 1 && playoffSize === bracketSize) {
    if (groupCount === 2) {
      if (q === 1) {
        const res = buildFromCoords([[[0, 0], [1, 0]]]);
        if (res) return res;
      } else if (q === 2) {
        const res = buildFromCoords([
          [[0, 0], [1, 1]],
          [[1, 0], [0, 1]],
        ]);
        if (res) return res;
      } else if (q === 4) {
        const res = buildFromCoords([
          [[0, 0], [1, 3]],
          [[1, 1], [0, 2]],
          [[1, 0], [0, 3]],
          [[0, 1], [1, 2]],
        ]);
        if (res) return res;
      } else if (q === 8) {
        const res = buildFromCoords([
          [[0, 0], [1, 7]],
          [[1, 3], [0, 4]],
          [[1, 1], [0, 6]],
          [[0, 2], [1, 5]],
          [[1, 0], [0, 7]],
          [[0, 3], [1, 4]],
          [[0, 1], [1, 6]],
          [[1, 2], [0, 5]],
        ]);
        if (res) return res;
      }
    } else if (groupCount === 4) {
      if (q === 1) {
        const res = buildFromCoords([
          [[0, 0], [1, 0]],
          [[2, 0], [3, 0]],
        ]);
        if (res) return res;
      } else if (q === 2) {
        const res = buildFromCoords([
          [[0, 0], [1, 1]],
          [[2, 0], [3, 1]],
          [[1, 0], [0, 1]],
          [[3, 0], [2, 1]],
        ]);
        if (res) return res;
      } else if (q === 4) {
        const res = buildFromCoords([
          [[0, 0], [1, 3]],
          [[2, 1], [3, 2]],
          [[1, 1], [0, 2]],
          [[3, 0], [2, 3]],
          [[1, 0], [0, 3]],
          [[3, 1], [2, 2]],
          [[0, 1], [1, 2]],
          [[2, 0], [3, 3]],
        ]);
        if (res) return res;
      }
    } else if (groupCount === 8) {
      if (q === 1) {
        const res = buildFromCoords([
          [[0, 0], [1, 0]],
          [[2, 0], [3, 0]],
          [[4, 0], [5, 0]],
          [[6, 0], [7, 0]],
        ]);
        if (res) return res;
      } else if (q === 2) {
        const res = buildFromCoords([
          [[0, 0], [1, 1]],
          [[2, 0], [3, 1]],
          [[4, 0], [5, 1]],
          [[6, 0], [7, 1]],
          [[1, 0], [0, 1]],
          [[3, 0], [2, 1]],
          [[5, 0], [4, 1]],
          [[7, 0], [6, 1]],
        ]);
        if (res) return res;
      }
    }
  }

  // Lista ordenada de clasificados (1 zona directo 1..q; varias zonas intercalado por puesto)
  const orderedIds: string[] = [];
  if (groupCount <= 1) {
    orderedIds.push(...(byGroup[0] ?? []).slice(0, playoffSize));
  } else {
    for (let s = 0; s < q; s++) {
      const reverseOrder = s === q - 1 && q >= 3;
      for (let i = 0; i < groupCount; i++) {
        const g = reverseOrder ? groupCount - 1 - i : i;
        const id = byGroup[g]?.[s];
        if (id && orderedIds.length < playoffSize) {
          orderedIds.push(id);
        }
      }
    }
  }

  const seedOrder = buildSeedOrder(bracketSize);
  const pairs: { a: string | null; b: string | null }[] = [];
  for (let i = 0; i < seedOrder.length; i += 2) {
    const sA = seedOrder[i];
    const sB = seedOrder[i + 1];
    pairs.push({
      a: sA <= orderedIds.length ? (orderedIds[sA - 1] ?? null) : null,
      b: sB <= orderedIds.length ? (orderedIds[sB - 1] ?? null) : null,
    });
  }
  return pairs;
}

export function getTournamentPodium(
  tournament: Tournament,
  matches: TournamentMatch[],
  memberById?: Map<string, Member>
): TournamentPodium {
  const champIds = getTournamentChampionIds(tournament);
  const firstId = champIds[0] ?? null;

  if (tournament.mode === 'quick') {
    return { firstId, secondId: null, thirdId: null };
  }

  if (tournament.mode === 'ranking') {
    if (tournament.status !== 'completed' || !tournament.standings) {
      return { firstId, secondId: null, thirdId: null };
    }
    const champSet = new Set(champIds);
    const ordered = [...tournament.standings].sort((a, b) => a.rank - b.rank);
    const rest = ordered.filter((r) => !champSet.has(r.entrant_id));
    return {
      firstId,
      secondId: rest[0]?.entrant_id ?? null,
      thirdId: rest[1]?.entrant_id ?? null,
    };
  }

  if (tournament.mode === 'league') {
    if (tournament.status !== 'completed') {
      return { firstId, secondId: null, thirdId: null };
    }
    const standings = computeLeagueStandings(
      tournament,
      matches,
      memberById ?? new Map()
    );
    const rest = standings.rows.filter((r) => r.entrantId !== firstId);
    return {
      firstId,
      secondId: rest[0]?.entrantId ?? null,
      thirdId: rest[1]?.entrantId ?? null,
    };
  }

  if (tournament.mode === 'swiss' && tournament.current_stage !== 'playoffs') {
    if (tournament.status !== 'completed') {
      return { firstId, secondId: null, thirdId: null };
    }
    const standings = computeSwissStandings(
      tournament,
      matches,
      memberById ?? new Map()
    );
    const rest = standings.rows.filter((r) => r.entrantId !== firstId);
    return {
      firstId,
      secondId: rest[0]?.entrantId ?? null,
      thirdId: rest[1]?.entrantId ?? null,
    };
  }

  if (
    tournament.mode === 'groups_knockout' &&
    tournament.current_stage !== 'playoffs'
  ) {
    return { firstId, secondId: null, thirdId: null };
  }

  const totalWinnersRounds = tournament.total_rounds ?? 1;

  if (
    (tournament.mode === 'bracket' || tournament.mode === 'groups_knockout') &&
    tournament.bracket_style === 'double'
  ) {
    const resetMatch = matches.find(
      (m) => m.bracket_side === 'grand_final_reset' && m.status === 'completed'
    );
    const grandFinal = matches.find(
      (m) => m.bracket_side === 'grand_final' && m.status === 'completed'
    );
    const decidingFinal = resetMatch ?? (firstId ? grandFinal : undefined);
    let secondId: string | null = null;
    if (decidingFinal && decidingFinal.winner_entrant_id) {
      secondId =
        decidingFinal.winner_entrant_id === decidingFinal.entrant_a_id
          ? decidingFinal.entrant_b_id
          : decidingFinal.entrant_a_id;
    }

    const totalLosersRounds = Math.max(0, 2 * (totalWinnersRounds - 1));
    const losersFinal = matches.find(
      (m) =>
        m.bracket_side === 'losers' &&
        m.round === totalLosersRounds &&
        m.status === 'completed'
    );
    let thirdId: string | null = null;
    if (losersFinal && losersFinal.winner_entrant_id) {
      thirdId =
        losersFinal.winner_entrant_id === losersFinal.entrant_a_id
          ? losersFinal.entrant_b_id
          : losersFinal.entrant_a_id;
    }

    return { firstId, secondId, thirdId };
  }

  // Eliminación simple (o playoffs nacidos desde Suizo)
  const finalMatch = matches.find(
    (m) =>
      m.bracket_side === 'winners' &&
      m.round === totalWinnersRounds &&
      m.status === 'completed'
  );
  let secondId: string | null = null;
  if (finalMatch && finalMatch.winner_entrant_id) {
    secondId =
      finalMatch.winner_entrant_id === finalMatch.entrant_a_id
        ? finalMatch.entrant_b_id
        : finalMatch.entrant_a_id;
  }

  const thirdPlaceMatch = tournament.has_third_place
    ? matches.find(
        (m) => m.bracket_side === 'third_place' && m.status === 'completed'
      )
    : undefined;
  const thirdId = thirdPlaceMatch?.winner_entrant_id ?? null;

  return { firstId, secondId, thirdId };
}

export function formatEntrantName(
  entrant: TournamentEntrant | null | undefined,
  memberById: Map<string, Member>
): string {
  if (!entrant) return 'Por definir';
  const label = entrant.label?.trim();
  if (label) return label;
  return entrant.players
    .map((p) => resolvePlayerDisplayName(p, memberById))
    .join(' y ');
}

export function getTournamentChampionEntrants(
  tournament: Tournament
): TournamentEntrant[] {
  const ids = getTournamentChampionIds(tournament);
  if (ids.length === 0) return [];
  return ids
    .map((id) => tournament.entrants.find((e) => e.id === id))
    .filter((e): e is TournamentEntrant => Boolean(e));
}

export function getTournamentChampionName(
  tournament: Tournament,
  memberById: Map<string, Member>
): string | null {
  const champs = getTournamentChampionEntrants(tournament);
  if (champs.length === 0) return null;
  return formatNamesList(champs.map((e) => formatEntrantName(e, memberById)));
}

export function getTournamentChampionSummary(
  tournament: Tournament,
  memberById: Map<string, Member>
): { label: string; names: string; isCoChampion: boolean } | null {
  const champs = getTournamentChampionEntrants(tournament);
  if (champs.length === 0) return null;
  const names = formatNamesList(
    champs.map((e) => formatEntrantName(e, memberById))
  );
  return {
    label: champs.length > 1 ? 'Campeones' : 'Campeón',
    names,
    isCoChampion: champs.length > 1,
  };
}

export function sortTournaments(tournaments: Tournament[]): Tournament[] {
  return [...tournaments].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'active' ? -1 : 1;
    }
    const dateDiff = b.played_at.localeCompare(a.played_at);
    if (dateDiff !== 0) return dateDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}

export function getTournamentGameCatalog(
  tournaments: Tournament[],
  matches: GameMatch[] = []
): GameCatalogEntry[] {
  const byKey = new Map<string, GameCatalogEntry>();

  for (const t of sortTournaments(tournaments)) {
    const key = t.game_key || normalizeGameKey(t.game_name);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      byKey.set(key, { key, name: t.game_name, count: 1 });
    }
  }

  for (const m of sortGameMatches(matches)) {
    const key = m.game_key || normalizeGameKey(m.game_name);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      byKey.set(key, { key, name: m.game_name, count: 1 });
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );
}

/**
 * Calcula ranking objetivo basado únicamente en Títulos (torneos completados ganados).
 * Cada jugador dentro del entrant campeón suma +1 título (tanto bracket como quick).
 * Sin puntos ficticios.
 */
export function calculateTitleRanking(
  tournaments: Tournament[],
  members: Member[],
  filterGameKey: string | 'all' = 'all'
): TitleRankingRow[] {
  const memberById = new Map<string, Member>();
  for (const m of members) {
    memberById.set(m.id, m);
  }

  const completed = tournaments.filter((t) => {
    if (t.status !== 'completed') return false;
    if (getTournamentChampionIds(t).length === 0) return false;
    if (filterGameKey === 'all') return true;
    return (t.game_key || normalizeGameKey(t.game_name)) === filterGameKey;
  });

  const map = new Map<string, Omit<TitleRankingRow, 'rank'>>();

  for (const t of completed) {
    const champs = getTournamentChampionEntrants(t);
    if (champs.length === 0) continue;

    const countedInTournament = new Set<string>();
    for (const champ of champs) {
      for (const player of champ.players) {
        const identityKey = getPlayerIdentityKey(player);
        if (countedInTournament.has(identityKey)) continue;
        countedInTournament.add(identityKey);

        const existing = map.get(identityKey);
        if (existing) {
          existing.titles += 1;
        } else {
          const isGuest = player.member_id === null;
          const member =
            player.member_id !== null
              ? memberById.get(player.member_id)
              : undefined;

          map.set(identityKey, {
            identityKey,
            memberId: player.member_id,
            displayName: member ? member.display_name : player.display_name,
            isGuest,
            claimed: isGuest ? false : member ? member.user_id !== null : true,
            titles: 1,
          });
        }
      }
    }
  }

  const sorted = Array.from(map.values()).sort(
    (a, b) => b.titles - a.titles || a.displayName.localeCompare(b.displayName)
  );

  return assignCompetitionRanks(sorted, (prev, curr) => prev.titles === curr.titles);
}
