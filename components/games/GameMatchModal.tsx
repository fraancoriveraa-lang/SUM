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
  getGameCatalog,
  normalizeGameKey,
} from '../../lib/games';
import {
  formatEventDateRange,
  getTodayLocalISO,
  sortEventsByPriority,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  GameFormat,
  GameMatch,
  GameMatchPlayer,
  GameOutcome,
  GroupEvent,
  Member,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';
import { MemberAvatar } from '../ui/MemberAvatar';

type GameMatchModalProps = {
  open: boolean;
  groupId: string;
  members: Member[];
  events: GroupEvent[];
  eventsUnavailable?: boolean;
  existingMatches: GameMatch[];
  defaultEventId?: string | null;
  initialMatch?: GameMatch | null;
  onSaved: (match: GameMatch) => void;
  onClose: () => void;
};

type OneVOneSlot = {
  kind: 'member' | 'guest';
  memberId: string;
  guestName: string;
  score: string;
};

type TeamDraft = {
  key: string;
  label: string;
  score: string;
  isWinner: boolean;
  players: GameMatchPlayer[];
  guestInput: string;
};

type FfaEntry = {
  key: string;
  memberId: string | null;
  displayName: string;
  score: string;
  isWinner: boolean;
};

const FORMAT_OPTIONS: { value: GameFormat; label: string }[] = [
  { value: '1v1', label: '1v1' },
  { value: 'teams', label: 'Equipos' },
  { value: 'ffa', label: 'Todos' },
];

export function GameMatchModal({
  open,
  groupId,
  members,
  events,
  eventsUnavailable = false,
  existingMatches,
  defaultEventId = null,
  initialMatch = null,
  onSaved,
  onClose,
}: GameMatchModalProps) {
  const isEditing = Boolean(initialMatch);
  const [mounted, setMounted] = useState(false);
  const gameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<string>('');
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const selectableMembers = useMemo(() => {
    const involvedIds = new Set<string>();
    if (initialMatch) {
      for (const side of initialMatch.sides) {
        for (const p of side.players) {
          if (p.member_id) involvedIds.add(p.member_id);
        }
      }
    }
    return [...members]
      .filter((m) => m.status === 'active' || involvedIds.has(m.id))
      .sort(
        (a, b) =>
          a.display_name
            .toLowerCase()
            .localeCompare(b.display_name.toLowerCase()) ||
          a.display_name.localeCompare(b.display_name)
      );
  }, [members, initialMatch]);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  const gameSuggestions = useMemo(
    () => getGameCatalog(existingMatches).slice(0, 8),
    [existingMatches]
  );

  const orderedEvents = useMemo(() => sortEventsByPriority(events), [events]);

  const [gameName, setGameName] = useState('');
  const [format, setFormat] = useState<GameFormat>('1v1');
  const [outcome, setOutcome] = useState<GameOutcome>('win');
  const [playedAt, setPlayedAt] = useState(getTodayLocalISO());
  const [eventId, setEventId] = useState('');
  const [note, setNote] = useState('');

  // Estado 1v1
  const [slotA, setSlotA] = useState<OneVOneSlot>({
    kind: 'member',
    memberId: '',
    guestName: '',
    score: '',
  });
  const [slotB, setSlotB] = useState<OneVOneSlot>({
    kind: 'member',
    memberId: '',
    guestName: '',
    score: '',
  });
  const [winner1v1, setWinner1v1] = useState<'a' | 'b' | null>(null);

  // Estado Equipos
  const [teams, setTeams] = useState<TeamDraft[]>([]);

  // Estado Todos (FFA)
  const [ffaSelectedMemberIds, setFfaSelectedMemberIds] = useState<string[]>(
    []
  );
  const [ffaGuests, setFfaGuests] = useState<string[]>([]);
  const [ffaGuestInput, setFfaGuestInput] = useState('');
  const [ffaScores, setFfaScores] = useState<Record<string, string>>({});
  const [ffaWinnerKeys, setFfaWinnerKeys] = useState<string[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Inicializar formulario al abrir
  useEffect(() => {
    if (!open) return;

    const firstId = selectableMembers[0]?.id ?? '';
    const secondId = selectableMembers[1]?.id ?? '';

    const defaultSlotA: OneVOneSlot = {
      kind: firstId ? 'member' : 'guest',
      memberId: firstId,
      guestName: '',
      score: '',
    };
    const defaultSlotB: OneVOneSlot = {
      kind: secondId ? 'member' : 'guest',
      memberId: secondId,
      guestName: '',
      score: '',
    };

    const defaultTeams: TeamDraft[] = [
      {
        key: 't1',
        label: '',
        score: '',
        isWinner: false,
        players: [],
        guestInput: '',
      },
      {
        key: 't2',
        label: '',
        score: '',
        isWinner: false,
        players: [],
        guestInput: '',
      },
    ];

    if (initialMatch) {
      const initPlayedAt = initialMatch.played_at || getTodayLocalISO();
      const initEventId = initialMatch.event_id ?? '';
      const initNote = initialMatch.note ?? '';
      let initSlotA = defaultSlotA;
      let initSlotB = defaultSlotB;
      let initWinner1v1: 'a' | 'b' | null = null;
      let initTeams = defaultTeams;
      let initFfaIds = selectableMembers.map((m) => m.id);
      let initFfaGuests: string[] = [];
      let initFfaScores: Record<string, string> = {};
      let initFfaWinners: string[] = [];

      setGameName(initialMatch.game_name);
      setFormat(initialMatch.format);
      setOutcome(initialMatch.outcome);
      setPlayedAt(initPlayedAt);
      setEventId(initEventId);
      setNote(initNote);

      if (initialMatch.format === '1v1' && initialMatch.sides.length >= 2) {
        const sA = initialMatch.sides[0];
        const sB = initialMatch.sides[1];
        const pA = sA.players[0];
        const pB = sB.players[0];
        initSlotA = {
          kind: pA?.member_id ? 'member' : 'guest',
          memberId: pA?.member_id ?? '',
          guestName: pA?.member_id ? '' : (pA?.display_name ?? ''),
          score: sA.score ?? '',
        };
        initSlotB = {
          kind: pB?.member_id ? 'member' : 'guest',
          memberId: pB?.member_id ?? '',
          guestName: pB?.member_id ? '' : (pB?.display_name ?? ''),
          score: sB.score ?? '',
        };
        initWinner1v1 =
          initialMatch.outcome === 'draw'
            ? null
            : sA.is_winner
              ? 'a'
              : sB.is_winner
                ? 'b'
                : null;
        setSlotA(initSlotA);
        setSlotB(initSlotB);
        setWinner1v1(initWinner1v1);
        setTeams(defaultTeams);
        setFfaSelectedMemberIds(initFfaIds);
        setFfaGuests([]);
        setFfaScores({});
        setFfaWinnerKeys([]);
      } else if (initialMatch.format === 'teams') {
        initTeams = initialMatch.sides.map((s, idx) => ({
          key: `t-${idx + 1}`,
          label: s.label ?? '',
          score: s.score ?? '',
          isWinner: initialMatch.outcome === 'win' && s.is_winner,
          players: s.players.map((p) => ({
            member_id: p.member_id,
            display_name: p.display_name,
          })),
          guestInput: '',
        }));
        setTeams(initTeams);
        setSlotA(defaultSlotA);
        setSlotB(defaultSlotB);
        setWinner1v1(null);
        setFfaSelectedMemberIds(initFfaIds);
        setFfaGuests([]);
        setFfaScores({});
        setFfaWinnerKeys([]);
      } else {
        const memIds: string[] = [];
        const guests: string[] = [];
        const scores: Record<string, string> = {};
        const winners: string[] = [];

        for (const s of initialMatch.sides) {
          const p = s.players[0];
          if (!p) continue;
          const k = p.member_id
            ? `m:${p.member_id}`
            : `g:${normalizeGameKey(p.display_name)}`;
          if (p.member_id) {
            memIds.push(p.member_id);
          } else {
            guests.push(p.display_name);
          }
          if (s.score) scores[k] = s.score;
          if (initialMatch.outcome === 'win' && s.is_winner) {
            winners.push(k);
          }
        }

        initFfaIds = memIds;
        initFfaGuests = guests;
        initFfaScores = scores;
        initFfaWinners = winners;
        setFfaSelectedMemberIds(memIds);
        setFfaGuests(guests);
        setFfaScores(scores);
        setFfaWinnerKeys(winners);
        setSlotA(defaultSlotA);
        setSlotB(defaultSlotB);
        setWinner1v1(null);
        setTeams(defaultTeams);
      }

      setInitialSnapshot(
        JSON.stringify({
          gameName: initialMatch.game_name,
          format: initialMatch.format,
          outcome: initialMatch.outcome,
          playedAt: initPlayedAt,
          eventId: initEventId,
          note: initNote,
          slotA: initSlotA,
          slotB: initSlotB,
          winner1v1: initWinner1v1,
          teams: initTeams,
          ffaSelectedMemberIds: initFfaIds,
          ffaGuests: initFfaGuests,
          ffaGuestInput: '',
          ffaScores: initFfaScores,
          ffaWinnerKeys: initFfaWinners,
        })
      );
    } else {
      const validDefaultEvent =
        defaultEventId && orderedEvents.some((ev) => ev.id === defaultEventId)
          ? defaultEventId
          : '';
      const today = getTodayLocalISO();
      const defaultFfaIds = selectableMembers.map((m) => m.id);
      setGameName('');
      setFormat('1v1');
      setOutcome('win');
      setPlayedAt(today);
      setEventId(validDefaultEvent);
      setNote('');
      setSlotA(defaultSlotA);
      setSlotB(defaultSlotB);
      setWinner1v1(null);
      setTeams(defaultTeams);
      setFfaSelectedMemberIds(defaultFfaIds);
      setFfaGuests([]);
      setFfaScores({});
      setFfaWinnerKeys([]);

      setInitialSnapshot(
        JSON.stringify({
          gameName: '',
          format: '1v1',
          outcome: 'win',
          playedAt: today,
          eventId: validDefaultEvent,
          note: '',
          slotA: defaultSlotA,
          slotB: defaultSlotB,
          winner1v1: null,
          teams: defaultTeams,
          ffaSelectedMemberIds: defaultFfaIds,
          ffaGuests: [],
          ffaGuestInput: '',
          ffaScores: {},
          ffaWinnerKeys: [],
        })
      );
    }

    setFfaGuestInput('');
    setConfirmDiscardOpen(false);
    setError(null);

    const raf = requestAnimationFrame(() => {
      gameInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, initialMatch, defaultEventId, orderedEvents, selectableMembers]);

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        gameName,
        format,
        outcome,
        playedAt,
        eventId,
        note,
        slotA,
        slotB,
        winner1v1,
        teams,
        ffaSelectedMemberIds,
        ffaGuests,
        ffaGuestInput,
        ffaScores,
        ffaWinnerKeys,
      }),
    [
      gameName,
      format,
      outcome,
      playedAt,
      eventId,
      note,
      slotA,
      slotB,
      winner1v1,
      teams,
      ffaSelectedMemberIds,
      ffaGuests,
      ffaGuestInput,
      ffaScores,
      ffaWinnerKeys,
    ]
  );

  const isDirty =
    initialSnapshot !== '' && currentSnapshot !== initialSnapshot;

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

  const ffaEntries = useMemo<FfaEntry[]>(() => {
    const entries: FfaEntry[] = [];
    const selectedSet = new Set(ffaSelectedMemberIds);
    for (const m of selectableMembers) {
      if (!selectedSet.has(m.id)) continue;
      const key = `m:${m.id}`;
      entries.push({
        key,
        memberId: m.id,
        displayName: m.display_name,
        score: ffaScores[key] ?? '',
        isWinner: ffaWinnerKeys.includes(key),
      });
    }
    for (const g of ffaGuests) {
      const key = `g:${normalizeGameKey(g)}`;
      entries.push({
        key,
        memberId: null,
        displayName: g,
        score: ffaScores[key] ?? '',
        isWinner: ffaWinnerKeys.includes(key),
      });
    }
    return entries;
  }, [
    selectableMembers,
    ffaSelectedMemberIds,
    ffaGuests,
    ffaScores,
    ffaWinnerKeys,
  ]);

  if (!open || !mounted || typeof document === 'undefined') {
    return null;
  }

  function handleAddTeam() {
    if (teams.length >= 20) return;
    setTeams((prev) => [
      ...prev,
      {
        key: `t-${Date.now()}-${prev.length + 1}`,
        label: '',
        score: '',
        isWinner: false,
        players: [],
        guestInput: '',
      },
    ]);
  }

  function handleRemoveTeam(teamKey: string) {
    if (teams.length <= 2) return;
    setTeams((prev) => prev.filter((t) => t.key !== teamKey));
  }

  function handleToggleMemberInTeam(teamKey: string, member: Member) {
    setError(null);
    setTeams((prev) => {
      const target = prev.find((t) => t.key === teamKey);
      const alreadyInTarget = Boolean(
        target?.players.some((p) => p.member_id === member.id)
      );

      return prev.map((team) => {
        const withoutMember = team.players.filter(
          (p) => p.member_id !== member.id
        );
        if (team.key !== teamKey) {
          return { ...team, players: withoutMember };
        }
        if (alreadyInTarget) {
          return { ...team, players: withoutMember };
        }
        return {
          ...team,
          players: [
            ...withoutMember,
            { member_id: member.id, display_name: member.display_name },
          ],
        };
      });
    });
  }

  function handleAddGuestToTeam(teamKey: string) {
    setError(null);
    const target = teams.find((t) => t.key === teamKey);
    const cleaned = target?.guestInput.trim() ?? '';
    if (!cleaned) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }

    const guestNorm = normalizeGameKey(cleaned);
    const existsAnywhere = teams.some((t) =>
      t.players.some(
        (p) => p.member_id === null && normalizeGameKey(p.display_name) === guestNorm
      )
    );
    if (existsAnywhere) {
      setError('Ese invitado ya está en la partida.');
      return;
    }

    setTeams((prev) =>
      prev.map((t) =>
        t.key === teamKey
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

  function handleRemoveGuestFromTeam(teamKey: string, guestName: string) {
    setTeams((prev) =>
      prev.map((t) =>
        t.key === teamKey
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

  function handleToggleFfaMember(memberId: string) {
    setError(null);
    const key = `m:${memberId}`;
    setFfaSelectedMemberIds((prev) => {
      if (prev.includes(memberId)) {
        setFfaWinnerKeys((w) => w.filter((k) => k !== key));
        return prev.filter((id) => id !== memberId);
      }
      return [...prev, memberId];
    });
  }

  function handleAddFfaGuest() {
    setError(null);
    const cleaned = ffaGuestInput.trim();
    if (!cleaned) return;
    if (cleaned.length > 50) {
      setError('Máximo 50 caracteres por invitado.');
      return;
    }
    const norm = normalizeGameKey(cleaned);
    if (ffaGuests.some((g) => normalizeGameKey(g) === norm)) {
      setError('Ese invitado ya está en la partida.');
      return;
    }
    setFfaGuests((prev) => [...prev, cleaned]);
    setFfaGuestInput('');
  }

  function handleRemoveFfaGuest(name: string) {
    const key = `g:${normalizeGameKey(name)}`;
    setFfaGuests((prev) => prev.filter((g) => g !== name));
    setFfaWinnerKeys((prev) => prev.filter((k) => k !== key));
  }

  function toggleFfaWinner(key: string) {
    setError(null);
    setOutcome('win');
    setFfaWinnerKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedGame = gameName.trim();
    if (!trimmedGame) {
      setError('Escribe el nombre del juego.');
      return;
    }

    type SidePayload = {
      label: string | null;
      score: string | null;
      is_winner: boolean;
      players: { member_id: string | null; display_name: string }[];
    };

    let sidesPayload: SidePayload[] = [];

    if (format === '1v1') {
      const resolveSlot = (slot: OneVOneSlot): GameMatchPlayer | null => {
        if (slot.kind === 'member') {
          const m = memberById.get(slot.memberId);
          if (!m) return null;
          return { member_id: m.id, display_name: m.display_name };
        }
        const g = slot.guestName.trim();
        if (!g) return null;
        return { member_id: null, display_name: g };
      };

      const pA = resolveSlot(slotA);
      const pB = resolveSlot(slotB);
      if (!pA || !pB) {
        setError('Completa los dos jugadores.');
        return;
      }
      if (
        (pA.member_id && pB.member_id && pA.member_id === pB.member_id) ||
        (!pA.member_id &&
          !pB.member_id &&
          normalizeGameKey(pA.display_name) ===
            normalizeGameKey(pB.display_name))
      ) {
        setError('Los dos jugadores deben ser distintos.');
        return;
      }
      if (outcome === 'win' && !winner1v1) {
        setError('Elige quién ganó o marca empate.');
        return;
      }

      sidesPayload = [
        {
          label: null,
          score: slotA.score.trim() || null,
          is_winner: outcome === 'win' && winner1v1 === 'a',
          players: [pA],
        },
        {
          label: null,
          score: slotB.score.trim() || null,
          is_winner: outcome === 'win' && winner1v1 === 'b',
          players: [pB],
        },
      ];
    } else if (format === 'teams') {
      if (teams.length < 2) {
        setError('Agrega al menos 2 equipos.');
        return;
      }
      if (teams.some((t) => t.players.length === 0)) {
        setError('Cada equipo necesita al menos 1 jugador.');
        return;
      }

      const winnerCount = teams.filter((t) => t.isWinner).length;
      if (outcome === 'win' && winnerCount === 0) {
        setError('Marca qué equipo ganó o elige empate.');
        return;
      }
      if (outcome === 'win' && winnerCount >= teams.length) {
        setError('Si ganan todos los equipos, marca empate.');
        return;
      }

      sidesPayload = teams.map((t) => ({
        label: t.label.trim() || null,
        score: t.score.trim() || null,
        is_winner: outcome === 'win' && t.isWinner,
        players: t.players,
      }));
    } else {
      if (ffaEntries.length < 2) {
        setError('Selecciona al menos 2 jugadores.');
        return;
      }
      if (ffaEntries.length > 20) {
        setError('Máximo 20 jugadores en modo Todos.');
        return;
      }
      const winnerCount = ffaEntries.filter((entry) => entry.isWinner).length;
      if (outcome === 'win' && winnerCount === 0) {
        setError('Elige al menos un ganador o marca empate.');
        return;
      }
      if (outcome === 'win' && winnerCount >= ffaEntries.length) {
        setError('Si ganan todos, marca empate.');
        return;
      }

      sidesPayload = ffaEntries.map((entry) => ({
        label: null,
        score: entry.score.trim() || null,
        is_winner: outcome === 'win' && entry.isWinner,
        players: [
          {
            member_id: entry.memberId,
            display_name: entry.displayName,
          },
        ],
      }));
    }

    try {
      setSubmitting(true);
      setError(null);

      await ensureAnonymousSession();

      if (initialMatch) {
        const { data, error: rpcError } = await supabase.rpc(
          'update_game_match',
          {
            p_match_id: initialMatch.id,
            p_game_name: trimmedGame,
            p_format: format,
            p_sides: sidesPayload,
            p_outcome: outcome,
            p_played_at: playedAt || getTodayLocalISO(),
            p_note: note.trim() || null,
            p_event_id: eventId || null,
          }
        );
        if (rpcError) throw rpcError;
        onSaved(data as GameMatch);
      } else {
        const { data, error: rpcError } = await supabase.rpc(
          'create_game_match',
          {
            p_group_id: groupId,
            p_game_name: trimmedGame,
            p_format: format,
            p_sides: sidesPayload,
            p_outcome: outcome,
            p_played_at: playedAt || getTodayLocalISO(),
            p_note: note.trim() || null,
            p_event_id: eventId || null,
          }
        );
        if (rpcError) throw rpcError;
        onSaved(data as GameMatch);
      }
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo guardar la partida.'));
    } finally {
      setSubmitting(false);
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="game-match-modal-title"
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
            id="game-match-modal-title"
            className="font-display text-base font-bold text-text"
          >
            {isEditing ? 'Editar partida' : 'Nueva partida'}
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
          {/* Juego + chips rápidos */}
          <div>
            <label
              htmlFor="match-game-name"
              className="mb-1 block text-xs text-text-muted"
            >
              Juego
            </label>
            <input
              ref={gameInputRef}
              id="match-game-name"
              type="text"
              value={gameName}
              onChange={(e) => setGameName(e.target.value)}
              maxLength={60}
              placeholder="Ej. Truco, Catán, FIFA"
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

          {/* Formato */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-xs text-text-muted">Formato</span>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setOutcome((prev) => (prev === 'draw' ? 'win' : 'draw'));
                }}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  outcome === 'draw'
                    ? 'border-accent-bright bg-accent/15 text-accent-bright'
                    : 'border-border bg-bg/60 text-text-muted hover:text-text'
                }`}
              >
                {outcome === 'draw' ? 'Empate ✓' : 'Empate'}
              </button>
            </div>
            <div
              role="tablist"
              aria-label="Formato de partida"
              className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-bg/70 p-1"
            >
              {FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={format === opt.value}
                  onClick={() => {
                    setError(null);
                    setFormat(opt.value);
                  }}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                    format === opt.value
                      ? 'border-border bg-surface-elevated text-text'
                      : 'border-transparent text-text-muted hover:text-text'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Jugadores según formato */}
          {format === '1v1' && (
            <div className="space-y-2.5">
              {(
                [
                  { id: 'a', label: 'Jugador 1', slot: slotA, setSlot: setSlotA },
                  { id: 'b', label: 'Jugador 2', slot: slotB, setSlot: setSlotB },
                ] as const
              ).map(({ id, label, slot, setSlot }) => {
                const isWinner = outcome === 'win' && winner1v1 === id;
                return (
                  <div
                    key={id}
                    className={`rounded-xl border p-3 transition ${
                      isWinner
                        ? 'border-accent-bright/70 bg-accent/10'
                        : 'border-border bg-bg/60'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-text-muted">
                        {label}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSlot((prev) => ({
                              ...prev,
                              kind: prev.kind === 'member' ? 'guest' : 'member',
                            }))
                          }
                          className="text-[11px] text-text-muted hover:text-text"
                        >
                          {slot.kind === 'member' ? 'Invitado' : 'Integrante'}
                        </button>
                        {outcome === 'win' && (
                          <button
                            type="button"
                            onClick={() => setWinner1v1(id)}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                              isWinner
                                ? 'border-accent-bright bg-accent text-accent-text'
                                : 'border-border bg-surface-elevated text-text-muted hover:text-text'
                            }`}
                          >
                            {isWinner ? 'Ganador ✓' : 'Ganó'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {slot.kind === 'member' ? (
                        <select
                          aria-label={label}
                          value={slot.memberId}
                          onChange={(e) =>
                            setSlot((prev) => ({
                              ...prev,
                              memberId: e.target.value,
                            }))
                          }
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-text focus:border-accent-bright focus:outline-none"
                        >
                          <option value="">Elegir integrante</option>
                          {selectableMembers.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.display_name}
                              {m.status === 'archived' ? ' (archivado)' : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          aria-label={`Nombre de ${label}`}
                          value={slot.guestName}
                          onChange={(e) =>
                            setSlot((prev) => ({
                              ...prev,
                              guestName: e.target.value,
                            }))
                          }
                          maxLength={50}
                          placeholder="Nombre invitado"
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                        />
                      )}

                      <input
                        type="text"
                        aria-label={`Puntaje ${label}`}
                        value={slot.score}
                        onChange={(e) =>
                          setSlot((prev) => ({
                            ...prev,
                            score: e.target.value,
                          }))
                        }
                        maxLength={16}
                        placeholder="Pts"
                        className="w-20 shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-2 text-center text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {format === 'teams' && (
            <div className="space-y-2.5">
              {teams.map((team, idx) => {
                const isWinner = outcome === 'win' && team.isWinner;
                return (
                  <div
                    key={team.key}
                    className={`space-y-2.5 rounded-xl border p-3 ${
                      isWinner
                        ? 'border-accent-bright/70 bg-accent/10'
                        : 'border-border bg-bg/60'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={team.label}
                        onChange={(e) =>
                          setTeams((prev) =>
                            prev.map((t) =>
                              t.key === team.key
                                ? { ...t, label: e.target.value }
                                : t
                            )
                          )
                        }
                        maxLength={40}
                        placeholder={`Equipo ${idx + 1} (opcional)`}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                      />
                      <input
                        type="text"
                        value={team.score}
                        onChange={(e) =>
                          setTeams((prev) =>
                            prev.map((t) =>
                              t.key === team.key
                                ? { ...t, score: e.target.value }
                                : t
                            )
                          )
                        }
                        maxLength={16}
                        placeholder="Pts"
                        className="w-16 shrink-0 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-center text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                      />
                      {outcome === 'win' && (
                        <button
                          type="button"
                          onClick={() =>
                            setTeams((prev) =>
                              prev.map((t) =>
                                t.key === team.key
                                  ? { ...t, isWinner: !t.isWinner }
                                  : t
                              )
                            )
                          }
                          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                            isWinner
                              ? 'border-accent-bright bg-accent text-accent-text'
                              : 'border-border bg-surface-elevated text-text-muted hover:text-text'
                          }`}
                        >
                          {isWinner ? 'Ganó ✓' : 'Ganó'}
                        </button>
                      )}
                      {teams.length > 2 && (
                        <button
                          type="button"
                          aria-label={`Quitar equipo ${idx + 1}`}
                          onClick={() => handleRemoveTeam(team.key)}
                          className="shrink-0 px-1 text-xs text-text-muted hover:text-text"
                        >
                          ×
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {selectableMembers.map((m) => {
                        const inThisTeam = team.players.some(
                          (p) => p.member_id === m.id
                        );
                        const inOtherTeam =
                          !inThisTeam &&
                          teams.some(
                            (other) =>
                              other.key !== team.key &&
                              other.players.some((p) => p.member_id === m.id)
                          );
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleToggleMemberInTeam(team.key, m)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                              inThisTeam
                                ? 'border-accent-bright/70 bg-surface-elevated text-text'
                                : inOtherTeam
                                  ? 'border-border/40 bg-bg/30 text-text-muted/50'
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
                          </button>
                        );
                      })}

                      {team.players
                        .filter((p) => p.member_id === null)
                        .map((g) => (
                          <span
                            key={g.display_name}
                            className="inline-flex items-center gap-1 rounded-lg border border-accent-bright/70 bg-surface-elevated px-2 py-1 text-[11px] text-text"
                          >
                            <span>{g.display_name}</span>
                            <button
                              type="button"
                              aria-label={`Quitar ${g.display_name}`}
                              onClick={() =>
                                handleRemoveGuestFromTeam(
                                  team.key,
                                  g.display_name
                                )
                              }
                              className="text-text-muted hover:text-text"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                    </div>

                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={team.guestInput}
                        onChange={(e) =>
                          setTeams((prev) =>
                            prev.map((t) =>
                              t.key === team.key
                                ? { ...t, guestInput: e.target.value }
                                : t
                            )
                          )
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleAddGuestToTeam(team.key);
                          }
                        }}
                        maxLength={50}
                        placeholder="+ Invitado en este equipo"
                        className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!team.guestInput.trim()}
                        onClick={() => handleAddGuestToTeam(team.key)}
                        className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs text-text disabled:opacity-40"
                      >
                        Agregar
                      </button>
                    </div>
                  </div>
                );
              })}

              {teams.length < 20 && (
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

          {format === 'ffa' && (
            <div className="space-y-3">
              <div>
                <p className="mb-1.5 text-xs text-text-muted">
                  Jugadores ({ffaEntries.length})
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  {selectableMembers.map((m) => {
                    const checked = ffaSelectedMemberIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleToggleFfaMember(m.id)}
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
                </div>

                <div className="mt-2 flex gap-1.5">
                  <input
                    type="text"
                    value={ffaGuestInput}
                    onChange={(e) => setFfaGuestInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleAddFfaGuest();
                      }
                    }}
                    maxLength={50}
                    placeholder="+ Agregar invitado"
                    className="min-w-0 flex-1 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!ffaGuestInput.trim()}
                    onClick={handleAddFfaGuest}
                    className="shrink-0 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text disabled:opacity-40"
                  >
                    Agregar
                  </button>
                </div>
              </div>

              {ffaEntries.length > 0 && (
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
                  {ffaEntries.map((entry) => {
                    const isWinner = outcome === 'win' && entry.isWinner;
                    const member = entry.memberId
                      ? memberById.get(entry.memberId)
                      : undefined;
                    return (
                      <div
                        key={entry.key}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <MemberAvatar
                            name={entry.displayName}
                            seed={entry.memberId ?? entry.displayName}
                            size="xs"
                            claimed={
                              entry.memberId === null
                                ? false
                                : member
                                  ? member.user_id !== null
                                  : true
                            }
                          />
                          <span className="truncate text-xs font-medium text-text">
                            {entry.displayName}
                          </span>
                          {entry.memberId === null && (
                            <button
                              type="button"
                              aria-label={`Quitar ${entry.displayName}`}
                              onClick={() =>
                                handleRemoveFfaGuest(entry.displayName)
                              }
                              className="text-xs text-text-muted hover:text-text"
                            >
                              ×
                            </button>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <input
                            type="text"
                            aria-label={`Puntaje de ${entry.displayName}`}
                            value={entry.score}
                            onChange={(e) =>
                              setFfaScores((prev) => ({
                                ...prev,
                                [entry.key]: e.target.value,
                              }))
                            }
                            maxLength={16}
                            placeholder="Pts"
                            className="w-16 rounded-lg border border-border bg-surface-elevated px-2 py-1 text-center text-xs tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent-bright focus:outline-none"
                          />
                          {outcome === 'win' && (
                            <button
                              type="button"
                              onClick={() => toggleFfaWinner(entry.key)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                                isWinner
                                  ? 'border-accent-bright bg-accent text-accent-text'
                                  : 'border-border bg-surface-elevated text-text-muted hover:text-text'
                              }`}
                            >
                              {isWinner ? 'Ganó ✓' : 'Ganó'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Caja única agrupada para Fecha, Evento y Nota */}
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
            <div className="flex min-h-[46px] items-center justify-between gap-3 px-3.5 py-2">
              <label
                htmlFor="match-played-at"
                className="shrink-0 text-xs font-medium text-text"
              >
                Fecha
              </label>
              <input
                id="match-played-at"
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
                    htmlFor="match-event"
                    className="shrink-0 text-xs font-medium text-text"
                  >
                    Evento
                  </label>
                  <select
                    id="match-event"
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
                htmlFor="match-note"
                className="shrink-0 text-xs font-medium text-text"
              >
                Nota
              </label>
              <input
                id="match-note"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={140}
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
            {submitting ? 'Guardando...' : 'Guardar partida'}
          </button>
        </form>
      </section>
    </div>,
    document.body
  );
}
