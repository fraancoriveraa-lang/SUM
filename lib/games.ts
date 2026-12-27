import type {
  GameFormat,
  GameMatch,
  GameMatchPlayer,
  GameMatchSide,
  Member,
  Tournament,
  TournamentEntrant,
  TournamentMatch,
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

export function getTournamentMatchLabel(
  match: TournamentMatch,
  totalWinnersRounds: number,
  totalLosersRounds: number,
  isDoubleElimination: boolean
): string {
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

export function getTournamentPodium(
  tournament: Tournament,
  matches: TournamentMatch[]
): TournamentPodium {
  const firstId =
    tournament.status === 'completed' ? tournament.champion_entrant_id : null;

  if (tournament.mode === 'quick') {
    return { firstId, secondId: null, thirdId: null };
  }

  const totalWinnersRounds = tournament.total_rounds ?? 1;

  if (tournament.bracket_style === 'double') {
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

  // Eliminación simple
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

export function getTournamentChampionName(
  tournament: Tournament,
  memberById: Map<string, Member>
): string | null {
  if (tournament.status !== 'completed' || !tournament.champion_entrant_id) {
    return null;
  }
  const found = tournament.entrants.find(
    (e) => e.id === tournament.champion_entrant_id
  );
  if (!found) return null;
  return formatEntrantName(found, memberById);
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
    if (t.status !== 'completed' || !t.champion_entrant_id) return false;
    if (filterGameKey === 'all') return true;
    return (t.game_key || normalizeGameKey(t.game_name)) === filterGameKey;
  });

  const map = new Map<string, Omit<TitleRankingRow, 'rank'>>();

  for (const t of completed) {
    const champ = t.entrants.find((e) => e.id === t.champion_entrant_id);
    if (!champ) continue;

    for (const player of champ.players) {
      const identityKey = getPlayerIdentityKey(player);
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

  const sorted = Array.from(map.values()).sort(
    (a, b) => b.titles - a.titles || a.displayName.localeCompare(b.displayName)
  );

  return assignCompetitionRanks(sorted, (prev, curr) => prev.titles === curr.titles);
}
