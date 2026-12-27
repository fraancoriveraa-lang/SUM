import type {
  Draw,
  GameMatch,
  LinkGuestResult,
  Tournament,
  UnlinkedGuestGroup,
} from './types';

const VOWEL_ACCENT_MAP: Record<string, string> = {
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
 * Misma normalización que public.normalize_person_key en Postgres:
 * trim, colapsa espacios múltiples, minúsculas y quita tildes en vocales (ñ queda ñ).
 */
export function normalizePersonKey(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/[áàäâéèëêíìïîóòöôúùüû]/g, (ch) => VOWEL_ACCENT_MAP[ch] ?? ch);
}

/**
 * Detecta y agrupa invitados sueltos (member_id === null) en torneos, partidas y sorteos de integrantes.
 * Para cada invitado normalizado elige la escritura más frecuente (desempatando por la más reciente).
 */
export function detectUnlinkedGuests(
  tournaments: Tournament[],
  gameMatches: GameMatch[],
  draws: Draw[]
): UnlinkedGuestGroup[] {
  type NameStat = {
    count: number;
    latestAt: string;
  };
  type Acc = {
    key: string;
    names: Map<string, NameStat>;
    tournamentIds: Set<string>;
    matchIds: Set<string>;
    drawIds: Set<string>;
  };

  const map = new Map<string, Acc>();

  function record(
    rawName: string,
    source: 'tournament' | 'match' | 'draw',
    recordId: string,
    sortAt: string
  ) {
    const trimmed = rawName.trim();
    const key = normalizePersonKey(trimmed);
    if (!key) return;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        names: new Map(),
        tournamentIds: new Set(),
        matchIds: new Set(),
        drawIds: new Set(),
      };
      map.set(key, entry);
    }

    const nameStat = entry.names.get(trimmed);
    if (nameStat) {
      nameStat.count += 1;
      if (sortAt > nameStat.latestAt) {
        nameStat.latestAt = sortAt;
      }
    } else {
      entry.names.set(trimmed, { count: 1, latestAt: sortAt });
    }

    if (source === 'tournament') entry.tournamentIds.add(recordId);
    else if (source === 'match') entry.matchIds.add(recordId);
    else entry.drawIds.add(recordId);
  }

  for (const t of tournaments) {
    const sortAt = `${t.played_at}T${t.created_at}`;
    for (const entrant of t.entrants) {
      for (const p of entrant.players) {
        if (p.member_id === null) {
          record(p.display_name, 'tournament', t.id, sortAt);
        }
      }
    }
  }

  for (const m of gameMatches) {
    const sortAt = `${m.played_at}T${m.created_at}`;
    for (const side of m.sides) {
      for (const p of side.players) {
        if (p.member_id === null) {
          record(p.display_name, 'match', m.id, sortAt);
        }
      }
    }
  }

  for (const d of draws) {
    if (d.draw_type !== 'members') continue;
    for (const p of d.participants) {
      if (p.member_id === null) {
        record(p.display_name, 'draw', d.id, d.created_at);
      }
    }
    for (const w of d.winners) {
      if (w.member_id === null) {
        record(w.display_name, 'draw', d.id, d.created_at);
      }
    }
  }

  const results: UnlinkedGuestGroup[] = [];

  for (const acc of map.values()) {
    let bestName = '';
    let bestCount = -1;
    let bestLatest = '';

    for (const [label, stat] of acc.names.entries()) {
      if (
        stat.count > bestCount ||
        (stat.count === bestCount && stat.latestAt > bestLatest)
      ) {
        bestName = label;
        bestCount = stat.count;
        bestLatest = stat.latestAt;
      }
    }

    const tCount = acc.tournamentIds.size;
    const mCount = acc.matchIds.size;
    const dCount = acc.drawIds.size;

    results.push({
      key: acc.key,
      displayName: bestName || acc.key,
      tournaments: tCount,
      matches: mCount,
      draws: dCount,
      total: tCount + mCount + dCount,
    });
  }

  return results.sort(
    (a, b) =>
      b.total - a.total ||
      a.displayName
        .toLowerCase()
        .localeCompare(b.displayName.toLowerCase()) ||
      a.displayName.localeCompare(b.displayName)
  );
}

export function formatGuestAppearanceCounts(counts: {
  tournaments: number;
  matches: number;
  draws: number;
}): string {
  const parts: string[] = [];
  if (counts.tournaments > 0) {
    parts.push(
      `${counts.tournaments} ${counts.tournaments === 1 ? 'torneo' : 'torneos'}`
    );
  }
  if (counts.matches > 0) {
    parts.push(
      `${counts.matches} ${counts.matches === 1 ? 'partida' : 'partidas'}`
    );
  }
  if (counts.draws > 0) {
    parts.push(
      `${counts.draws} ${counts.draws === 1 ? 'sorteo' : 'sorteos'}`
    );
  }
  return parts.join(' · ');
}

export function formatLinkGuestResultMessage(result: LinkGuestResult): string {
  const parts: string[] = [];
  if (result.tournaments_update > 0) {
    parts.push(
      `${result.tournaments_update} ${
        result.tournaments_update === 1 ? 'torneo' : 'torneos'
      }`
    );
  }
  if (result.matches_update > 0) {
    parts.push(
      `${result.matches_update} ${
        result.matches_update === 1 ? 'partida' : 'partidas'
      }`
    );
  }
  if (result.draws_update > 0) {
    parts.push(
      `${result.draws_update} ${
        result.draws_update === 1 ? 'sorteo' : 'sorteos'
      }`
    );
  }

  let body = '';
  if (parts.length === 0) {
    body = 'Sin cambios';
  } else if (parts.length === 1) {
    body = `Vinculados: ${parts[0]}`;
  } else if (parts.length === 2) {
    body = `Vinculados: ${parts[0]} y ${parts[1]}`;
  } else {
    body = `Vinculados: ${parts[0]}, ${parts[1]} y ${parts[2]}`;
  }

  if (result.skipped_total > 0) {
    body += ` · ${result.skipped_total} ${
      result.skipped_total === 1 ? 'omitido' : 'omitidos'
    }`;
  }

  return body;
}
