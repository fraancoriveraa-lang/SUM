'use client';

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
  calculateBracketSize,
  formatEntrantName,
  getLosersRoundLabel,
  getRoundLabel,
  getTournamentDefaultBestOf,
  normalizeGameKey,
} from '../../lib/games';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GameMatchPlayer,
  Member,
  Tournament,
  TournamentBracketStyle,
  TournamentEntrant,
  TournamentMatch,
  TournamentSeriesBestOf,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type EditTournamentBracketModalProps = {
  open: boolean;
  tournament: Tournament;
  matches: TournamentMatch[];
  members: Member[];
  onSaved: () => Promise<void>;
  onClose: () => void;
};

type EditTab = 'pairs' | 'entrants';

type ManualPair = {
  a: string;
  b: string;
};

type SoloEntrantDraft = {
  id: string;
  kind: 'member' | 'guest';
  memberId: string;
  guestName: string;
};

type TeamEntrantDraft = {
  id: string;
  label: string;
  players: GameMatchPlayer[];
  guestInput: string;
};

type SelectedPendingSlot = {
  matchId: string;
  slot: 'a' | 'b';
  entrantId: string;
};

type EditableSwapRound = {
  key: string;
  side: TournamentMatch['bracket_side'];
  round: number;
  label: string;
  matches: TournamentMatch[];
  swappableSlotsCount: number;
};

type RoundShuffleDraft = {
  roundKey: string;
  pairs: { matchId: string; a: string; b: string }[];
};

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildBalancedBracketPairs(
  entrantIds: string[],
  bracketSize: 2 | 4 | 8 | 16
): ManualPair[] {
  const r1Count = bracketSize / 2;
  const byeCount = Math.max(0, bracketSize - entrantIds.length);
  const byeOrder =
    r1Count === 1
      ? [0]
      : r1Count === 2
        ? [0, 1]
        : r1Count === 4
          ? [0, 3, 2, 1]
          : [0, 7, 4, 3, 2, 5, 6, 1];
  const byeSet = new Set(byeOrder.slice(0, byeCount));

  const next: ManualPair[] = [];
  let cursor = 0;
  for (let i = 0; i < r1Count; i++) {
    if (byeSet.has(i)) {
      next.push({ a: entrantIds[cursor++] ?? '', b: '' });
    } else {
      next.push({
        a: entrantIds[cursor++] ?? '',
        b: entrantIds[cursor++] ?? '',
      });
    }
  }
  return next;
}

function buildSwissPairs(entrantIds: string[]): ManualPair[] {
  const next: ManualPair[] = [];
  for (let i = 0; i < entrantIds.length; i += 2) {
    next.push({
      a: entrantIds[i] ?? '',
      b: entrantIds[i + 1] ?? '',
    });
  }
  return next;
}

function buildEntrantsFromDraft(
  entryType: Tournament['entry_type'],
  soloEntrants: SoloEntrantDraft[],
  teamEntrants: TeamEntrantDraft[],
  memberById: Map<string, Member>
): TournamentEntrant[] {
  if (entryType === 'solo') {
    return soloEntrants.map((item) => {
      if (item.kind === 'member' && item.memberId) {
        const m = memberById.get(item.memberId);
        return {
          id: item.id,
          label: null,
          players: [
            {
              member_id: item.memberId,
              display_name: m?.display_name ?? 'Integrante',
            },
          ],
        };
      }
      return {
        id: item.id,
        label: null,
        players: [
          {
            member_id: null,
            display_name: item.guestName.trim(),
          },
        ],
      };
    });
  }

  return teamEntrants.map((team) => ({
    id: team.id,
    label: team.label.trim() || null,
    players: team.players.map((p) =>
      p.member_id !== null
        ? {
            member_id: p.member_id,
            display_name:
              memberById.get(p.member_id)?.display_name ?? p.display_name,
          }
        : {
            member_id: null,
            display_name: p.display_name.trim(),
          }
    ),
  }));
}

function getNextEntrantId(existingIds: string[]): string {
  let maxNum = 0;
  for (const id of existingIds) {
    const match = /^e(\d+)$/.exec(id);
    if (match) {
      maxNum = Math.max(maxNum, Number(match[1]));
    }
  }
  let candidate = `e${maxNum + 1}`;
  while (existingIds.includes(candidate)) {
    maxNum += 1;
    candidate = `e${maxNum + 1}`;
  }
  return candidate;
}

