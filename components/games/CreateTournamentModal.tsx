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
  Tournament,
  TournamentBracketStyle,
  TournamentEntryType,
  TournamentMode,
  TournamentSeeding,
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

function buildInitialManualPairs(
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
  const [bracketStyle, setBracketStyle] =
    useState<TournamentBracketStyle>('single');
  const [hasThirdPlace, setHasThirdPlace] = useState(false);
  const [grandFinalReset, setGrandFinalReset] = useState(true);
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

  // Snapshot inicial para detectar isDirty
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

    setMode('bracket');
    setName('');
    setGameName('');
    setEntryType('solo');
    setSeeding('random');
    setBracketStyle('single');
    setHasThirdPlace(false);
    setGrandFinalReset(true);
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
      return { counts, repeated: [] as { key: string; displayName: string; count: number }[] };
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

  const bracketSize = useMemo(
    () => calculateBracketSize(Math.max(2, builtEntrants.length)),
    [builtEntrants.length]
  );
  const round1MatchCount = bracketSize / 2;

  // Apagar 3° puesto automáticamente si baja a < 4 participantes
  useEffect(() => {
    if (hasThirdPlace && builtEntrants.length < 4) {
      setHasThirdPlace(false);
    }
  }, [hasThirdPlace, builtEntrants.length]);

  // Sincronizar manualPairs cuando cambia la cantidad o los entrants en modo manual
  useEffect(() => {
    if (mode !== 'bracket' || seeding !== 'manual') return;
    if (builtEntrants.length < 2 || builtEntrants.length > 16) {
      setManualPairs([]);
      return;
    }

    const ids = builtEntrants.map((e) => e.id);
    const validSet = new Set(ids);

    setManualPairs((prev) => {
      const sameLength = prev.length === round1MatchCount;
      const allValidAndComplete =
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
          // Mantener el estado del usuario aunque haya dejado un BYE vs BYE o un faltante
          // siempre que todos los IDs presentes sigan existiendo en builtEntrants
          return used.size > 0;
        })();

      if (allValidAndComplete && manualTouched) return prev;

      const fullyValid =
        allValidAndComplete &&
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

      return buildInitialManualPairs(ids, bracketSize);
    });
  }, [
    mode,
    seeding,
    builtEntrants,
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
    if (playedAt !== initialDefaults.playedAt) return true;
    if (eventId !== initialDefaults.eventId) return true;
    if (manualTouched) return true;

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
    playedAt,
    eventId,
    manualTouched,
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
    if (
      mode !== 'bracket' ||
      seeding !== 'manual' ||
      builtEntrants.length < 2 ||
      builtEntrants.length > 16
    ) {
      return null;
    }
    const seen = new Set<string>();
    for (const pair of manualPairs) {
      if (!pair.a && !pair.b) {
        return 'Un cruce no puede quedar sin participantes de los dos lados.';
      }
      if (pair.a) seen.add(pair.a);
      if (pair.b) seen.add(pair.b);
    }
    const missing = builtEntrants.length - seen.size;
    if (missing > 0) {
      return missing === 1
        ? 'Falta ubicar 1 participante en Ronda 1.'
        : `Faltan ubicar ${missing} participantes en Ronda 1.`;
    }
    return null;
  }, [mode, seeding, builtEntrants, manualPairs]);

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
    const limit = mode === 'bracket' ? 16 : 32;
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
        // Si newValue ya estaba ubicado en otro slot, intercambiar con oldValue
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
        if (builtEntrants.length < 4 || builtEntrants.length > 16) {
          setError(
            'La doble eliminación requiere entre 4 y 16 participantes.'
          );
          return;
        }
      } else {
        if (builtEntrants.length < 2 || builtEntrants.length > 16) {
          setError('Un torneo con llave requiere entre 2 y 16 participantes.');
          return;
        }
        if (hasThirdPlace && builtEntrants.length < 4) {
          setError(
            'El partido por el 3° puesto requiere al menos 4 participantes.'
          );
          return;
        }
      }
    } else {
      if (builtEntrants.length < 1 || builtEntrants.length > 32) {
        setError('Agrega al menos 1 participante para elegir al campeón.');
        return;
      }
      if (!championEntrantId) {
        setError('Elige quién salió campeón.');
        return;
      }
    }

    let pairsPayload: { a: string | null; b: string | null }[] | null = null;
    if (mode === 'bracket' && seeding === 'manual') {
      const seen = new Set<string>();
      for (const pair of manualPairs) {
        const a = pair.a || null;
        const b = pair.b || null;
        if (!a && !b) {
          setError(
            'Un cruce no puede quedar sin participantes de los dos lados.'
          );
          return;
        }
        if (a) {
          if (seen.has(a)) {
            setError('No puedes repetir participantes en Ronda 1.');
            return;
          }
          seen.add(a);
        }
        if (b) {
          if (seen.has(b)) {
            setError('No puedes repetir participantes en Ronda 1.');
            return;
          }
          seen.add(b);
        }
      }
      if (seen.size !== builtEntrants.length) {
        setError('Ubica todos los participantes en Ronda 1.');
        return;
      }
      pairsPayload = manualPairs.map((p) => ({
        a: p.a || null,
        b: p.b || null,
      }));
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
        builtEntrants.length >= 4 &&
        hasThirdPlace;
      const effectiveGrandFinalReset =
        mode === 'bracket' &&
        effectiveBracketStyle === 'double' &&
        grandFinalReset;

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
          p_seeding: mode === 'bracket' ? seeding : 'manual',
          p_round1_pairs: pairsPayload,
          p_champion_entrant_id: mode === 'quick' ? championEntrantId : null,
          p_note: note.trim() || null,
          p_event_id: eventId || null,
          p_bracket_style: effectiveBracketStyle,
          p_has_third_place: effectiveThirdPlace,
          p_grand_final_reset: effectiveGrandFinalReset,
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

  const canUseThirdPlace = builtEntrants.length >= 4;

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
          {/* Modo: Con llave | Solo campeón */}
          <div
            role="tablist"
            aria-label="Modo de torneo"
            className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-bg/70 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'bracket'}
              onClick={() => {
                setError(null);
                setMode('bracket');
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                mode === 'bracket'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Con llave
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'quick'}
              onClick={() => {
                setError(null);
                setMode('quick');
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                mode === 'quick'
                  ? 'border-border bg-surface-elevated text-text'
                  : 'border-transparent text-text-muted hover:text-text'
              }`}
            >
              Solo campeón
            </button>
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
                  Participantes ({builtEntrants.length})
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
                  Equipos ({builtEntrants.length})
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

          {/* Seeding (solo modo bracket) */}
          {mode === 'bracket' && (
            <div className="space-y-2.5">
              <span className="block text-xs text-text-muted">Cruces</span>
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
                builtEntrants.length >= 2 &&
                builtEntrants.length <= 16 && (
                  <div className="space-y-2 rounded-xl border border-border bg-bg/60 p-3">
                    <p className="text-[11px] text-text-muted">
                      Ronda 1 · Llave de {bracketSize}
                    </p>
                    {manualPairs.map((pair, idx) => {
                      const isDirectPass =
                        Boolean(pair.a) !== Boolean(pair.b);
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
                              <option value="">Sin rival (pasa directo)</option>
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
                              <option value="">Sin rival (pasa directo)</option>
                              {builtEntrants.map((ent) => (
                                <option key={ent.id} value={ent.id}>
                                  {ent.displayLabel}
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
                    {manualValidationIssue && (
                      <p className="text-[11px] text-negative">
                        {manualValidationIssue}
                      </p>
                    )}
                  </div>
                )}
            </div>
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

          {/* Caja única agrupada para Formato de llave, 3° puesto / Reset, Fecha, Evento y Nota */}
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
            {mode === 'bracket' && (
              <>
                <div className="flex min-h-[48px] items-center justify-between gap-3 px-3.5 py-2">
                  <div>
                    <span className="block text-xs font-medium text-text">
                      Formato de llave
                    </span>
                    {bracketStyle === 'double' && builtEntrants.length < 4 && (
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
              : mode === 'bracket'
                ? 'Crear torneo'
                : 'Guardar campeón'}
          </button>
        </form>
      </section>
    </div>,
    document.body
  );
}
