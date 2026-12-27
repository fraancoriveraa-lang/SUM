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
  getGroupLabel,
  getRoundLabel,
  getTournamentGameCatalog,
  normalizeGameKey,
} from '../../lib/games';
import {
  formatEventDateRange,
  getTodayLocalISO,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GameMatch,
  GameMatchPlayer,
  GroupEvent,
  Member,
  RankingSortDirection,
  SwissMode,
  Tournament,
  TournamentBracketStyle,
  TournamentEntryType,
  TournamentFormatSettings,
  TournamentMode,
  TournamentSeeding,
  TournamentSeriesBestOf,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type CreateTournamentModalProps = {
  open: boolean;
  groupId: string;
  members: Member[];
  events: GroupEvent[];
  eventsUnavailable?: boolean;
  existingTournaments: Tournament[];
  existingMatches: GameMatch[];
  defaultEventId?: string | null;
  onCreated: (tournament: Tournament) => Promise<void>;
  onClose: () => void;
};

type TeamEntrantDraft = {
  id: string;
  label: string;
  players: GameMatchPlayer[];
  guestInput: string;
};

type ManualPair = {
  a: string;
  b: string;
};

const FORMAT_TABS: { id: TournamentMode; label: string }[] = [
  { id: 'bracket', label: 'Eliminación' },
  { id: 'groups_knockout', label: 'Mundial' },
  { id: 'league', label: 'Liga' },
  { id: 'swiss', label: 'Suizo' },
  { id: 'ranking', label: 'Ranking' },
  { id: 'quick', label: 'Solo campeón' },
];

const GROUP_COUNTS = [1, 2, 4, 8] as const;

function getValidQualifiersForGroupCount(
  entrantCount: number,
  groupCount: 1 | 2 | 4 | 8
): number[] {
  const minGroupSize = Math.floor(entrantCount / groupCount);
  if (minGroupSize < 2) return [];
  const list: number[] = [];
  for (let q = 1; q <= minGroupSize; q++) {
    const total = groupCount * q;
    if (total >= 2 && total <= 16) {
      list.push(q);
    }
  }
  return list;
}

function buildBalancedGroupAssignments(
  entrantIds: string[],
  groupCount: number
): string[][] {
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  entrantIds.forEach((id, idx) => {
    groups[idx % groupCount].push(id);
  });
  return groups;
}

function buildInitialBracketPairs(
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

function buildInitialSwissPairs(entrantIds: string[]): ManualPair[] {
  const next: ManualPair[] = [];
  for (let i = 0; i < entrantIds.length; i += 2) {
    next.push({
      a: entrantIds[i] ?? '',
      b: entrantIds[i + 1] ?? '',
    });
  }
  return next;
}

export function CreateTournamentModal({
  open,
  groupId,
  members,
  events,
  eventsUnavailable = false,
  existingTournaments,
  existingMatches,
  defaultEventId = null,
  onCreated,
  onClose,
}: CreateTournamentModalProps) {
  const [mounted, setMounted] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);

  const [showArchived, setShowArchived] = useState(false);

  const hasArchivedMembers = useMemo(
    () => members.some((m) => m.status === 'archived'),
    [members]
  );

  const visibleMembers = useMemo(() => {
    return [...members]
      .filter((m) => showArchived || m.status === 'active')
      .sort(
        (a, b) =>
          a.display_name
            .toLowerCase()
            .localeCompare(b.display_name.toLowerCase()) ||
          a.display_name.localeCompare(b.display_name)
      );
  }, [members, showArchived]);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const gameSuggestions = useMemo(
    () =>
      getTournamentGameCatalog(existingTournaments, existingMatches).slice(
        0,
        8
      ),
    [existingTournaments, existingMatches]
  );

  const orderedEvents = useMemo(() => sortEventsByPriority(events), [events]);

  const [mode, setMode] = useState<TournamentMode>('bracket');
  const [name, setName] = useState('');
  const [gameName, setGameName] = useState('');
  const [entryType, setEntryType] = useState<TournamentEntryType>('solo');
  const [seeding, setSeeding] = useState<TournamentSeeding>('random');

  // Eliminación
  const [bracketStyle, setBracketStyle] =
    useState<TournamentBracketStyle>('single');
  const [hasThirdPlace, setHasThirdPlace] = useState(false);
  const [grandFinalReset, setGrandFinalReset] = useState(true);

  // Liga
  const [leagueLegs, setLeagueLegs] = useState<1 | 2>(1);
  const [leagueAllowDraws, setLeagueAllowDraws] = useState(true);

  // Suizo
  const [swissMode, setSwissMode] = useState<SwissMode>('worlds');
  const [swissWinsAdv, setSwissWinsAdv] = useState(2);
  const [swissLossesElim, setSwissLossesElim] = useState(2);
  const [swissWorldsTouched, setSwissWorldsTouched] = useState(false);
  const [swissTotalRounds, setSwissTotalRounds] = useState(3);
  const [swissRoundsTouched, setSwissRoundsTouched] = useState(false);
  const [swissAllowDraws, setSwissAllowDraws] = useState(false);
  const [swissPlayoffSize, setSwissPlayoffSize] = useState<0 | 2 | 4 | 8>(0);
  const [swissThirdPlace, setSwissThirdPlace] = useState(false);

  // Mundial (Grupos + Playoffs)
  const [gkGroupCount, setGkGroupCount] = useState<1 | 2 | 4 | 8>(2);
  const [gkGroupCountTouched, setGkGroupCountTouched] = useState(false);
  const [gkQualifiersPerGroup, setGkQualifiersPerGroup] = useState(2);
  const [gkLegs, setGkLegs] = useState<1 | 2>(1);
  const [gkAllowDraws, setGkAllowDraws] = useState(true);
  const [gkPlayoffStyle, setGkPlayoffStyle] =
    useState<TournamentBracketStyle>('single');
  const [gkThirdPlace, setGkThirdPlace] = useState(false);
  const [gkGrandFinalReset, setGkGrandFinalReset] = useState(true);
  const [manualGroups, setManualGroups] = useState<string[][]>([]);
  const [manualGroupsTouched, setManualGroupsTouched] = useState(false);

  // Ranking único
  const [showScoreLabel, setShowScoreLabel] = useState(true);
  const [scoreLabel, setScoreLabel] = useState('');
  const [rankingSort, setRankingSort] = useState<RankingSortDirection>('desc');

  // Serie por defecto (Eliminación, Mundial, Liga y Suizo)
  const [defaultBestOf, setDefaultBestOf] =
    useState<TournamentSeriesBestOf>(1);

  // Metadata común
  const [playedAt, setPlayedAt] = useState(getTodayLocalISO());
  const [eventId, setEventId] = useState('');
  const [note, setNote] = useState('');

  // Solo entrants
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [soloGuests, setSoloGuests] = useState<string[]>([]);
  const [soloGuestInput, setSoloGuestInput] = useState('');

  // Team entrants
  const [teams, setTeams] = useState<TeamEntrantDraft[]>([]);

  // Manual round 1 pairs & quick champion
  const [manualPairs, setManualPairs] = useState<ManualPair[]>([]);
  const [manualTouched, setManualTouched] = useState(false);
  const [championEntrantId, setChampionEntrantId] = useState('');

  const [initialDefaults, setInitialDefaults] = useState<{
    activeIds: string[];
    playedAt: string;
    eventId: string;
  }>({ activeIds: [], playedAt: getTodayLocalISO(), eventId: '' });

  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;

    const activeIds = members
      .filter((m) => m.status === 'active')
      .map((m) => m.id);
    const validDefaultEvent =
      defaultEventId && orderedEvents.some((ev) => ev.id === defaultEventId)
        ? defaultEventId
        : '';
    const today = getTodayLocalISO();
    const n = activeIds.length;
    const defaultWorldsK = n >= 12 ? 3 : 2;
    const defaultFixedRounds = Math.min(
      10,
      Math.max(2, Math.min(Math.max(2, n - 1), Math.ceil(Math.log2(Math.max(4, n)))))
    );

    setMode('bracket');
    setName('');
    setGameName('');
    setEntryType('solo');
    setSeeding('random');
    setBracketStyle('single');
    setHasThirdPlace(false);
    setGrandFinalReset(true);
    setLeagueLegs(1);
    setLeagueAllowDraws(true);
    setSwissMode('worlds');
    setSwissWinsAdv(defaultWorldsK);
    setSwissLossesElim(defaultWorldsK);
    setSwissWorldsTouched(false);
    setSwissTotalRounds(defaultFixedRounds);
    setSwissRoundsTouched(false);
    setSwissAllowDraws(false);
    setSwissPlayoffSize(0);
    setSwissThirdPlace(false);
    setGkGroupCount(n >= 8 ? 2 : 1);
    setGkGroupCountTouched(false);
    setGkQualifiersPerGroup(2);
    setGkLegs(1);
    setGkAllowDraws(true);
    setGkPlayoffStyle('single');
    setGkThirdPlace(false);
    setGkGrandFinalReset(true);
    setManualGroups([]);
    setManualGroupsTouched(false);
    setShowScoreLabel(true);
    setScoreLabel('');
    setRankingSort('desc');
    setDefaultBestOf(1);
    setPlayedAt(today);
    setEventId(validDefaultEvent);
    setNote('');
    setShowArchived(false);
    setSelectedMemberIds(activeIds);
    setSoloGuests([]);
    setSoloGuestInput('');
    setTeams([
      { id: 'e1', label: '', players: [], guestInput: '' },
      { id: 'e2', label: '', players: [], guestInput: '' },
    ]);
    setManualPairs([]);
    setManualTouched(false);
    setChampionEntrantId('');
    setInitialDefaults({
      activeIds,
      playedAt: today,
      eventId: validDefaultEvent,
    });
    setConfirmDiscardOpen(false);
    setError(null);

    const raf = requestAnimationFrame(() => {
      nameInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, members, defaultEventId, orderedEvents]);

  const builtEntrants = useMemo(() => {
    if (entryType === 'solo') {
      const list: {
        id: string;
        displayLabel: string;
        label: string | null;
        players: GameMatchPlayer[];
      }[] = [];
      let idx = 1;
      for (const id of selectedMemberIds) {
        const m = memberById.get(id);
        if (!m) continue;
        list.push({
          id: `e${idx++}`,
          displayLabel: m.display_name,
          label: null,
          players: [{ member_id: m.id, display_name: m.display_name }],
        });
      }
      for (const guest of soloGuests) {
        list.push({
          id: `e${idx++}`,
          displayLabel: guest,
          label: null,
          players: [{ member_id: null, display_name: guest }],
        });
      }
      return list;
    }

    return teams
      .filter((t) => t.players.length > 0)
      .map((t, index) => {
        const trimmedLabel = t.label.trim() || null;
        const fallback = t.players.map((p) => p.display_name).join(' y ');
        return {
          id: t.id || `e${index + 1}`,
          displayLabel: trimmedLabel || fallback,
          label: trimmedLabel,
          players: t.players,
        };
      });
  }, [entryType, selectedMemberIds, soloGuests, memberById, teams]);

  // Detectar jugadores repetidos en 2+ equipos distintos (solo advertencia visual)
  const teamDuplicateInfo = useMemo(() => {
    const counts = new Map<string, { displayName: string; count: number }>();
    if (entryType !== 'team') {
      return {
        counts,
        repeated: [] as { key: string; displayName: string; count: number }[],
      };
    }

    for (const team of teams) {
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
      .map(([key, v]) => ({ key, displayName: v.displayName, count: v.count }));

    return { counts, repeated };
  }, [entryType, teams]);

  const entrantCount = builtEntrants.length;
  const bracketSize = useMemo(
    () => calculateBracketSize(Math.max(2, entrantCount)),
    [entrantCount]
  );
  const round1MatchCount =
    mode === 'swiss' ? Math.ceil(entrantCount / 2) : bracketSize / 2;

  const maxFixedSwissRounds = Math.min(10, Math.max(2, entrantCount - 1));

  // Ajustar defaults inteligentes de Suizo cuando cambia la cantidad de participantes
  useEffect(() => {
    if (mode !== 'swiss') return;
    if (!swissWorldsTouched) {
      const k = entrantCount >= 12 ? 3 : 2;
      setSwissWinsAdv(k);
      setSwissLossesElim(k);
    }
    if (!swissRoundsTouched) {
      const suggested = Math.min(
        maxFixedSwissRounds,
        Math.max(2, Math.ceil(Math.log2(Math.max(4, entrantCount))))
      );
      setSwissTotalRounds(suggested);
    } else if (swissTotalRounds > maxFixedSwissRounds) {
      setSwissTotalRounds(maxFixedSwissRounds);
    }
    if (swissPlayoffSize > entrantCount) {
      setSwissPlayoffSize(0);
      setSwissThirdPlace(false);
    }
  }, [
    mode,
    entrantCount,
    swissWorldsTouched,
    swissRoundsTouched,
    maxFixedSwissRounds,
    swissTotalRounds,
    swissPlayoffSize,
  ]);

  // Ajustar defaults y opciones válidas de Mundial según cantidad de participantes
  const validGkGroupCounts = useMemo(
    () =>
      GROUP_COUNTS.filter(
        (g) => getValidQualifiersForGroupCount(entrantCount, g).length > 0
      ),
    [entrantCount]
  );

  const validGkQualifiers = useMemo(
    () => getValidQualifiersForGroupCount(entrantCount, gkGroupCount),
    [entrantCount, gkGroupCount]
  );

  const gkPlayoffSize = gkGroupCount * gkQualifiersPerGroup;
  const gkBracketSize = calculateBracketSize(Math.max(2, gkPlayoffSize));
  const gkDirectPasses = Math.max(0, gkBracketSize - gkPlayoffSize);
  const gkDirectPassTargetLabel = getRoundLabel(
    2,
    Math.max(2, Math.round(Math.log2(gkBracketSize)))
  );
  const gkMaxGroupSize = Math.ceil(entrantCount / Math.max(1, gkGroupCount));
  const gkCanPlayTwoLegs =
    (gkMaxGroupSize % 2 === 1 ? gkMaxGroupSize : gkMaxGroupSize - 1) * 2 <= 40;

  useEffect(() => {
    if (mode !== 'groups_knockout') return;
    if (validGkGroupCounts.length === 0) return;

    let nextG = gkGroupCount;
    if (!gkGroupCountTouched) {
      const suggested: 1 | 2 | 4 | 8 =
        entrantCount >= 16 ? 4 : entrantCount >= 6 ? 2 : 1;
      if (validGkGroupCounts.includes(suggested)) {
        nextG = suggested;
      } else {
        nextG = validGkGroupCounts[0];
      }
      if (nextG !== gkGroupCount) {
        setGkGroupCount(nextG);
      }
    } else if (!validGkGroupCounts.includes(gkGroupCount)) {
      nextG = validGkGroupCounts[validGkGroupCounts.length - 1];
      setGkGroupCount(nextG);
    }

    const qOptions = getValidQualifiersForGroupCount(entrantCount, nextG);
    if (qOptions.length > 0 && !qOptions.includes(gkQualifiersPerGroup)) {
      const preferred = qOptions.includes(2) ? 2 : qOptions[0];
      setGkQualifiersPerGroup(preferred);
    }
  }, [
    mode,
    entrantCount,
    validGkGroupCounts,
    gkGroupCount,
    gkGroupCountTouched,
    gkQualifiersPerGroup,
  ]);

  useEffect(() => {
    if (mode !== 'groups_knockout') return;
    if (gkPlayoffSize < 4) {
      if (gkPlayoffStyle === 'double') setGkPlayoffStyle('single');
      if (gkThirdPlace) setGkThirdPlace(false);
    }
    if (!gkCanPlayTwoLegs && gkLegs === 2) {
      setGkLegs(1);
    }
  }, [
    mode,
    gkPlayoffSize,
    gkPlayoffStyle,
    gkThirdPlace,
    gkCanPlayTwoLegs,
    gkLegs,
  ]);

  // Sincronizar manualGroups en Mundial
  useEffect(() => {
    if (mode !== 'groups_knockout' || seeding !== 'manual') return;
    if (entrantCount < 4 || entrantCount > 32) {
      setManualGroups([]);
      return;
    }
    const ids = builtEntrants.map((e) => e.id);
    const validSet = new Set(ids);

    setManualGroups((prev) => {
      const sameGroupCount = prev.length === gkGroupCount;
      const flatPrev = prev.flat();
      const allValid =
        sameGroupCount &&
        flatPrev.length === ids.length &&
        new Set(flatPrev).size === ids.length &&
        flatPrev.every((id) => validSet.has(id));
      if (allValid && manualGroupsTouched) return prev;
      if (allValid) return prev;
      return buildBalancedGroupAssignments(ids, gkGroupCount);
    });
  }, [
    mode,
    seeding,
    builtEntrants,
    entrantCount,
    gkGroupCount,
    manualGroupsTouched,
  ]);

  // Apagar 3° puesto automáticamente si baja a < 4 participantes
  useEffect(() => {
    if (hasThirdPlace && entrantCount < 4) {
      setHasThirdPlace(false);
    }
  }, [hasThirdPlace, entrantCount]);

  // Sincronizar manualPairs para Eliminación y Suizo
  useEffect(() => {
    if ((mode !== 'bracket' && mode !== 'swiss') || seeding !== 'manual') return;
    const minNeeded = mode === 'swiss' ? 4 : 2;
    if (entrantCount < minNeeded || entrantCount > 16) {
      setManualPairs([]);
      return;
    }

    const ids = builtEntrants.map((e) => e.id);
    const validSet = new Set(ids);

    setManualPairs((prev) => {
      const sameLength = prev.length === round1MatchCount;
      const allValid =
        sameLength &&
        (() => {
          const used = new Set<string>();
          for (const p of prev) {
            if (p.a) {
              if (!validSet.has(p.a) || used.has(p.a)) return false;
              used.add(p.a);
            }
            if (p.b) {
              if (!validSet.has(p.b) || used.has(p.b)) return false;
              used.add(p.b);
            }
          }
          return used.size > 0;
        })();

      if (allValid && manualTouched) return prev;

      const fullyValid =
        allValid &&
        prev.every((p) => Boolean(p.a || p.b)) &&
        (() => {
          const used = new Set<string>();
          for (const p of prev) {
            if (p.a) used.add(p.a);
            if (p.b) used.add(p.b);
          }
          return used.size === ids.length;
        })();

      if (fullyValid) return prev;

      return mode === 'swiss'
        ? buildInitialSwissPairs(ids)
        : buildInitialBracketPairs(ids, bracketSize);
    });
  }, [
    mode,
    seeding,
    builtEntrants,
    entrantCount,
    bracketSize,
    round1MatchCount,
    manualTouched,
  ]);

  // Mantener championEntrantId válido en modo quick
  useEffect(() => {
    if (mode !== 'quick') return;
    if (builtEntrants.length === 0) {
      setChampionEntrantId('');
      return;
    }
    if (!builtEntrants.some((e) => e.id === championEntrantId)) {
      setChampionEntrantId(builtEntrants[0].id);
    }
  }, [mode, builtEntrants, championEntrantId]);

  const isDirty = useMemo(() => {
    if (name.trim().length > 0) return true;
    if (gameName.trim().length > 0) return true;
    if (note.trim().length > 0) return true;
    if (soloGuestInput.trim().length > 0) return true;
    if (soloGuests.length > 0) return true;
    if (mode !== 'bracket') return true;
    if (entryType !== 'solo') return true;
    if (seeding !== 'random') return true;
    if (bracketStyle !== 'single') return true;
    if (hasThirdPlace) return true;
    if (!grandFinalReset) return true;
    if (!showScoreLabel || scoreLabel.trim().length > 0 || rankingSort !== 'desc') return true;
    if (defaultBestOf !== 1) return true;
    if (playedAt !== initialDefaults.playedAt) return true;
    if (eventId !== initialDefaults.eventId) return true;
    if (manualTouched || manualGroupsTouched) return true;

    const sameMembers =
      selectedMemberIds.length === initialDefaults.activeIds.length &&
      selectedMemberIds.every((id, i) => id === initialDefaults.activeIds[i]);
    if (!sameMembers) return true;

    const teamsModified =
      teams.length !== 2 ||
      teams.some(
        (t) =>
          t.label.trim().length > 0 ||
          t.players.length > 0 ||
          t.guestInput.trim().length > 0
      );
    if (teamsModified) return true;

    return false;
  }, [
    name,
    gameName,
    note,
    soloGuestInput,
    soloGuests,
    mode,
    entryType,
    seeding,
    bracketStyle,
    hasThirdPlace,
    grandFinalReset,
    showScoreLabel,
    scoreLabel,
    rankingSort,
    defaultBestOf,
    playedAt,
    eventId,
    manualTouched,
    manualGroupsTouched,
    selectedMemberIds,
    initialDefaults,
    teams,
  ]);

  const requestClose = useCallback(() => {
    if (submitting) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    onClose();
  }, [submitting, isDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || submitting) return;
      e.preventDefault();
      if (confirmDiscardOpen) {
        setConfirmDiscardOpen(false);
      } else {
        requestClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, confirmDiscardOpen, requestClose]);

  const manualValidationIssue = useMemo(() => {
    if ((mode !== 'bracket' && mode !== 'swiss') || seeding !== 'manual') {
      return null;
    }
    const minNeeded = mode === 'swiss' ? 4 : 2;
    if (entrantCount < minNeeded || entrantCount > 16) {
      return null;
    }
    const seen = new Set<string>();
    let singleEmpty = 0;
    for (const pair of manualPairs) {
      if (!pair.a && !pair.b) {
        return 'Un cruce no puede quedar sin participantes de los dos lados.';
      }
      if (!pair.a || !pair.b) singleEmpty += 1;
      if (pair.a) seen.add(pair.a);
      if (pair.b) seen.add(pair.b);
    }
    const missing = entrantCount - seen.size;
    if (missing > 0) {
      return missing === 1
        ? 'Falta ubicar 1 participante en Ronda 1.'
        : `Faltan ubicar ${missing} participantes en Ronda 1.`;
    }
    if (mode === 'swiss') {
      if (entrantCount % 2 === 0 && singleEmpty > 0) {
        return 'Con cantidad par todos los cruces deben tener dos lados.';
      }
      if (entrantCount % 2 === 1 && singleEmpty !== 1) {
        return 'Debe quedar exactamente un pase libre.';
      }
    }
    return null;
  }, [mode, seeding, entrantCount, manualPairs]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  function toggleSoloMember(memberId: string) {
    setError(null);
    setSelectedMemberIds((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId]
    );
  }

  function handleAddSoloGuest() {
    setError(null);
    const cleaned = soloGuestInput.trim();
    if (!cleaned) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }
    const norm = normalizeGameKey(cleaned);
    if (soloGuests.some((g) => normalizeGameKey(g) === norm)) {
      setError('Ese invitado ya está agregado.');
      return;
    }
    setSoloGuests((prev) => [...prev, cleaned]);
    setSoloGuestInput('');
  }

  function handleAddTeam() {
    const limit =
      mode === 'quick' || mode === 'ranking' || mode === 'groups_knockout'
        ? 32
        : 16;
    if (teams.length >= limit) return;
    setTeams((prev) => [
      ...prev,
      {
        id: `e${Date.now()}_${prev.length + 1}`,
        label: '',
        players: [],
        guestInput: '',
      },
    ]);
  }

  function handleRemoveTeam(teamId: string) {
    const minTeams = mode === 'quick' ? 1 : 2;
    if (teams.length <= minTeams) return;
    setTeams((prev) => prev.filter((t) => t.id !== teamId));
  }

  function handleToggleMemberInTeam(teamId: string, member: Member) {
    setError(null);
    setTeams((prev) =>
      prev.map((team) => {
        if (team.id !== teamId) return team;
        const alreadyInTarget = team.players.some(
          (p) => p.member_id === member.id
        );
        if (alreadyInTarget) {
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
    const target = teams.find((t) => t.id === teamId);
    const cleaned = target?.guestInput.trim() ?? '';
    if (!cleaned) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }
    const norm = normalizeGameKey(cleaned);
    const existsInSameTeam = Boolean(
      target?.players.some(
        (p) =>
          p.member_id === null && normalizeGameKey(p.display_name) === norm
      )
    );
    if (existsInSameTeam) {
      setError('Ese invitado ya está en este equipo.');
      return;
    }
    setTeams((prev) =>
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
    setTeams((prev) =>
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

  function handleManualGroupSlotChange(
    groupIdx: number,
    slotIdx: number,
    newEntrantId: string
  ) {
    setError(null);
    setManualGroupsTouched(true);
    setManualGroups((prev) => {
      const oldEntrantId = prev[groupIdx]?.[slotIdx] ?? '';
      if (!newEntrantId || oldEntrantId === newEntrantId) return prev;
      const next = prev.map((g) => [...g]);
      for (let gi = 0; gi < next.length; gi++) {
        for (let si = 0; si < next[gi].length; si++) {
          if (
            !(gi === groupIdx && si === slotIdx) &&
            next[gi][si] === newEntrantId
          ) {
            next[gi][si] = oldEntrantId;
            break;
          }
        }
      }
      next[groupIdx][slotIdx] = newEntrantId;
      return next;
    });
  }

  function handleManualSlotChange(
    pairIndex: number,
    side: 'a' | 'b',
    newValue: string
  ) {
    setError(null);
    setManualTouched(true);
    setManualPairs((prev) => {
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

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedName = name.trim();
    const trimmedGame = gameName.trim();

    if (!trimmedName) {
      setError('Escribe un nombre para el torneo.');
      return;
    }
    if (!trimmedGame) {
      setError('Escribe el nombre del juego.');
      return;
    }

    if (mode === 'bracket') {
      if (bracketStyle === 'double') {
        if (entrantCount < 4 || entrantCount > 16) {
          setError('La doble eliminación requiere entre 4 y 16 participantes.');
          return;
        }
      } else {
        if (entrantCount < 2 || entrantCount > 16) {
          setError('Un torneo con llave requiere entre 2 y 16 participantes.');
          return;
        }
        if (hasThirdPlace && entrantCount < 4) {
          setError(
            'El partido por el 3° puesto requiere al menos 4 participantes.'
          );
          return;
        }
      }
    } else if (mode === 'league') {
      if (entrantCount < 3 || entrantCount > 16) {
        setError('Una liga requiere entre 3 y 16 participantes.');
        return;
      }
    } else if (mode === 'swiss') {
      if (entrantCount < 4 || entrantCount > 16) {
        setError('Un torneo suizo requiere entre 4 y 16 participantes.');
        return;
      }
    } else if (mode === 'groups_knockout') {
      if (entrantCount < 4 || entrantCount > 32) {
        setError('Un Mundial requiere entre 4 y 32 participantes.');
        return;
      }
      if (!validGkQualifiers.includes(gkQualifiersPerGroup)) {
        setError('Revisá la cantidad de grupos y clasificados a playoffs.');
        return;
      }
    } else if (mode === 'ranking') {
      if (entrantCount < 2 || entrantCount > 32) {
        setError('Un ranking único requiere entre 2 y 32 participantes.');
        return;
      }
    } else {
      if (entrantCount < 1 || entrantCount > 32) {
        setError('Agrega al menos 1 participante para elegir al campeón.');
        return;
      }
      if (!championEntrantId) {
        setError('Elige quién salió campeón.');
        return;
      }
    }

    let pairsPayload: { a: string | null; b: string | null }[] | null = null;
    if ((mode === 'bracket' || mode === 'swiss') && seeding === 'manual') {
      if (manualValidationIssue) {
        setError(manualValidationIssue);
        return;
      }
      pairsPayload = manualPairs.map((p) => ({
        a: p.a || null,
        b: p.b || null,
      }));
    }

    let formatSettings: TournamentFormatSettings = {};
    if (mode === 'bracket') {
      formatSettings = {
        default_best_of: defaultBestOf,
      };
    } else if (mode === 'league') {
      formatSettings = {
        legs: leagueLegs,
        allow_draws: leagueAllowDraws,
        default_best_of: defaultBestOf,
      };
    } else if (mode === 'swiss') {
      formatSettings =
        swissMode === 'worlds'
          ? {
              swiss_mode: 'worlds',
              wins_to_advance: swissWinsAdv,
              losses_to_eliminate: swissLossesElim,
              allow_draws: swissAllowDraws,
              playoff_size: swissPlayoffSize,
              has_third_place: swissPlayoffSize >= 4 && swissThirdPlace,
              default_best_of: defaultBestOf,
            }
          : {
              swiss_mode: 'fixed',
              total_rounds: swissTotalRounds,
              allow_draws: swissAllowDraws,
              playoff_size: swissPlayoffSize,
              has_third_place: swissPlayoffSize >= 4 && swissThirdPlace,
              default_best_of: defaultBestOf,
            };
    } else if (mode === 'groups_knockout') {
      const effStyle: TournamentBracketStyle =
        gkPlayoffSize >= 4 ? gkPlayoffStyle : 'single';
      formatSettings = {
        group_count: gkGroupCount,
        qualifiers_per_group: gkQualifiersPerGroup,
        playoff_size: gkPlayoffSize,
        legs: gkCanPlayTwoLegs ? gkLegs : 1,
        allow_draws: gkAllowDraws,
        playoff_bracket_style: effStyle,
        has_third_place:
          effStyle === 'single' && gkPlayoffSize >= 4 && gkThirdPlace,
        grand_final_reset: effStyle === 'double' && gkGrandFinalReset,
        default_best_of: defaultBestOf,
      };
    } else if (mode === 'ranking') {
      formatSettings = {
        show_score_label: showScoreLabel,
        score_label: showScoreLabel ? scoreLabel.trim() || null : null,
        ranking_sort: rankingSort,
      };
    }

    try {
      setSubmitting(true);
      setError(null);
      setConfirmDiscardOpen(false);

      await ensureAnonymousSession();

      const entrantsPayload = builtEntrants.map((ent) => ({
        id: ent.id,
        label: ent.label,
        players: ent.players,
      }));

      const effectiveBracketStyle: TournamentBracketStyle =
        mode === 'bracket' ? bracketStyle : 'single';
      const effectiveThirdPlace =
        mode === 'bracket' &&
        effectiveBracketStyle === 'single' &&
        entrantCount >= 4 &&
        hasThirdPlace;
      const effectiveGrandFinalReset =
        mode === 'bracket' &&
        effectiveBracketStyle === 'double' &&
        grandFinalReset;

      const groupAssignmentsPayload =
        mode === 'groups_knockout' &&
        seeding === 'manual' &&
        gkGroupCount > 1
          ? manualGroups
          : null;

      const { data, error: rpcError } = await supabase.rpc(
        'create_tournament',
        {
          p_group_id: groupId,
          p_name: trimmedName,
          p_game_name: trimmedGame,
          p_mode: mode,
          p_entry_type: entryType,
          p_entrants: entrantsPayload,
          p_played_at: playedAt || getTodayLocalISO(),
          p_seeding:
            mode === 'quick' || mode === 'ranking'
              ? 'manual'
              : mode === 'groups_knockout' && gkGroupCount <= 1
                ? 'random'
                : seeding,
          p_round1_pairs: pairsPayload,
          p_champion_entrant_id: mode === 'quick' ? championEntrantId : null,
          p_note: note.trim() || null,
          p_event_id: eventId || null,
          p_bracket_style: effectiveBracketStyle,
          p_has_third_place: effectiveThirdPlace,
          p_grand_final_reset: effectiveGrandFinalReset,
          p_format_settings: formatSettings,
          p_standings: null,
          p_group_assignments: groupAssignmentsPayload,
        }
      );

      if (rpcError) throw rpcError;

      await onCreated(data as Tournament);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo crear el torneo.'));
    } finally {
      setSubmitting(false);
    }
  }

  const canUseThirdPlace = entrantCount >= 4;
  const availablePlayoffOptions: (0 | 2 | 4 | 8)[] = (
    [0, 2, 4, 8] as const
  ).filter((size) => size === 0 || size <= Math.max(4, entrantCount));

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tournament-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          requestClose();
        }
      }}
    >
      <section
        ref={scrollContainerRef}
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2
            id="tournament-modal-title"
            className="font-display text-base font-bold text-text"
          >
            Nuevo torneo
          </h2>
          <button
            type="button"
            disabled={submitting}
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

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Selector de formato */}
          <div>
            <span className="mb-1.5 block text-xs text-text-muted">
              Formato
            </span>
            <div
              role="tablist"
              aria-label="Formato de torneo"
              className="flex flex-wrap gap-1.5"
            >
              {FORMAT_TABS.map((tab) => {
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setError(null);
                      setMode(tab.id);
                      setManualTouched(false);
                    }}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'border-accent-bright/70 bg-surface-elevated text-text'
                        : 'border-border/70 bg-bg/60 text-text-muted hover:text-text'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Nombre */}
          <div>
            <label
              htmlFor="tournament-name"
              className="mb-1 block text-xs text-text-muted"
            >
              Nombre
            </label>
            <input
              ref={nameInputRef}
              id="tournament-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Ej. Copa Invierno 2024"
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
            />
          </div>

          {/* Juego + chips rápidos */}
          <div>
            <label
              htmlFor="tournament-game"
              className="mb-1 block text-xs text-text-muted"
            >
              Juego
            </label>
            <input
              id="tournament-game"
              type="text"
              value={gameName}
              onChange={(e) => setGameName(e.target.value)}
              maxLength={60}
              placeholder="Ej. Truco, FIFA, Rocket League"
              className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
            />
            {gameSuggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {gameSuggestions.map((item) => {
                  const active =
                    normalizeGameKey(gameName) === item.key &&
                    gameName.trim().length > 0;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setGameName(item.name)}
                      className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                        active
                          ? 'border-accent-bright bg-accent/15 font-medium text-text'
                          : 'border-border bg-bg/60 text-text-muted hover:text-text'
                      }`}
                    >
                      {item.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Tipo: Individual | Equipos */}
          <div>
            <span className="mb-1.5 block text-xs text-text-muted">Tipo</span>
            <div
              role="tablist"
              aria-label="Tipo de participantes"
              className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={entryType === 'solo'}
                onClick={() => {
                  setError(null);
                  setEntryType('solo');
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  entryType === 'solo'
                    ? 'border-border bg-surface-elevated text-text'
                    : 'border-transparent text-text-muted hover:text-text'
                }`}
              >
                Individual
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={entryType === 'team'}
                onClick={() => {
                  setError(null);
                  setEntryType('team');
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  entryType === 'team'
                    ? 'border-border bg-surface-elevated text-text'
                    : 'border-transparent text-text-muted hover:text-text'
                }`}
              >
                Equipos
              </button>
            </div>
          </div>

          {/* Participantes */}
          {entryType === 'solo' ? (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs tabular-nums text-text-muted">
                  Participantes ({entrantCount})
                </span>
                {hasArchivedMembers && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((prev) => !prev)}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    {showArchived ? 'Ocultar archivados' : 'Ver archivados'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {visibleMembers.map((m) => {
                  const checked = selectedMemberIds.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => toggleSoloMember(m.id)}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition ${
                        checked
                          ? 'border-border bg-surface-elevated text-text'
                          : 'border-border/50 bg-bg/40 text-text-muted opacity-60'
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                          checked
                            ? 'border-accent-bright bg-accent/15 text-accent-bright'
                            : 'border-border bg-bg'
                        }`}
                      >
                        {checked ? '✓' : ''}
                      </span>
                      <MemberAvatar
                        name={m.display_name}
                        seed={m.id}
                        size="xs"
                        claimed={m.user_id !== null}
                      />
                      <span className="truncate">{m.display_name}</span>
                    </button>
                  );
                })}

                {soloGuests.map((guest) => (
                  <div
                    key={guest}
                    className="flex items-center justify-between gap-1.5 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MemberAvatar
                        name={guest}
                        seed={guest}
                        size="xs"
                        claimed={false}
                      />
                      <span className="truncate">{guest}</span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Quitar ${guest}`}
                      onClick={() =>
                        setSoloGuests((prev) =>
                          prev.filter((g) => g !== guest)
                        )
                      }
                      className="shrink-0 text-text-muted hover:text-text"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <div className="mt-2 flex gap-1.5">
                <input
                  type="text"
                  value={soloGuestInput}
                  onChange={(e) => setSoloGuestInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleAddSoloGuest();
                    }
                  }}
                  maxLength={50}
                  placeholder="+ Agregar invitado"
                  className="min-w-0 flex-1 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!soloGuestInput.trim()}
                  onClick={handleAddSoloGuest}
                  className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text disabled:opacity-40"
                >
                  Agregar
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs tabular-nums text-text-muted">
                  Equipos ({entrantCount})
                </span>
                {hasArchivedMembers && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((prev) => !prev)}
                    className="text-[11px] text-text-muted hover:text-text"
                  >
                    {showArchived ? 'Ocultar archivados' : 'Ver archivados'}
                  </button>
                )}
              </div>

              {teams.map((team, idx) => (
                <div
                  key={team.id}
                  className="space-y-2 rounded-xl border border-border bg-bg/60 p-3"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={team.label}
                      onChange={(e) =>
                        setTeams((prev) =>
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
                    {teams.length > (mode === 'quick' ? 1 : 2) && (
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
                        teamDuplicateInfo.counts.get(`m:${m.id}`)?.count ?? 0;
                      const isRepeated = inThis && repeatCount >= 2;

                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleToggleMemberInTeam(team.id, m)}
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
                        setTeams((prev) =>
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

              <button
                type="button"
                onClick={handleAddTeam}
                className="w-full rounded-xl border border-dashed border-border bg-bg/40 py-2 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
              >
                + Agregar equipo
              </button>
            </div>
          )}

          {/* Cruces / Ronda 1 (Eliminación y Suizo) */}
          {(mode === 'bracket' || mode === 'swiss') && (
            <div className="space-y-2.5">
              <span className="block text-xs text-text-muted">
                {mode === 'swiss' ? 'Ronda 1' : 'Cruces'}
              </span>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1">
                <button
                  type="button"
                  onClick={() => setSeeding('random')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    seeding === 'random'
                      ? 'border-border bg-surface-elevated text-text'
                      : 'border-transparent text-text-muted hover:text-text'
                  }`}
                >
                  Sortear cruces
                </button>
                <button
                  type="button"
                  onClick={() => setSeeding('manual')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    seeding === 'manual'
                      ? 'border-border bg-surface-elevated text-text'
                      : 'border-transparent text-text-muted hover:text-text'
                  }`}
                >
                  Ubicar a mano
                </button>
              </div>

              {seeding === 'manual' &&
                entrantCount >= (mode === 'swiss' ? 4 : 2) &&
                entrantCount <= 16 && (
                  <div className="space-y-2 rounded-xl border border-border bg-bg/60 p-3">
                    <p className="text-[11px] text-text-muted">
                      {mode === 'swiss'
                        ? `Ronda 1 · ${entrantCount} participantes`
                        : `Ronda 1 · Llave de ${bracketSize}`}
                    </p>
                    {manualPairs.map((pair, idx) => {
                      const isDirectPass = Boolean(pair.a) !== Boolean(pair.b);
                      return (
                        <div key={idx}>
                          <div className="flex items-center gap-1.5 text-xs">
                            <select
                              aria-label={`Cruce ${idx + 1} lado A`}
                              value={pair.a}
                              onChange={(e) =>
                                handleManualSlotChange(idx, 'a', e.target.value)
                              }
                              className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                            >
                              <option value="">
                                {mode === 'swiss'
                                  ? 'Libre (+1 victoria)'
                                  : 'Sin rival (pasa directo)'}
                              </option>
                              {builtEntrants.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {ent.displayLabel}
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
                                handleManualSlotChange(idx, 'b', e.target.value)
                              }
                              className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                            >
                              <option value="">
                                {mode === 'swiss'
                                  ? 'Libre (+1 victoria)'
                                  : 'Sin rival (pasa directo)'}
                              </option>
                              {builtEntrants.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {ent.displayLabel}
                                </option>
                              ))}
                            </select>
                          </div>
                          {isDirectPass && (
                            <p className="mt-1 text-[10px] text-text-muted">
                              {mode === 'swiss'
                                ? 'Arranca con +1 victoria (fecha libre).'
                                : 'Pasa directo a la siguiente ronda.'}
                            </p>
                          )}
                        </div>
                      );
                    })}
                    {manualValidationIssue && (
                      <p className="text-[11px] text-negative">
                        {manualValidationIssue}
                      </p>
                    )}
                  </div>
                )}
            </div>
          )}

          {/* Grupos iniciales (Mundial con > 1 grupo) */}
          {mode === 'groups_knockout' &&
            gkGroupCount > 1 &&
            entrantCount >= 4 &&
            entrantCount <= 32 && (
              <div className="space-y-2.5">
                <span className="block text-xs text-text-muted">
                  Grupos iniciales
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1">
                  <button
                    type="button"
                    onClick={() => setSeeding('random')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      seeding === 'random'
                        ? 'border-border bg-surface-elevated text-text'
                        : 'border-transparent text-text-muted hover:text-text'
                    }`}
                  >
                    Sortear
                  </button>
                  <button
                    type="button"
                    onClick={() => setSeeding('manual')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      seeding === 'manual'
                        ? 'border-border bg-surface-elevated text-text'
                        : 'border-transparent text-text-muted hover:text-text'
                    }`}
                  >
                    Armar a mano
                  </button>
                </div>

                {seeding === 'manual' && manualGroups.length === gkGroupCount && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {manualGroups.map((grp, gi) => (
                      <div
                        key={gi}
                        className="space-y-1.5 rounded-xl border border-border bg-bg/60 p-2.5"
                      >
                        <p className="text-[11px] font-semibold text-text-muted">
                          {getGroupLabel(gi, gkGroupCount)}
                        </p>
                        {grp.map((eid, si) => (
                          <select
                            key={`${gi}-${si}`}
                            aria-label={`${getGroupLabel(gi, gkGroupCount)} lugar ${si + 1}`}
                            value={eid}
                            onChange={(e) =>
                              handleManualGroupSlotChange(
                                gi,
                                si,
                                e.target.value
                              )
                            }
                            className="w-full rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                          >
                            {builtEntrants.map((ent) => (
                              <option key={ent.id} value={ent.id}>
                                {ent.displayLabel}
                              </option>
                            ))}
                          </select>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

          {/* Aclaración breve en Ranking */}
          {mode === 'ranking' && (
            <p className="text-xs text-text-muted">
              {showScoreLabel
                ? 'Cargás puntajes o tiempos y se ordena solo.'
                : 'Ordenás las posiciones desde la pantalla del torneo.'}
            </p>
          )}

          {/* Campeón (solo modo quick) */}
          {mode === 'quick' && builtEntrants.length > 0 && (
            <div>
              <label
                htmlFor="tournament-champion"
                className="mb-1 block text-xs text-text-muted"
              >
                Campeón
              </label>
              <select
                id="tournament-champion"
                value={championEntrantId}
                onChange={(e) => setChampionEntrantId(e.target.value)}
                className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text focus:border-accent-bright focus:outline-none"
              >
                {builtEntrants.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {ent.displayLabel}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Caja única agrupada de opciones de formato + Fecha, Evento y Nota */}
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
            {/* Opciones de Eliminación */}
            {mode === 'bracket' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <div>
                    <span className="block text-xs font-medium text-text">
                      Formato de llave
                    </span>
                    {bracketStyle === 'double' && entrantCount < 4 && (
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

                {bracketStyle === 'single' ? (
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
                ) : (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-text">
                        Reset en la Gran Final
                      </span>
                      <span className="block text-[10px] text-text-muted">
                        Si gana quien viene de perdedores, se juega desempate
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={grandFinalReset}
                      aria-label="Reset en la Gran Final"
                      onClick={() => setGrandFinalReset((prev) => !prev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                        grandFinalReset
                          ? 'border-accent bg-accent'
                          : 'border-border bg-surface-elevated'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                          grandFinalReset ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Opciones de Liga */}
            {mode === 'league' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">Vueltas</span>
                  <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setLeagueLegs(1)}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        leagueLegs === 1
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Solo ida
                    </button>
                    <button
                      type="button"
                      onClick={() => setLeagueLegs(2)}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        leagueLegs === 2
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Ida y vuelta
                    </button>
                  </div>
                </div>

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Permitir empates
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={leagueAllowDraws}
                    aria-label="Permitir empates"
                    onClick={() => setLeagueAllowDraws((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                      leagueAllowDraws
                        ? 'border-accent bg-accent'
                        : 'border-border bg-surface-elevated'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                        leagueAllowDraws ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">Fixture</span>
                  <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSeeding('random')}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        seeding === 'random'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Sortear orden
                    </button>
                    <button
                      type="button"
                      onClick={() => setSeeding('manual')}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        seeding === 'manual'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Orden manual
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Opciones de Suizo */}
            {mode === 'swiss' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Modalidad
                  </span>
                  <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setSwissMode('worlds');
                        setSwissAllowDraws(false);
                      }}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        swissMode === 'worlds'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Estilo Worlds
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSwissMode('fixed');
                        setSwissAllowDraws(true);
                      }}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        swissMode === 'fixed'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Rondas fijas
                    </button>
                  </div>
                </div>

                {swissMode === 'worlds' ? (
                  <>
                    <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                      <span className="text-xs font-medium text-text">
                        Victorias para clasificar
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={swissWinsAdv <= 2}
                          onClick={() => {
                            setSwissWorldsTouched(true);
                            setSwissWinsAdv((v) => Math.max(2, v - 1));
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-xs font-bold tabular-nums text-text">
                          {swissWinsAdv}
                        </span>
                        <button
                          type="button"
                          disabled={swissWinsAdv >= 4}
                          onClick={() => {
                            setSwissWorldsTouched(true);
                            setSwissWinsAdv((v) => Math.min(4, v + 1));
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                      <span className="text-xs font-medium text-text">
                        Derrotas para eliminar
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={swissLossesElim <= 2}
                          onClick={() => {
                            setSwissWorldsTouched(true);
                            setSwissLossesElim((v) => Math.max(2, v - 1));
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-xs font-bold tabular-nums text-text">
                          {swissLossesElim}
                        </span>
                        <button
                          type="button"
                          disabled={swissLossesElim >= 4}
                          onClick={() => {
                            setSwissWorldsTouched(true);
                            setSwissLossesElim((v) => Math.min(4, v + 1));
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                    <div>
                      <span className="block text-xs font-medium text-text">
                        Rondas
                      </span>
                      <span className="block text-[10px] tabular-nums text-text-muted">
                        2 a {maxFixedSwissRounds}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={swissTotalRounds <= 2}
                        onClick={() => {
                          setSwissRoundsTouched(true);
                          setSwissTotalRounds((v) => Math.max(2, v - 1));
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                      >
                        −
                      </button>
                      <span className="w-5 text-center text-xs font-bold tabular-nums text-text">
                        {swissTotalRounds}
                      </span>
                      <button
                        type="button"
                        disabled={swissTotalRounds >= maxFixedSwissRounds}
                        onClick={() => {
                          setSwissRoundsTouched(true);
                          setSwissTotalRounds((v) =>
                            Math.min(maxFixedSwissRounds, v + 1)
                          );
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface-elevated text-xs font-semibold text-text disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Permitir empates
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={swissAllowDraws}
                    aria-label="Permitir empates en suizo"
                    onClick={() => setSwissAllowDraws((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                      swissAllowDraws
                        ? 'border-accent bg-accent'
                        : 'border-border bg-surface-elevated'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                        swissAllowDraws ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <label
                    htmlFor="swiss-playoff-size"
                    className="shrink-0 text-xs font-medium text-text"
                  >
                    Playoffs al cerrar
                  </label>
                  <select
                    id="swiss-playoff-size"
                    value={swissPlayoffSize}
                    onChange={(e) => {
                      const next = Number(e.target.value) as 0 | 2 | 4 | 8;
                      setSwissPlayoffSize(next);
                      if (next < 4) setSwissThirdPlace(false);
                    }}
                    className="rounded-lg bg-transparent py-1 pr-1 pl-2 text-right text-xs font-medium text-text focus:outline-none"
                  >
                    {availablePlayoffOptions.map((opt) => (
                      <option
                        key={opt}
                        value={opt}
                        className="bg-surface text-text"
                      >
                        {opt === 0 ? 'Ninguno' : `Top ${opt}`}
                      </option>
                    ))}
                  </select>
                </div>

                {swissPlayoffSize >= 4 && (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                    <span className="text-xs font-medium text-text">
                      Partido por el 3° puesto
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={swissThirdPlace}
                      aria-label="Partido por el 3° puesto en playoffs"
                      onClick={() => setSwissThirdPlace((prev) => !prev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                        swissThirdPlace
                          ? 'border-accent bg-accent'
                          : 'border-border bg-surface-elevated'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                          swissThirdPlace ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Opciones de Mundial (Grupos + Playoffs) */}
            {mode === 'groups_knockout' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">Grupos</span>
                  <div
                    role="tablist"
                    aria-label="Cantidad de grupos"
                    className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]"
                  >
                    {GROUP_COUNTS.map((g) => {
                      const available = validGkGroupCounts.includes(g);
                      return (
                        <button
                          key={g}
                          type="button"
                          role="tab"
                          disabled={!available}
                          aria-selected={gkGroupCount === g}
                          onClick={() => {
                            setError(null);
                            setGkGroupCountTouched(true);
                            setGkGroupCount(g);
                            setManualGroupsTouched(false);
                          }}
                          className={`rounded-md px-2.5 py-1 font-semibold tabular-nums transition disabled:cursor-not-allowed disabled:opacity-35 ${
                            gkGroupCount === g
                              ? 'bg-surface-elevated text-text'
                              : 'text-text-muted hover:text-text'
                          }`}
                        >
                          {g}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {validGkQualifiers.length > 0 && (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-text">
                        Clasifican por grupo
                      </span>
                      <span className="block text-[10px] tabular-nums text-text-muted">
                        {gkGroupCount === 1
                          ? `1 grupo → pasan ${gkPlayoffSize}`
                          : `${gkGroupCount} grupos → pasan ${gkPlayoffSize}`}
                        {gkDirectPasses > 0
                          ? ` (${gkDirectPasses} ${
                              gkDirectPasses === 1 ? 'pasa' : 'pasan'
                            } directo a ${gkDirectPassTargetLabel})`
                          : ''}
                      </span>
                    </div>
                    {validGkQualifiers.length <= 5 ? (
                      <div className="inline-flex shrink-0 rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                        {validGkQualifiers.map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => setGkQualifiersPerGroup(q)}
                            className={`rounded-md px-2.5 py-1 font-semibold tabular-nums transition ${
                              gkQualifiersPerGroup === q
                                ? 'bg-surface-elevated text-text'
                                : 'text-text-muted hover:text-text'
                            }`}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <select
                        aria-label="Clasifican por grupo"
                        value={gkQualifiersPerGroup}
                        onChange={(e) =>
                          setGkQualifiersPerGroup(Number(e.target.value))
                        }
                        className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-semibold tabular-nums text-text focus:border-accent-bright focus:outline-none"
                      >
                        {validGkQualifiers.map((q) => (
                          <option key={q} value={q} className="bg-surface text-text">
                            {q}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">Vueltas</span>
                  <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setGkLegs(1)}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        gkLegs === 1
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Solo ida
                    </button>
                    <button
                      type="button"
                      disabled={!gkCanPlayTwoLegs}
                      onClick={() => setGkLegs(2)}
                      className={`rounded-md px-2.5 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                        gkLegs === 2
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Ida y vuelta
                    </button>
                  </div>
                </div>

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Permitir empates
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={gkAllowDraws}
                    aria-label="Permitir empates en grupos"
                    onClick={() => setGkAllowDraws((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                      gkAllowDraws
                        ? 'border-accent bg-accent'
                        : 'border-border bg-surface-elevated'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                        gkAllowDraws ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Playoffs
                  </span>
                  <div
                    role="tablist"
                    aria-label="Formato de playoffs"
                    className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={gkPlayoffStyle === 'single'}
                      onClick={() => setGkPlayoffStyle('single')}
                      className={`rounded-md px-2.5 py-1 font-semibold transition ${
                        gkPlayoffStyle === 'single'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Simple
                    </button>
                    <button
                      type="button"
                      role="tab"
                      disabled={gkPlayoffSize < 4}
                      aria-selected={gkPlayoffStyle === 'double'}
                      onClick={() => {
                        setGkPlayoffStyle('double');
                        setGkThirdPlace(false);
                      }}
                      className={`rounded-md px-2.5 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                        gkPlayoffStyle === 'double'
                          ? 'bg-surface-elevated text-text'
                          : 'text-text-muted hover:text-text'
                      }`}
                    >
                      Doble
                    </button>
                  </div>
                </div>

                {gkPlayoffStyle === 'single' && gkPlayoffSize >= 4 && (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                    <span className="text-xs font-medium text-text">
                      Partido por el 3° puesto
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={gkThirdPlace}
                      aria-label="Partido por el 3° puesto en playoffs"
                      onClick={() => setGkThirdPlace((prev) => !prev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                        gkThirdPlace
                          ? 'border-accent bg-accent'
                          : 'border-border bg-surface-elevated'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                          gkThirdPlace ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                )}

                {gkPlayoffStyle === 'double' && gkPlayoffSize >= 4 && (
                  <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-text">
                        Reset en la Gran Final
                      </span>
                      <span className="block text-[10px] text-text-muted">
                        Desempate si gana quien viene de perdedores
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={gkGrandFinalReset}
                      aria-label="Reset en la Gran Final"
                      onClick={() => setGkGrandFinalReset((prev) => !prev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                        gkGrandFinalReset
                          ? 'border-accent bg-accent'
                          : 'border-border bg-surface-elevated'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                          gkGrandFinalReset ? 'translate-x-5' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Opciones de Ranking único */}
            {mode === 'ranking' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <span className="text-xs font-medium text-text">
                    Ordenar por puntaje/tiempo
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showScoreLabel}
                    aria-label="Ordenar por puntaje o tiempo"
                    onClick={() => setShowScoreLabel((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${
                      showScoreLabel
                        ? 'border-accent bg-accent'
                        : 'border-border bg-surface-elevated'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-text transition-transform ${
                        showScoreLabel ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {showScoreLabel && (
                  <>
                    <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                      <span className="text-xs font-medium text-text">
                        Criterio
                      </span>
                      <div
                        role="tablist"
                        aria-label="Criterio de ganador"
                        className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={rankingSort === 'desc'}
                          onClick={() => setRankingSort('desc')}
                          className={`rounded-md px-2.5 py-1 font-semibold transition ${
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
                          onClick={() => setRankingSort('asc')}
                          className={`rounded-md px-2.5 py-1 font-semibold transition ${
                            rankingSort === 'asc'
                              ? 'bg-surface-elevated text-text'
                              : 'text-text-muted hover:text-text'
                          }`}
                        >
                          Menor gana
                        </button>
                      </div>
                    </div>

                    <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
                      <label
                        htmlFor="ranking-score-label"
                        className="shrink-0 text-xs font-medium text-text"
                      >
                        Etiqueta
                      </label>
                      <input
                        id="ranking-score-label"
                        type="text"
                        value={scoreLabel}
                        onChange={(e) => setScoreLabel(e.target.value)}
                        maxLength={24}
                        placeholder="Ej. Pts, Tiempo, Fichas"
                        className="min-w-0 flex-1 bg-transparent py-1 text-right text-xs text-text placeholder:text-text-muted/60 focus:outline-none"
                      />
                    </div>
                  </>
                )}
              </>
            )}

            {/* Serie por defecto (Eliminación, Mundial, Liga y Suizo) */}
            {(mode === 'bracket' ||
              mode === 'groups_knockout' ||
              mode === 'league' ||
              mode === 'swiss') && (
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
            )}

            {/* Metadata común: Fecha, Evento, Nota */}
            <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
              <label
                htmlFor="tournament-played-at"
                className="shrink-0 text-xs font-medium text-text"
              >
                Fecha
              </label>
              <input
                id="tournament-played-at"
                type="date"
                value={playedAt}
                onChange={(e) => setPlayedAt(e.target.value)}
                className="rounded-lg bg-transparent py-1 text-right text-xs text-text focus:outline-none"
              />
            </div>

            {!eventsUnavailable &&
              (orderedEvents.length > 0 || Boolean(eventId)) && (
                <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
                  <label
                    htmlFor="tournament-event"
                    className="shrink-0 text-xs font-medium text-text"
                  >
                    Evento
                  </label>
                  <select
                    id="tournament-event"
                    value={eventId}
                    onChange={(e) => setEventId(e.target.value)}
                    className={`min-w-0 max-w-[65%] truncate rounded-lg bg-transparent py-1 pr-1 pl-2 text-right text-xs focus:outline-none ${
                      eventId ? 'font-medium text-text' : 'text-text-muted'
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
                htmlFor="tournament-note"
                className="shrink-0 text-xs font-medium text-text"
              >
                Nota
              </label>
              <input
                id="tournament-note"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder="Ej. Al mejor de 3"
                className="min-w-0 flex-1 bg-transparent py-1 text-right text-xs text-text placeholder:text-text-muted/60 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting
              ? 'Creando...'
              : mode === 'quick'
                ? 'Guardar campeón'
                : 'Crear torneo'}
          </button>
        </form>
      </section>
    </div>,
    document.body
  );
}
