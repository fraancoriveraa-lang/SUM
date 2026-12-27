'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
  const [championEntrantId, setChampionEntrantId] = useState('');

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

    setMode('bracket');
    setName('');
    setGameName('');
    setEntryType('solo');
    setSeeding('random');
    setPlayedAt(getTodayLocalISO());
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
    setChampionEntrantId('');
    setError(null);

    const raf = requestAnimationFrame(() => {
      nameInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, members, defaultEventId, orderedEvents]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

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

  const bracketSize = useMemo(
    () => calculateBracketSize(Math.max(2, builtEntrants.length)),
    [builtEntrants.length]
  );
  const round1MatchCount = bracketSize / 2;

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
            if (!p.a && !p.b) return false;
            if (p.a) {
              if (!validSet.has(p.a) || used.has(p.a)) return false;
              used.add(p.a);
            }
            if (p.b) {
              if (!validSet.has(p.b) || used.has(p.b)) return false;
              used.add(p.b);
            }
          }
          return used.size === ids.length;
        })();

      if (allValidAndComplete) return prev;

      const byeCount = bracketSize - ids.length;
      const next: ManualPair[] = [];
      let cursor = 0;
      for (let i = 0; i < round1MatchCount; i++) {
        if (i < byeCount) {
          next.push({ a: ids[cursor++] ?? '', b: '' });
        } else {
          next.push({
            a: ids[cursor++] ?? '',
            b: ids[cursor++] ?? '',
          });
        }
      }
      return next;
    });
  }, [mode, seeding, builtEntrants, bracketSize, round1MatchCount]);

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
    setTeams((prev) => {
      const target = prev.find((t) => t.id === teamId);
      const alreadyInTarget = Boolean(
        target?.players.some((p) => p.member_id === member.id)
      );
      return prev.map((team) => {
        const without = team.players.filter((p) => p.member_id !== member.id);
        if (team.id !== teamId) return { ...team, players: without };
        if (alreadyInTarget) return { ...team, players: without };
        return {
          ...team,
          players: [
            ...without,
            { member_id: member.id, display_name: member.display_name },
          ],
        };
      });
    });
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
    const exists = teams.some((t) =>
      t.players.some(
        (p) => p.member_id === null && normalizeGameKey(p.display_name) === norm
      )
    );
    if (exists) {
      setError('Ese invitado ya está en otro equipo.');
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
      if (builtEntrants.length < 2 || builtEntrants.length > 16) {
        setError('Un torneo con llave requiere entre 2 y 16 participantes.');
        return;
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
          setError('No puede haber un cruce BYE contra BYE.');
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

      await ensureAnonymousSession();

      const entrantsPayload = builtEntrants.map((ent) => ({
        id: ent.id,
        label: ent.label,
        players: ent.players,
      }));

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

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tournament-modal-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-bg/80 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <section className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-2xl">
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
            onClick={onClose}
            className="text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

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
                      const inOther =
                        !inThis &&
                        teams.some(
                          (other) =>
                            other.id !== team.id &&
                            other.players.some((p) => p.member_id === m.id)
                        );
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleToggleMemberInTeam(team.id, m)}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            inThis
                              ? 'border-accent-bright/70 bg-surface-elevated text-text'
                              : inOther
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
                              handleRemoveGuestFromTeam(team.id, g.display_name)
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
                    {manualPairs.map((pair, idx) => (
                      <div
                        key={idx}
                        className="flex items-center gap-1.5 text-xs"
                      >
                        <select
                          aria-label={`Cruce ${idx + 1} lado A`}
                          value={pair.a}
                          onChange={(e) => {
                            const val = e.target.value;
                            setManualPairs((prev) =>
                              prev.map((p, i) =>
                                i === idx ? { ...p, a: val } : p
                              )
                            );
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                        >
                          <option value="">BYE</option>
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
                          onChange={(e) => {
                            const val = e.target.value;
                            setManualPairs((prev) =>
                              prev.map((p, i) =>
                                i === idx ? { ...p, b: val } : p
                              )
                            );
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-border bg-surface-elevated px-2 py-1.5 text-xs text-text focus:border-accent-bright focus:outline-none"
                        >
                          <option value="">BYE</option>
                          {builtEntrants.map((ent) => (
                            <option key={ent.id} value={ent.id}>
                              {ent.displayLabel}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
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

          {/* Caja única agrupada para Fecha, Evento y Nota */}
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-bg/60">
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