export function EditTournamentBracketModal({
  open,
  tournament,
  matches,
  members,
  onSaved,
  onClose,
}: EditTournamentBracketModalProps) {
  const [mounted, setMounted] = useState(false);
  const scrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const sortedMembers = useMemo(() => {
    return [...members].sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      return (
        a.display_name
          .toLowerCase()
          .localeCompare(b.display_name.toLowerCase()) ||
        a.display_name.localeCompare(b.display_name)
      );
    });
  }, [members]);

  const swissMaxRound = useMemo(
    () =>
      matches
        .filter((m) => m.bracket_side === 'swiss')
        .reduce((max, m) => Math.max(max, m.round), 0),
    [matches]
  );

  const isBracketMode = tournament.mode === 'bracket';
  const isSwissPlayoffs =
    tournament.mode === 'swiss' && tournament.current_stage === 'playoffs';
  const isGroupPlayoffs =
    tournament.mode === 'groups_knockout' &&
    tournament.current_stage === 'playoffs';
  const isAnyPlayoffs = isSwissPlayoffs || isGroupPlayoffs;
  const isSwissR1 =
    tournament.mode === 'swiss' &&
    tournament.current_stage === 'swiss' &&
    swissMaxRound <= 1;

  const canEditRound1 = isBracketMode || isAnyPlayoffs || isSwissR1;

  const completedInScopeCount = useMemo(() => {
    if (isBracketMode) {
      return matches.filter((m) => m.status === 'completed').length;
    }
    if (isAnyPlayoffs) {
      return matches.filter(
        (m) =>
          (m.bracket_side === 'winners' ||
            m.bracket_side === 'losers' ||
            m.bracket_side === 'grand_final' ||
            m.bracket_side === 'grand_final_reset' ||
            m.bracket_side === 'third_place') &&
          m.status === 'completed'
      ).length;
    }
    if (isSwissR1) {
      return matches.filter(
        (m) =>
          m.bracket_side === 'swiss' &&
          m.round === 1 &&
          m.status === 'completed'
      ).length;
    }
    return matches.filter((m) => m.status === 'completed').length;
  }, [isBracketMode, isAnyPlayoffs, isSwissR1, matches]);

  const canRebuildFull = canEditRound1 && completedInScopeCount === 0;
  const canAddRemoveEntrants = isBracketMode && completedInScopeCount === 0;

  const liveRound1Matches = useMemo(() => {
    const expectedSide = isSwissR1 ? 'swiss' : 'winners';
    return matches
      .filter((m) => m.bracket_side === expectedSide && m.round === 1)
      .sort((a, b) => a.match_index - b.match_index);
  }, [matches, isSwissR1]);

  // Rondas con cruces pendientes no-bye para intercambio en Caso B (cualquier ronda estilo Champions)
  const editableSwapRounds = useMemo<EditableSwapRound[]>(() => {
    if (isSwissR1) {
      const swappableSlotsCount = liveRound1Matches.reduce((acc, m) => {
        if (m.status !== 'pending' || m.is_bye || m.games.length > 0) {
          return acc;
        }
        return (
          acc + (m.entrant_a_id ? 1 : 0) + (m.entrant_b_id ? 1 : 0)
        );
      }, 0);
      return liveRound1Matches.length > 0
        ? [
            {
              key: 'swiss:1',
              side: 'swiss',
              round: 1,
              label: 'Ronda 1',
              matches: liveRound1Matches,
              swappableSlotsCount,
            },
          ]
        : [];
    }

    if (!isBracketMode && !isAnyPlayoffs) return [];

    const totalWinnersRounds = tournament.total_rounds ?? 1;
    const isDouble = tournament.bracket_style === 'double';
    const totalLosersRounds = isDouble
      ? Math.max(0, 2 * (totalWinnersRounds - 1))
      : 0;
    const list: EditableSwapRound[] = [];

    for (let r = 1; r <= totalWinnersRounds; r++) {
      const rMatches = matches
        .filter((m) => m.bracket_side === 'winners' && m.round === r)
        .sort((a, b) => a.match_index - b.match_index);
      const hasPending = rMatches.some(
        (m) =>
          m.status === 'pending' &&
          !m.is_bye &&
          (Boolean(m.entrant_a_id) || Boolean(m.entrant_b_id))
      );
      if (!hasPending) continue;

      const swappableSlotsCount = rMatches.reduce((acc, m) => {
        if (m.status !== 'pending' || m.is_bye || m.games.length > 0) {
          return acc;
        }
        return acc + (m.entrant_a_id ? 1 : 0) + (m.entrant_b_id ? 1 : 0);
      }, 0);

      const label =
        isDouble && r === totalWinnersRounds
          ? 'Final Ganadores'
          : getRoundLabel(r, totalWinnersRounds);

      list.push({
        key: `winners:${r}`,
        side: 'winners',
        round: r,
        label,
        matches: rMatches,
        swappableSlotsCount,
      });
    }

    for (let r = 1; r <= totalLosersRounds; r++) {
      const rMatches = matches
        .filter((m) => m.bracket_side === 'losers' && m.round === r)
        .sort((a, b) => a.match_index - b.match_index);
      const hasPending = rMatches.some(
        (m) =>
          m.status === 'pending' &&
          !m.is_bye &&
          (Boolean(m.entrant_a_id) || Boolean(m.entrant_b_id))
      );
      if (!hasPending) continue;

      const swappableSlotsCount = rMatches.reduce((acc, m) => {
        if (m.status !== 'pending' || m.is_bye || m.games.length > 0) {
          return acc;
        }
        return acc + (m.entrant_a_id ? 1 : 0) + (m.entrant_b_id ? 1 : 0);
      }, 0);

      list.push({
        key: `losers:${r}`,
        side: 'losers',
        round: r,
        label: `Perdedores · ${getLosersRoundLabel(r, totalLosersRounds)}`,
        matches: rMatches,
        swappableSlotsCount,
      });
    }

    return list;
  }, [
    isSwissR1,
    liveRound1Matches,
    isBracketMode,
    isAnyPlayoffs,
    tournament.total_rounds,
    tournament.bracket_style,
    matches,
  ]);

  const [activeTab, setActiveTab] = useState<EditTab>('pairs');
  const [showArchived, setShowArchived] = useState(false);

  // Draft de participantes
  const [soloEntrants, setSoloEntrants] = useState<SoloEntrantDraft[]>([]);
  const [newSoloMemberId, setNewSoloMemberId] = useState('');
  const [newSoloGuest, setNewSoloGuest] = useState('');
  const [teamEntrants, setTeamEntrants] = useState<TeamEntrantDraft[]>([]);

  // Draft de cruces y opciones (Caso A)
  const [pairs, setPairs] = useState<ManualPair[]>([]);
  const [bracketStyle, setBracketStyle] = useState<TournamentBracketStyle>(
    tournament.bracket_style
  );
  const [hasThirdPlace, setHasThirdPlace] = useState(
    tournament.has_third_place
  );
  const [grandFinalReset, setGrandFinalReset] = useState(
    tournament.grand_final_reset
  );
  const [defaultBestOf, setDefaultBestOf] = useState<TournamentSeriesBestOf>(
    getTournamentDefaultBestOf(tournament)
  );

  // Snapshot inicial para isDirty
  const [initialSnapshot, setInitialSnapshot] = useState('');
  const [initialEntrantsSnapshot, setInitialEntrantsSnapshot] = useState('');

  // Caso B: intercambio directo de slots pendientes en cualquier ronda + sorteo local
  const [selectedSwapRoundKey, setSelectedSwapRoundKey] = useState<string>('');
  const [selectedSlot, setSelectedSlot] = useState<SelectedPendingSlot | null>(
    null
  );
  const [roundShuffleDraft, setRoundShuffleDraft] =
    useState<RoundShuffleDraft | null>(null);
  const [swapping, setSwapping] = useState(false);

  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasArchivedMembers = useMemo(
    () => members.some((m) => m.status === 'archived'),
    [members]
  );

  const visibleMembers = useMemo(
    () => sortedMembers.filter((m) => showArchived || m.status === 'active'),
    [sortedMembers, showArchived]
  );

  useEffect(() => {
    if (!open) return;

    const initSolo: SoloEntrantDraft[] = tournament.entrants.map((ent) => {
      const p = ent.players[0];
      if (p && p.member_id !== null) {
        return {
          id: ent.id,
          kind: 'member',
          memberId: p.member_id,
          guestName: '',
        };
      }
      return {
        id: ent.id,
        kind: 'guest',
        memberId: '',
        guestName: p?.display_name ?? '',
      };
    });

    const initTeams: TeamEntrantDraft[] = tournament.entrants.map((ent) => ({
      id: ent.id,
      label: ent.label ?? '',
      players: ent.players.map((p) => ({ ...p })),
      guestInput: '',
    }));

    const initPairs: ManualPair[] = liveRound1Matches.map((m) => ({
      a: m.entrant_a_id ?? '',
      b: m.entrant_b_id ?? '',
    }));

    const initDefaultBestOf = getTournamentDefaultBestOf(tournament);

    setActiveTab(canEditRound1 ? 'pairs' : 'entrants');
    setShowArchived(false);
    setSoloEntrants(initSolo);
    setNewSoloMemberId('');
    setNewSoloGuest('');
    setTeamEntrants(initTeams);
    setPairs(initPairs);
    setBracketStyle(tournament.bracket_style);
    setHasThirdPlace(tournament.has_third_place);
    setGrandFinalReset(tournament.grand_final_reset);
    setDefaultBestOf(initDefaultBestOf);
    const defaultSwapRound =
      editableSwapRounds.find((r) => r.swappableSlotsCount >= 2) ??
      editableSwapRounds[0] ??
      null;
    setSelectedSwapRoundKey(defaultSwapRound?.key ?? '');
    setSelectedSlot(null);
    setRoundShuffleDraft(null);
    setConfirmDiscardOpen(false);
    setError(null);

    const initEntrantsBuilt = buildEntrantsFromDraft(
      tournament.entry_type,
      initSolo,
      initTeams,
      memberById
    );
    const entSnap = JSON.stringify(initEntrantsBuilt);
    setInitialEntrantsSnapshot(entSnap);
    setInitialSnapshot(
      JSON.stringify({
        entrants: entSnap,
        pairs: initPairs,
        bracketStyle: tournament.bracket_style,
        hasThirdPlace: tournament.has_third_place,
        grandFinalReset: tournament.grand_final_reset,
        defaultBestOf: initDefaultBestOf,
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const draftEntrants = useMemo(
    () =>
      buildEntrantsFromDraft(
        tournament.entry_type,
        soloEntrants,
        teamEntrants,
        memberById
      ),
    [tournament.entry_type, soloEntrants, teamEntrants, memberById]
  );

  const draftEntrantById = useMemo(() => {
    const map = new Map<string, TournamentEntrant>();
    for (const ent of draftEntrants) {
      map.set(ent.id, ent);
    }
    return map;
  }, [draftEntrants]);

  const entrantCount = draftEntrants.length;
  const targetBracketSize = useMemo(
    () => calculateBracketSize(Math.max(2, entrantCount)),
    [entrantCount]
  );

  // En modo bracket sin resultados, mantener pairs sincronizados si se agregan o quitan participantes
  useEffect(() => {
    if (!open || !canAddRemoveEntrants) return;
    if (entrantCount < 2 || entrantCount > 16) return;

    const ids = draftEntrants.map((e) => e.id);
    const validSet = new Set(ids);
    const expectedR1 = targetBracketSize / 2;

    setPairs((prev) => {
      if (prev.length !== expectedR1) {
        return buildBalancedBracketPairs(ids, targetBracketSize);
      }

      const next = prev.map((p) => ({
        a: validSet.has(p.a) ? p.a : '',
        b: validSet.has(p.b) ? p.b : '',
      }));

      const placed = new Set<string>();
      for (const p of next) {
        if (p.a) placed.add(p.a);
        if (p.b) placed.add(p.b);
      }

      const missing = ids.filter((id) => !placed.has(id));
      let hasChanged = next.some(
        (p, idx) => p.a !== prev[idx].a || p.b !== prev[idx].b
      );

      for (const mid of missing) {
        let inserted = false;
        for (const p of next) {
          if (!p.a) {
            p.a = mid;
            inserted = true;
            hasChanged = true;
            break;
          }
          if (!p.b) {
            p.b = mid;
            inserted = true;
            hasChanged = true;
            break;
          }
        }
        if (!inserted) break;
      }

      // Evitar cruces vacíos en ambos lados si sobró alguno tras borrar
      if (next.some((p) => !p.a && !p.b)) {
        return buildBalancedBracketPairs(ids, targetBracketSize);
      }

      return hasChanged ? next : prev;
    });
  }, [open, canAddRemoveEntrants, draftEntrants, entrantCount, targetBracketSize]);

  // Apagar 3° puesto si baja de 4 participantes en eliminación simple
  useEffect(() => {
    if (isBracketMode && hasThirdPlace && entrantCount < 4) {
      setHasThirdPlace(false);
    }
  }, [isBracketMode, hasThirdPlace, entrantCount]);

  // Detectar jugadores repetidos en 2+ equipos distintos (solo advertencia visual)
  const teamDuplicateInfo = useMemo(() => {
    const counts = new Map<string, { displayName: string; count: number }>();
    if (tournament.entry_type !== 'team') {
      return {
        counts,
        repeated: [] as { key: string; displayName: string; count: number }[],
      };
    }

    for (const team of teamEntrants) {
      const seenInTeam = new Set<string>();
      for (const p of team.players) {
        const key =
          p.member_id !== null
            ? `m:${p.member_id}`
            : `g:${normalizeGameKey(p.display_name)}`;
        if (seenInTeam.has(key)) continue;
        seenInTeam.add(key);
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { displayName: p.display_name, count: 1 });
        }
      }
    }

    const repeated = Array.from(counts.entries())
      .filter(([, v]) => v.count >= 2)
      .map(([key, v]) => ({
        key,
        displayName: v.displayName,
        count: v.count,
      }));

    return { counts, repeated };
  }, [tournament.entry_type, teamEntrants]);

  const currentEntrantsSnapshot = useMemo(
    () => JSON.stringify(draftEntrants),
    [draftEntrants]
  );

  const entrantsDirty =
    open &&
    initialEntrantsSnapshot !== '' &&
    currentEntrantsSnapshot !== initialEntrantsSnapshot;

  const isDirty = useMemo(() => {
    if (!open || !initialSnapshot) return false;
    if (roundShuffleDraft !== null) return true;
    if (newSoloGuest.trim().length > 0) return true;
    if (teamEntrants.some((t) => t.guestInput.trim().length > 0)) return true;
    const current = JSON.stringify({
      entrants: currentEntrantsSnapshot,
      pairs,
      bracketStyle,
      hasThirdPlace,
      grandFinalReset,
      defaultBestOf,
    });
    return current !== initialSnapshot;
  }, [
    open,
    initialSnapshot,
    roundShuffleDraft,
    newSoloGuest,
    teamEntrants,
    currentEntrantsSnapshot,
    pairs,
    bracketStyle,
    hasThirdPlace,
    grandFinalReset,
    defaultBestOf,
  ]);

  const requestClose = useCallback(() => {
    if (saving || swapping) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    onClose();
  }, [saving, swapping, isDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || saving || swapping) return;
      e.preventDefault();
      if (confirmDiscardOpen) {
        setConfirmDiscardOpen(false);
      } else {
        requestClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, swapping, confirmDiscardOpen, requestClose]);

  const playoffTargetSize =
    isGroupPlayoffs
      ? (tournament.format_settings?.playoff_size ??
          tournament.bracket_size ??
          pairs.length * 2)
      : (tournament.bracket_size ?? pairs.length * 2);

  const hasGroupPlayoffByes =
    isGroupPlayoffs && (tournament.bracket_size ?? 0) > playoffTargetSize;

  const pairsValidationIssue = useMemo(() => {
    if (!canRebuildFull) return null;
    if (isBracketMode && (entrantCount < 2 || entrantCount > 16)) {
      return null;
    }

    const seen = new Set<string>();
    let singleEmpty = 0;

    for (const pair of pairs) {
      if (!pair.a && !pair.b) {
        return 'Un cruce no puede quedar sin participantes de los dos lados.';
      }
      if (!pair.a || !pair.b) {
        if (isSwissPlayoffs || (isGroupPlayoffs && !hasGroupPlayoffByes)) {
          return 'Todos los lugares de playoffs deben tener participante.';
        }
        singleEmpty += 1;
      }
      if (pair.a) {
        if (seen.has(pair.a)) return 'Hay un participante repetido en Ronda 1.';
        seen.add(pair.a);
      }
      if (pair.b) {
        if (seen.has(pair.b)) return 'Hay un participante repetido en Ronda 1.';
        seen.add(pair.b);
      }
    }

    if (isAnyPlayoffs) {
      if (seen.size !== playoffTargetSize) {
        return 'Faltan ubicar participantes en playoffs.';
      }
      return null;
    }

    const missing = entrantCount - seen.size;
    if (missing > 0) {
      return missing === 1
        ? 'Falta ubicar 1 participante en Ronda 1.'
        : `Faltan ubicar ${missing} participantes en Ronda 1.`;
    }

    if (isSwissR1) {
      if (entrantCount % 2 === 0 && singleEmpty > 0) {
        return 'Con cantidad par todos los cruces deben tener dos lados.';
      }
      if (entrantCount % 2 === 1 && singleEmpty !== 1) {
        return 'Debe quedar exactamente un pase libre.';
      }
    }

    return null;
  }, [
    canRebuildFull,
    isBracketMode,
    isSwissPlayoffs,
    isGroupPlayoffs,
    isAnyPlayoffs,
    hasGroupPlayoffByes,
    playoffTargetSize,
    isSwissR1,
    entrantCount,
    pairs,
  ]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  function getDraftLabel(entrantId: string | null): string {
    if (!entrantId) return 'Por definir';
    const ent = draftEntrantById.get(entrantId);
    if (!ent) return 'Por definir';
    return formatEntrantName(ent, memberById);
  }

  function handlePairSlotChange(
    pairIndex: number,
    side: 'a' | 'b',
    newValue: string
  ) {
    setError(null);
    setPairs((prev) => {
      const oldValue = prev[pairIndex]?.[side] ?? '';
      if (oldValue === newValue) return prev;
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

  function handleReshufflePairs() {
    setError(null);
    if (isAnyPlayoffs) {
      const currentIds = pairs
        .flatMap((p) => [p.a, p.b])
        .filter((id) => Boolean(id));
      const shuffled = shuffleArray(currentIds);
      if (hasGroupPlayoffByes) {
        setPairs(
          buildBalancedBracketPairs(
            shuffled,
            calculateBracketSize(Math.max(2, shuffled.length))
          )
        );
        return;
      }
      const next: ManualPair[] = [];
      for (let i = 0; i < shuffled.length; i += 2) {
        next.push({ a: shuffled[i] ?? '', b: shuffled[i + 1] ?? '' });
      }
      setPairs(next);
      return;
    }

    const shuffled = shuffleArray(draftEntrants.map((e) => e.id));
    if (isSwissR1) {
      setPairs(buildSwissPairs(shuffled));
    } else {
      setPairs(buildBalancedBracketPairs(shuffled, targetBracketSize));
    }
  }

  function handleAddSoloMember() {
    setError(null);
    if (!newSoloMemberId || soloEntrants.length >= 16) return;
    if (
      soloEntrants.some(
        (s) => s.kind === 'member' && s.memberId === newSoloMemberId
      )
    ) {
      setError('Ese integrante ya está en el torneo.');
      return;
    }
    const nextId = getNextEntrantId(soloEntrants.map((s) => s.id));
    setSoloEntrants((prev) => [
      ...prev,
      {
        id: nextId,
        kind: 'member',
        memberId: newSoloMemberId,
        guestName: '',
      },
    ]);
    setNewSoloMemberId('');
  }

  function handleAddSoloGuest() {
    setError(null);
    const cleaned = newSoloGuest.trim();
    if (!cleaned || soloEntrants.length >= 16) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }
    const norm = normalizeGameKey(cleaned);
    if (
      soloEntrants.some(
        (s) => s.kind === 'guest' && normalizeGameKey(s.guestName) === norm
      )
    ) {
      setError('Ese invitado ya está en el torneo.');
      return;
    }
    const nextId = getNextEntrantId(soloEntrants.map((s) => s.id));
    setSoloEntrants((prev) => [
      ...prev,
      {
        id: nextId,
        kind: 'guest',
        memberId: '',
        guestName: cleaned,
      },
    ]);
    setNewSoloGuest('');
  }

  function handleRemoveSoloEntrant(entrantId: string) {
    if (!canAddRemoveEntrants || soloEntrants.length <= 2) return;
    setError(null);
    setSoloEntrants((prev) => prev.filter((s) => s.id !== entrantId));
  }

  function handleAddTeam() {
    if (!canAddRemoveEntrants || teamEntrants.length >= 16) return;
    setError(null);
    const nextId = getNextEntrantId(teamEntrants.map((t) => t.id));
    setTeamEntrants((prev) => [
      ...prev,
      { id: nextId, label: '', players: [], guestInput: '' },
    ]);
  }

  function handleRemoveTeam(teamId: string) {
    if (!canAddRemoveEntrants || teamEntrants.length <= 2) return;
    setError(null);
    setTeamEntrants((prev) => prev.filter((t) => t.id !== teamId));
  }

  function handleToggleMemberInTeam(teamId: string, member: Member) {
    setError(null);
    setTeamEntrants((prev) =>
      prev.map((team) => {
        if (team.id !== teamId) return team;
        const exists = team.players.some((p) => p.member_id === member.id);
        if (exists) {
          return {
            ...team,
            players: team.players.filter((p) => p.member_id !== member.id),
          };
        }
        return {
          ...team,
          players: [
            ...team.players,
            { member_id: member.id, display_name: member.display_name },
          ],
        };
      })
    );
  }

  function handleAddGuestToTeam(teamId: string) {
    setError(null);
    const target = teamEntrants.find((t) => t.id === teamId);
    const cleaned = target?.guestInput.trim() ?? '';
    if (!cleaned) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }
    const norm = normalizeGameKey(cleaned);
    if (
      target?.players.some(
        (p) =>
          p.member_id === null && normalizeGameKey(p.display_name) === norm
      )
    ) {
      setError('Ese invitado ya está en este equipo.');
      return;
    }
    setTeamEntrants((prev) =>
      prev.map((t) =>
        t.id === teamId
          ? {
              ...t,
              guestInput: '',
              players: [
                ...t.players,
                { member_id: null, display_name: cleaned },
              ],
            }
          : t
      )
    );
  }

  function handleRemoveGuestFromTeam(teamId: string, guestName: string) {
    setError(null);
    setTeamEntrants((prev) =>
      prev.map((t) =>
        t.id === teamId
          ? {
              ...t,
              players: t.players.filter(
                (p) => !(p.member_id === null && p.display_name === guestName)
              ),
            }
          : t
      )
    );
  }

  function validateDraftEntrants(): string | null {
    if (tournament.entry_type === 'solo') {
      const seenMembers = new Set<string>();
      const seenGuests = new Set<string>();
      for (const s of soloEntrants) {
        if (s.kind === 'member') {
          if (!s.memberId) return 'Elegí un integrante o pasalo a invitado.';
          if (seenMembers.has(s.memberId)) {
            return 'No podés repetir el mismo integrante.';
          }
          seenMembers.add(s.memberId);
        } else {
          const name = s.guestName.trim();
          if (!name) return 'Escribí el nombre del invitado.';
          if (name.length > 50) return 'Máximo 50 caracteres por invitado.';
          const norm = normalizeGameKey(name);
          if (seenGuests.has(norm)) {
            return 'No podés repetir el mismo invitado.';
          }
          seenGuests.add(norm);
        }
      }
    } else {
      for (const t of teamEntrants) {
        if (t.players.length === 0) {
          return 'Cada equipo debe tener al menos un jugador.';
        }
        if (t.label.trim().length > 40) {
          return 'El nombre del equipo no puede superar los 40 caracteres.';
        }
      }
    }

    if (canAddRemoveEntrants) {
      if (bracketStyle === 'double') {
        if (entrantCount < 4 || entrantCount > 16) {
          return 'La doble eliminación requiere entre 4 y 16 participantes.';
        }
      } else {
        if (entrantCount < 2 || entrantCount > 16) {
          return 'Un torneo con llave requiere entre 2 y 16 participantes.';
        }
        if (hasThirdPlace && entrantCount < 4) {
          return 'El partido por el 3° puesto requiere al menos 4 participantes.';
        }
      }
    }

    return null;
  }

  async function handleSaveFullOrEntrants(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const entrantsErr = validateDraftEntrants();
    if (entrantsErr) {
      setError(entrantsErr);
      return;
    }

    if (canRebuildFull && pairsValidationIssue) {
      setError(pairsValidationIssue);
      return;
    }

    try {
      setSaving(true);
      setError(null);
      setConfirmDiscardOpen(false);
      await ensureAnonymousSession();

      const entrantsPayload = draftEntrants.map((ent) => ({
        id: ent.id,
        label: ent.label,
        players: ent.players,
      }));

      if (canRebuildFull) {
        const pairsPayload = pairs.map((p) => ({
          a: p.a || null,
          b: p.b || null,
        }));

        if (isBracketMode) {
          const effectiveThirdPlace =
            bracketStyle === 'single' && entrantCount >= 4 && hasThirdPlace;
          const effectiveReset =
            bracketStyle === 'double' ? grandFinalReset : false;

          const { error: rpcError } = await supabase.rpc(
            'update_tournament_bracket',
            {
              p_tournament_id: tournament.id,
              p_round1_pairs: pairsPayload,
              p_entrants: entrantsPayload,
              p_seeding: 'manual',
              p_bracket_style: bracketStyle,
              p_has_third_place: effectiveThirdPlace,
              p_grand_final_reset: effectiveReset,
              p_default_best_of: defaultBestOf,
            }
          );
          if (rpcError) throw rpcError;
        } else {
          // Suizo R1, Suizo Playoffs o Mundial Playoffs sin resultados en su ámbito
          if (entrantsDirty) {
            const { error: entError } = await supabase.rpc(
              'update_tournament_entrants',
              {
                p_tournament_id: tournament.id,
                p_entrants: entrantsPayload,
              }
            );
            if (entError) throw entError;
          }

          const { error: bracketError } = await supabase.rpc(
            'update_tournament_bracket',
            {
              p_tournament_id: tournament.id,
              p_round1_pairs: pairsPayload,
              p_entrants: null,
              p_seeding: 'manual',
              p_bracket_style: isGroupPlayoffs ? bracketStyle : null,
              p_has_third_place:
                isAnyPlayoffs && bracketStyle === 'single'
                  ? hasThirdPlace
                  : isGroupPlayoffs
                    ? false
                    : null,
              p_grand_final_reset:
                isGroupPlayoffs && bracketStyle === 'double'
                  ? grandFinalReset
                  : isGroupPlayoffs
                    ? false
                    : null,
              p_default_best_of: defaultBestOf,
            }
          );
          if (bracketError) throw bracketError;
        }
      } else {
        const { error: entError } = await supabase.rpc(
          'update_tournament_entrants',
          {
            p_tournament_id: tournament.id,
            p_entrants: entrantsPayload,
          }
        );
        if (entError) throw entError;
      }

      await onSaved();
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudieron guardar los cambios.'));
    } finally {
      setSaving(false);
    }
  }

  const activeSwapRound =
    editableSwapRounds.length === 0
      ? null
      : (editableSwapRounds.find((r) => r.key === selectedSwapRoundKey) ??
        editableSwapRounds.find((r) => r.swappableSlotsCount >= 2) ??
        editableSwapRounds[0]);

  const activeSwapNonByeMatches = (activeSwapRound?.matches ?? []).filter(
    (m) => !m.is_bye && m.status !== 'bye'
  );

  const canShuffleActiveRound =
    Boolean(activeSwapRound) &&
    activeSwapNonByeMatches.length >= 2 &&
    activeSwapNonByeMatches.every(
      (m) =>
        m.status === 'pending' &&
        m.games.length === 0 &&
        Boolean(m.entrant_a_id) &&
        Boolean(m.entrant_b_id)
    );

  async function handleTapPendingSlot(
    matchId: string,
    slot: 'a' | 'b',
    entrantId: string
  ) {
    if (!supabase || swapping) return;
    setError(null);
    setRoundShuffleDraft(null);

    if (!selectedSlot) {
      setSelectedSlot({ matchId, slot, entrantId });
      return;
    }

    if (selectedSlot.matchId === matchId && selectedSlot.slot === slot) {
      setSelectedSlot(null);
      return;
    }

    try {
      setSwapping(true);
      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc(
        'swap_pending_match_slots',
        {
          p_tournament_id: tournament.id,
          p_match_1_id: selectedSlot.matchId,
          p_slot_1: selectedSlot.slot,
          p_match_2_id: matchId,
          p_slot_2: slot,
        }
      );

      if (rpcError) throw rpcError;

      setSelectedSlot(null);
      await onSaved();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo intercambiar el cruce.'));
    } finally {
      setSwapping(false);
    }
  }

  function handleLocalShuffleRound() {
    if (!activeSwapRound || !canShuffleActiveRound) return;
    setError(null);
    setSelectedSlot(null);

    const ids = activeSwapNonByeMatches.flatMap((m) => [
      m.entrant_a_id!,
      m.entrant_b_id!,
    ]);
    const currentSignature = activeSwapNonByeMatches
      .map((m) => [m.entrant_a_id!, m.entrant_b_id!].sort().join('|'))
      .sort()
      .join(',');

    let shuffled = shuffleArray(ids);
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate = shuffleArray(ids);
      const sig = activeSwapNonByeMatches
        .map((_, idx) =>
          [candidate[idx * 2], candidate[idx * 2 + 1]].sort().join('|')
        )
        .sort()
        .join(',');
      shuffled = candidate;
      if (sig !== currentSignature) break;
    }

    const nextPairs = activeSwapNonByeMatches.map((m, idx) => ({
      matchId: m.id,
      a: shuffled[idx * 2],
      b: shuffled[idx * 2 + 1],
    }));

    setRoundShuffleDraft({
      roundKey: activeSwapRound.key,
      pairs: nextPairs,
    });
  }

  async function handleApplyRoundShuffle() {
    if (
      !supabase ||
      swapping ||
      !activeSwapRound ||
      !roundShuffleDraft ||
      roundShuffleDraft.roundKey !== activeSwapRound.key
    ) {
      return;
    }

    const slots = activeSwapNonByeMatches.flatMap((m) => [
      { matchId: m.id, slot: 'a' as const, entrantId: m.entrant_a_id! },
      { matchId: m.id, slot: 'b' as const, entrantId: m.entrant_b_id! },
    ]);
    const targetIds = roundShuffleDraft.pairs.flatMap((p) => [p.a, p.b]);
    if (slots.length !== targetIds.length) {
      setRoundShuffleDraft(null);
      return;
    }

    const currentIds = slots.map((s) => s.entrantId);
    const swaps: {
      m1: string;
      s1: 'a' | 'b';
      m2: string;
      s2: 'a' | 'b';
    }[] = [];

    for (let i = 0; i < currentIds.length; i++) {
      if (currentIds[i] === targetIds[i]) continue;
      const j = currentIds.indexOf(targetIds[i], i + 1);
      if (j === -1) continue;
      swaps.push({
        m1: slots[i].matchId,
        s1: slots[i].slot,
        m2: slots[j].matchId,
        s2: slots[j].slot,
      });
      const tmp = currentIds[i];
      currentIds[i] = currentIds[j];
      currentIds[j] = tmp;
    }

    if (swaps.length === 0) {
      setRoundShuffleDraft(null);
      return;
    }

    try {
      setSwapping(true);
      setError(null);
      await ensureAnonymousSession();

      for (const sw of swaps) {
        const { error: rpcError } = await supabase.rpc(
          'swap_pending_match_slots',
          {
            p_tournament_id: tournament.id,
            p_match_1_id: sw.m1,
            p_slot_1: sw.s1,
            p_match_2_id: sw.m2,
            p_slot_2: sw.s2,
          }
        );
        if (rpcError) throw rpcError;
      }

      setRoundShuffleDraft(null);
      setSelectedSlot(null);
      await onSaved();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo aplicar el sorteo de la ronda.'));
    } finally {
      setSwapping(false);
    }
  }

  const unusedMembersForSolo = visibleMembers.filter(
    (m) => !soloEntrants.some((s) => s.kind === 'member' && s.memberId === m.id)
  );

  const activeDraftForRound =
    roundShuffleDraft &&
    activeSwapRound &&
    roundShuffleDraft.roundKey === activeSwapRound.key
      ? roundShuffleDraft
      : null;

  const bracketSizeChanged =
    isBracketMode &&
    canRebuildFull &&
    tournament.bracket_size !== null &&
    targetBracketSize !== tournament.bracket_size;

  const canUseThirdPlace = isBracketMode
    ? bracketStyle === 'single' && entrantCount >= 4
    : isAnyPlayoffs && bracketStyle === 'single' && playoffTargetSize >= 4;

  const canSwitchBracketStyle =
    isBracketMode || (isGroupPlayoffs && playoffTargetSize >= 4);

  const showSubmitFooter =
    canRebuildFull || !canEditRound1 || activeTab === 'entrants';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-bracket-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          requestClose();
        }
      }}
    >
      <section
        ref={scrollRef}
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2
            id="edit-bracket-modal-title"
            className="font-display text-base font-bold text-text"
          >
            {canEditRound1 ? 'Editar llave' : 'Editar participantes'}
          </h2>
          <button
            type="button"
            disabled={saving || swapping}
            onClick={requestClose}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

        {/* Confirmación inline contra cierre accidental */}
        {confirmDiscardOpen && (
          <div className="sticky top-0 z-10 mb-4 rounded-xl border border-danger/50 bg-surface-elevated p-3 shadow-lg">
            <p className="text-xs font-semibold text-text">
              ¿Descartar los cambios?
            </p>
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50"
              >
                Seguir editando
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onClose();
                }}
                className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-accent-text transition hover:brightness-105"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-accent-bright">
            {error}
          </div>
        )}

        {/* Sub-tabs Cruces | Participantes cuando aplica edición de Ronda 1 */}
        {canEditRound1 && (
          <div
            role="tablist"
            aria-label="Secciones de edición"
            className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pairs'}
              onClick={() => {
                setError(null);
                setActiveTab('pairs');
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'pairs'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Cruces
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'entrants'}
              onClick={() => {
                setError(null);
                setActiveTab('entrants');
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'entrants'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              {tournament.entry_type === 'team' ? 'Equipos' : 'Participantes'} (
              {entrantCount})
            </button>
          </div>
        )}

        <form onSubmit={handleSaveFullOrEntrants} className="space-y-4">
          {/* TAB CRUCES */}
          {canEditRound1 && activeTab === 'pairs' && (
            <div className="space-y-3.5">
              {canRebuildFull ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-text-muted">
                      {isAnyPlayoffs
                        ? `Playoffs · Top ${playoffTargetSize}`
                        : isSwissR1
                          ? `Ronda 1 · ${entrantCount} participantes`
                          : `Ronda 1 · Llave de ${targetBracketSize}`}
                    </p>
                    <button
                      type="button"
                      onClick={handleReshufflePairs}
                      className="text-xs font-medium text-accent-bright transition hover:brightness-110"
                    >
                      Sortear de nuevo
                    </button>
                  </div>

                  {bracketSizeChanged && (
                    <p className="rounded-xl border border-border bg-bg/60 px-3 py-2 text-[11px] text-text-muted">
                      La llave pasa de {tournament.bracket_size} a{' '}
                      {targetBracketSize} lugares.
                    </p>
                  )}

                  <div className="space-y-2 rounded-xl border border-border bg-bg/60 p-3">
                    {pairs.map((pair, idx) => {
                      const isDirectPass = Boolean(pair.a) !== Boolean(pair.b);
                      const allowEmptyOption =
                        isBracketMode ||
                        hasGroupPlayoffByes ||
                        (isSwissR1 && entrantCount % 2 === 1);
                      const emptyLabel = isSwissR1
                        ? 'Libre (+1 victoria)'
                        : 'Sin rival (pasa directo)';

                      return (
                        <div key={idx}>
                          <div className="flex items-center gap-1.5 text-xs">
                            <select
                              aria-label={`Cruce ${idx + 1} lado A`}
                              value={pair.a}
                              onChange={(e) =>
                                handlePairSlotChange(idx, 'a', e.target.value)
                              }
                              className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                            >
                              {allowEmptyOption && (
                                <option value="">{emptyLabel}</option>
                              )}
                              {draftEntrants.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {formatEntrantName(ent, memberById)}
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
                                handlePairSlotChange(idx, 'b', e.target.value)
                              }
                              className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                            >
                              {allowEmptyOption && (
                                <option value="">{emptyLabel}</option>
                              )}
                              {draftEntrants.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {formatEntrantName(ent, memberById)}
                                </option>
                              ))}
                            </select>
                          </div>
                          {isDirectPass && (
                            <p className="mt-1 text-[10px] text-text-muted">
                              {isSwissR1
                                ? 'Arranca con +1 victoria (fecha libre).'
                                : 'Pasa directo a la siguiente ronda.'}
                            </p>
                          )}
                        </div>
                      );
                    })}

                    {pairsValidationIssue && (
                      <p className="text-[11px] text-negative">
                        {pairsValidationIssue}
                      </p>
                    )}
                  </div>

                  {/* Caja agrupada de opciones de formato y serie por defecto */}
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                    {canSwitchBracketStyle && (
                      <>
                        <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                          <div>
                            <span className="block text-xs font-medium text-text">
                              Formato de llave
                            </span>
                            {isBracketMode &&
                              bracketStyle === 'double' &&
                              entrantCount < 4 && (
                                <span className="block text-[10px] text-negative">
                                  Requiere al menos 4 participantes
                                </span>
                              )}
                          </div>
                          <div
                            role="tablist"
                            aria-label="Formato de llave"
                            className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]"
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={bracketStyle === 'single'}
                              onClick={() => {
                                setError(null);
                                setBracketStyle('single');
                              }}
                              className={`rounded-md px-2.5 py-1 font-semibold transition ${
                                bracketStyle === 'single'
                                  ? 'bg-surface-elevated text-text'
                                  : 'text-text-muted hover:text-text'
                              }`}
                            >
                              Simple
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={bracketStyle === 'double'}
                              onClick={() => {
                                setError(null);
                                setBracketStyle('double');
                                setHasThirdPlace(false);
                              }}
                              className={`rounded-md px-2.5 py-1 font-semibold transition ${
                                bracketStyle === 'double'
                                  ? 'bg-surface-elevated text-text'
                                  : 'text-text-muted hover:text-text'
                              }`}
                            >
                              Doble
                            </button>
                          </div>
                        </div>

                        {bracketStyle === 'double' && (
                          <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="min-w-0">
                              <span className="block text-xs font-medium text-text">
                                Reset en la Gran Final
                              </span>
                              <span className="block text-[10px] text-text-muted">
                                Si gana quien viene de perdedores, se juega
                                desempate
                              </span>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={grandFinalReset}
                              aria-label="Reset en la Gran Final"
                              onClick={() =>
                                setGrandFinalReset((prev) => !prev)
                              }
                              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                                grandFinalReset
                                  ? 'border-accent bg-accent'
                                  : 'border-border bg-surface-elevated'
                              }`}
                            >
                              <span
                                className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                                  grandFinalReset
                                    ? 'translate-x-5'
                                    : 'translate-x-1'
                                }`}
                              />
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    {((isBracketMode && bracketStyle === 'single') ||
                      (isAnyPlayoffs && bracketStyle === 'single')) && (
                      <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                        <div className="min-w-0">
                          <span
                            className={`block text-xs font-medium ${
                              canUseThirdPlace ? 'text-text' : 'text-text-muted'
                            }`}
                          >
                            Partido por el 3° puesto
                          </span>
                          {!canUseThirdPlace && (
                            <span className="block text-[10px] text-text-muted">
                              Disponible con 4 o más
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={hasThirdPlace && canUseThirdPlace}
                          aria-label="Partido por el 3° puesto"
                          disabled={!canUseThirdPlace}
                          onClick={() => setHasThirdPlace((prev) => !prev)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            hasThirdPlace && canUseThirdPlace
                              ? 'border-accent bg-accent'
                              : 'border-border bg-surface-elevated'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                              hasThirdPlace && canUseThirdPlace
                                ? 'translate-x-5'
                                : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    )}

                    <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                      <span className="text-xs font-medium text-text">
                        Serie por defecto
                      </span>
                      <div
                        role="tablist"
                        aria-label="Serie por defecto"
                        className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]"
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
                            aria-selected={defaultBestOf === opt.value}
                            onClick={() => setDefaultBestOf(opt.value)}
                            className={`rounded-md px-2.5 py-1 font-semibold transition ${
                              defaultBestOf === opt.value
                                ? 'bg-surface-elevated text-text'
                                : 'text-text-muted hover:text-text'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                /* Caso B: >= 1 resultado cargado -> intercambio seguro en cualquier ronda con cruces pendientes */
                <div className="space-y-3">
                  <p className="rounded-xl border border-border bg-bg/60 px-3 py-2.5 text-xs text-text-muted">
                    Ya hay resultados cargados. Podés editar nombres o
                    intercambiar lugares en cruces pendientes de la misma ronda.
                  </p>

                  {editableSwapRounds.length === 0 || !activeSwapRound ? (
                    <p className="text-center text-xs text-text-muted">
                      No quedan cruces pendientes para intercambiar.
                    </p>
                  ) : (
                    <>
                      {editableSwapRounds.length > 1 && (
                        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1">
                          {editableSwapRounds.map((rOpt) => {
                            const active = rOpt.key === activeSwapRound.key;
                            return (
                              <button
                                key={rOpt.key}
                                type="button"
                                disabled={swapping}
                                onClick={() => {
                                  setError(null);
                                  setSelectedSlot(null);
                                  setRoundShuffleDraft(null);
                                  setSelectedSwapRoundKey(rOpt.key);
                                }}
                                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                                  active
                                    ? 'border-border bg-surface-elevated text-text'
                                    : 'border-border/60 bg-transparent text-text-muted hover:text-text'
                                }`}
                              >
                                {rOpt.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] text-text-muted">
                          {activeDraftForRound
                            ? 'Vista previa del sorteo local.'
                            : swapping
                              ? 'Intercambiando...'
                              : activeSwapRound.swappableSlotsCount < 2
                                ? 'Se necesitan al menos 2 lugares pendientes.'
                                : selectedSlot
                                  ? 'Elegí otro lugar pendiente de esta ronda.'
                                  : 'Tocá un lugar pendiente y después otro para intercambiar.'}
                        </p>

                        {canShuffleActiveRound && !activeDraftForRound && (
                          <button
                            type="button"
                            disabled={swapping}
                            onClick={handleLocalShuffleRound}
                            className="shrink-0 text-xs font-medium text-accent-bright transition hover:brightness-110 disabled:opacity-50"
                          >
                            Sortear ronda
                          </button>
                        )}
                      </div>

                      {activeDraftForRound ? (
                        <div className="space-y-2.5 rounded-xl border border-accent/40 bg-bg/60 p-3">
                          <div className="space-y-1.5">
                            {activeDraftForRound.pairs.map((p, idx) => (
                              <div
                                key={p.matchId}
                                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-xs text-text"
                              >
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  {getDraftLabel(p.a)}
                                </span>
                                <span className="shrink-0 text-[10px] text-text-muted">
                                  vs
                                </span>
                                <span className="min-w-0 flex-1 truncate text-right font-medium">
                                  {getDraftLabel(p.b)}
                                </span>
                                <span className="sr-only">
                                  Cruce {idx + 1}
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <button
                              type="button"
                              disabled={swapping}
                              onClick={handleLocalShuffleRound}
                              className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
                            >
                              Sortear otra vez
                            </button>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={swapping}
                                onClick={() => setRoundShuffleDraft(null)}
                                className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-muted hover:text-text disabled:opacity-50"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={swapping}
                                onClick={handleApplyRoundShuffle}
                                className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                              >
                                {swapping ? 'Aplicando...' : 'Aplicar sorteo'}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {activeSwapRound.matches.map((m) => {
                            const isDirectPass =
                              m.status === 'bye' || m.is_bye;
                            const isCompleted = m.status === 'completed';

                            if (
                              isDirectPass &&
                              !m.entrant_a_id &&
                              !m.entrant_b_id
                            ) {
                              return null;
                            }

                            if (isDirectPass) {
                              const presentId =
                                m.entrant_a_id ?? m.entrant_b_id;
                              return (
                                <div
                                  key={m.id}
                                  className="flex items-center justify-between gap-2 rounded-xl border border-border/50 bg-bg/40 px-3 py-2 text-xs text-text-muted opacity-70"
                                >
                                  <span className="truncate">
                                    {getDraftLabel(presentId)}
                                  </span>
                                  <span className="shrink-0 text-[10px]">
                                    {isSwissR1
                                      ? 'Libre (+1 victoria)'
                                      : 'Pasa directo'}
                                  </span>
                                </div>
                              );
                            }

                            if (isCompleted || m.games.length > 0) {
                              return (
                                <div
                                  key={m.id}
                                  className="flex items-center justify-between gap-2 rounded-xl border border-border/50 bg-bg/40 px-3 py-2 text-xs text-text-muted opacity-70"
                                >
                                  <span className="truncate">
                                    {getDraftLabel(m.entrant_a_id)} vs{' '}
                                    {getDraftLabel(m.entrant_b_id)}
                                  </span>
                                  <span className="shrink-0 text-[10px]">
                                    {isCompleted ? 'Finalizado' : 'En juego'}
                                  </span>
                                </div>
                              );
                            }

                            const selectedA =
                              selectedSlot?.matchId === m.id &&
                              selectedSlot.slot === 'a';
                            const selectedB =
                              selectedSlot?.matchId === m.id &&
                              selectedSlot.slot === 'b';

                            return (
                              <div
                                key={m.id}
                                className="flex items-center gap-1.5 rounded-xl border border-border bg-bg/60 p-2"
                              >
                                {m.entrant_a_id ? (
                                  <button
                                    type="button"
                                    disabled={swapping}
                                    onClick={() =>
                                      handleTapPendingSlot(
                                        m.id,
                                        'a',
                                        m.entrant_a_id!
                                      )
                                    }
                                    className={`min-w-0 flex-1 truncate rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition disabled:opacity-50 ${
                                      selectedA
                                        ? 'border-accent-bright bg-accent/15 text-text'
                                        : 'border-border bg-surface-elevated text-text hover:border-text-muted/60'
                                    }`}
                                  >
                                    {getDraftLabel(m.entrant_a_id)}
                                  </button>
                                ) : (
                                  <span className="min-w-0 flex-1 truncate rounded-lg border border-border/50 bg-bg/40 px-2.5 py-2 text-xs text-text-muted/70">
                                    {m.slot_a_is_bye
                                      ? 'Sin rival (pasa directo)'
                                      : 'Por definir'}
                                  </span>
                                )}
                                <span className="shrink-0 text-[10px] text-text-muted">
                                  vs
                                </span>
                                {m.entrant_b_id ? (
                                  <button
                                    type="button"
                                    disabled={swapping}
                                    onClick={() =>
                                      handleTapPendingSlot(
                                        m.id,
                                        'b',
                                        m.entrant_b_id!
                                      )
                                    }
                                    className={`min-w-0 flex-1 truncate rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition disabled:opacity-50 ${
                                      selectedB
                                        ? 'border-accent-bright bg-accent/15 text-text'
                                        : 'border-border bg-surface-elevated text-text hover:border-text-muted/60'
                                    }`}
                                  >
                                    {getDraftLabel(m.entrant_b_id)}
                                  </button>
                                ) : (
                                  <span className="min-w-0 flex-1 truncate rounded-lg border border-border/50 bg-bg/40 px-2.5 py-2 text-xs text-text-muted/70">
                                    {m.slot_b_is_bye
                                      ? 'Sin rival (pasa directo)'
                                      : 'Por definir'}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB PARTICIPANTES (o único contenido en Liga / Ranking / Suizo R2+) */}
          {(!canEditRound1 || activeTab === 'entrants') && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-text-muted">
                  {canAddRemoveEntrants
                    ? 'Podés editar, agregar o quitar participantes.'
                    : 'Corregí nombres o integrantes sin alterar los cruces.'}
                </span>
                {hasArchivedMembers && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((prev) => !prev)}
                    className="shrink-0 text-[11px] text-text-muted hover:text-text"
                  >
                    {showArchived ? 'Ocultar archivados' : 'Ver archivados'}
                  </button>
                )}
              </div>

              {tournament.entry_type === 'solo' ? (
                <div className="space-y-2">
                  {soloEntrants.map((item, idx) => {
                    const selectedMember = item.memberId
                      ? memberById.get(item.memberId)
                      : undefined;
                    const displayForAvatar =
                      item.kind === 'member'
                        ? (selectedMember?.display_name ?? '?')
                        : item.guestName.trim() || '?';

                    return (
                      <div
                        key={item.id}
                        className="space-y-1.5 rounded-xl border border-border bg-bg/60 p-2.5"
                      >
                        <div className="flex items-center gap-2">
                          <MemberAvatar
                            name={displayForAvatar}
                            seed={
                              item.kind === 'member' && item.memberId
                                ? item.memberId
                                : displayForAvatar
                            }
                            size="xs"
                            claimed={
                              item.kind === 'member' &&
                              Boolean(selectedMember?.user_id)
                            }
                          />
                          <select
                            aria-label={`Participante ${idx + 1}`}
                            value={
                              item.kind === 'member'
                                ? `m:${item.memberId}`
                                : '__guest__'
                            }
                            onChange={(e) => {
                              setError(null);
                              const val = e.target.value;
                              setSoloEntrants((prev) =>
                                prev.map((s) => {
                                  if (s.id !== item.id) return s;
                                  if (val === '__guest__') {
                                    const fallbackName =
                                      s.guestName ||
                                      (s.memberId
                                        ? (memberById.get(s.memberId)
                                            ?.display_name ?? '')
                                        : '');
                                    return {
                                      ...s,
                                      kind: 'guest',
                                      memberId: '',
                                      guestName: fallbackName,
                                    };
                                  }
                                  return {
                                    ...s,
                                    kind: 'member',
                                    memberId: val.slice(2),
                                    guestName: '',
                                  };
                                })
                              );
                            }}
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                          >
                            <option value="__guest__">Invitado</option>
                            {visibleMembers.map((m) => (
                              <option key={m.id} value={`m:${m.id}`}>
                                {m.display_name}
                                {m.status === 'archived' ? ' (archivado)' : ''}
                              </option>
                            ))}
                            {item.kind === 'member' &&
                              item.memberId &&
                              !visibleMembers.some(
                                (m) => m.id === item.memberId
                              ) &&
                              selectedMember && (
                                <option value={`m:${selectedMember.id}`}>
                                  {selectedMember.display_name}
                                </option>
                              )}
                          </select>

                          {canAddRemoveEntrants && soloEntrants.length > 2 && (
                            <button
                              type="button"
                              aria-label={`Quitar participante ${idx + 1}`}
                              onClick={() => handleRemoveSoloEntrant(item.id)}
                              className="px-1 text-xs text-text-muted hover:text-text"
                            >
                              ×
                            </button>
                          )}
                        </div>

                        {item.kind === 'guest' && (
                          <input
                            type="text"
                            aria-label={`Nombre del invitado ${idx + 1}`}
                            value={item.guestName}
                            onChange={(e) =>
                              setSoloEntrants((prev) =>
                                prev.map((s) =>
                                  s.id === item.id
                                    ? { ...s, guestName: e.target.value }
                                    : s
                                )
                              )
                            }
                            maxLength={50}
                            placeholder="Nombre del invitado"
                            className="w-full rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* Agregar participante solo cuando se puede rearmar la llave completa */}
                  {canAddRemoveEntrants && soloEntrants.length < 16 && (
                    <div className="space-y-2 rounded-xl border border-dashed border-border bg-bg/40 p-3">
                      {unusedMembersForSolo.length > 0 && (
                        <div className="flex gap-1.5">
                          <select
                            aria-label="Agregar integrante"
                            value={newSoloMemberId}
                            onChange={(e) => setNewSoloMemberId(e.target.value)}
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                          >
                            <option value="">+ Agregar integrante...</option>
                            {unusedMembersForSolo.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.display_name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!newSoloMemberId}
                            onClick={handleAddSoloMember}
                            className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-text disabled:opacity-40"
                          >
                            Agregar
                          </button>
                        </div>
                      )}

                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={newSoloGuest}
                          onChange={(e) => setNewSoloGuest(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleAddSoloGuest();
                            }
                          }}
                          maxLength={50}
                          placeholder="+ Agregar invitado"
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={!newSoloGuest.trim()}
                          onClick={handleAddSoloGuest}
                          className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-text disabled:opacity-40"
                        >
                          Agregar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {teamEntrants.map((team, idx) => (
                    <div
                      key={team.id}
                      className="space-y-2 rounded-xl border border-border bg-bg/60 p-3"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={team.label}
                          onChange={(e) =>
                            setTeamEntrants((prev) =>
                              prev.map((t) =>
                                t.id === team.id
                                  ? { ...t, label: e.target.value }
                                  : t
                              )
                            )
                          }
                          maxLength={40}
                          placeholder={`Equipo ${idx + 1} (opcional)`}
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                        />
                        {canAddRemoveEntrants && teamEntrants.length > 2 && (
                          <button
                            type="button"
                            aria-label={`Quitar equipo ${idx + 1}`}
                            onClick={() => handleRemoveTeam(team.id)}
                            className="px-1 text-xs text-text-muted hover:text-text"
                          >
                            ×
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {visibleMembers.map((m) => {
                          const inThis = team.players.some(
                            (p) => p.member_id === m.id
                          );
                          const repeatCount =
                            teamDuplicateInfo.counts.get(`m:${m.id}`)?.count ??
                            0;
                          const isRepeated = inThis && repeatCount >= 2;

                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() =>
                                handleToggleMemberInTeam(team.id, m)
                              }
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                                isRepeated
                                  ? 'border-negative/70 bg-surface-elevated text-text'
                                  : inThis
                                    ? 'border-accent-bright/70 bg-surface-elevated text-text'
                                    : 'border-border/70 bg-bg/50 text-text-muted hover:text-text'
                              }`}
                            >
                              <MemberAvatar
                                name={m.display_name}
                                seed={m.id}
                                size="xs"
                                claimed={m.user_id !== null}
                              />
                              <span className="max-w-24 truncate">
                                {m.display_name}
                              </span>
                              {isRepeated && (
                                <span className="shrink-0 text-[10px] font-semibold tabular-nums text-negative">
                                  ×{repeatCount}
                                </span>
                              )}
                            </button>
                          );
                        })}

                        {team.players
                          .filter((p) => p.member_id === null)
                          .map((g) => {
                            const repeatCount =
                              teamDuplicateInfo.counts.get(
                                `g:${normalizeGameKey(g.display_name)}`
                              )?.count ?? 0;
                            const isRepeated = repeatCount >= 2;
                            return (
                              <span
                                key={g.display_name}
                                className={`inline-flex items-center gap-1 rounded-lg border bg-surface-elevated px-2 py-1 text-[11px] text-text ${
                                  isRepeated
                                    ? 'border-negative/70'
                                    : 'border-accent-bright/70'
                                }`}
                              >
                                <span>{g.display_name}</span>
                                {isRepeated && (
                                  <span className="text-[10px] font-semibold tabular-nums text-negative">
                                    ×{repeatCount}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`Quitar ${g.display_name}`}
                                  onClick={() =>
                                    handleRemoveGuestFromTeam(
                                      team.id,
                                      g.display_name
                                    )
                                  }
                                  className="text-text-muted hover:text-text"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}
                      </div>

                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={team.guestInput}
                          onChange={(e) =>
                            setTeamEntrants((prev) =>
                              prev.map((t) =>
                                t.id === team.id
                                  ? { ...t, guestInput: e.target.value }
                                  : t
                              )
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleAddGuestToTeam(team.id);
                            }
                          }}
                          maxLength={50}
                          placeholder="+ Invitado en este equipo"
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={!team.guestInput.trim()}
                          onClick={() => handleAddGuestToTeam(team.id)}
                          className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text disabled:opacity-40"
                        >
                          Agregar
                        </button>
                      </div>
                    </div>
                  ))}

                  {teamDuplicateInfo.repeated.length > 0 && (
                    <p className="text-[11px] text-negative">
                      {teamDuplicateInfo.repeated.length === 1
                        ? `Aviso: ${teamDuplicateInfo.repeated[0].displayName} juega en ${teamDuplicateInfo.repeated[0].count} equipos.`
                        : `Aviso: ${teamDuplicateInfo.repeated
                            .map((r) => `${r.displayName} (${r.count})`)
                            .join(', ')} juegan en más de un equipo.`}
                    </p>
                  )}

                  {canAddRemoveEntrants && teamEntrants.length < 16 && (
                    <button
                      type="button"
                      onClick={handleAddTeam}
                      className="w-full rounded-xl border border-dashed border-border bg-bg/40 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                    >
                      + Agregar equipo
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {showSubmitFooter && (
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={requestClose}
                className="flex-1 rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm font-medium text-text-muted hover:text-text"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex-1 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
              >
                {saving ? 'Guardando...' : 'Guardar cambios'}
              </button>
            </div>
          )}
        </form>
      </section>
    </div>,
    document.body
  );
}
