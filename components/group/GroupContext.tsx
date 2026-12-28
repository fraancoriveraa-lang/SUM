'use client';

import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  Draw,
  Expense,
  ExpenseSplit,
  ExpenseWithSplits,
  GameMatch,
  Group,
  GroupEvent,
  Member,
  SecretSanta,
  SecretSantaHint,
  Settlement,
  Tournament,
  TournamentMatch,
} from '../../lib/types';
import { getErrorMessage } from '../../lib/utils';

type GroupContextValue = {
  userId: string | null;
  group: Group;
  members: Member[];
  activeMembers: Member[];
  mySeat: Member | null;
  isAdmin: boolean;
  expenses: ExpenseWithSplits[];
  events: GroupEvent[];
  eventsUnavailable: boolean;
  settlements: Settlement[];
  draws: Draw[];
  drawsUnavailable: boolean;
  secretSantas: SecretSanta[];
  secretSantaHints: SecretSantaHint[];
  secretSantasUnavailable: boolean;
  gameMatches: GameMatch[];
  gameMatchesUnavailable: boolean;
  tournaments: Tournament[];
  tournamentMatches: TournamentMatch[];
  tournamentsUnavailable: boolean;
  error: string | null;
  setError: (message: string | null) => void;
  reload: () => Promise<void>;
  onMemberAdded: (member: Member) => void;
  onMemberUpdated: (member: Member) => void;
  onPublicViewChanged: (isPublicView: boolean) => void;
  onEventCreated: (event: GroupEvent) => void;
  onDrawCreated: (draw: Draw) => void;
  onDrawDeleted: (drawId: string) => void;
  onSecretSantaCreated: (game: SecretSanta) => void;
  onSecretSantaDeleted: (secretSantaId: string) => void;
  onSecretSantaHintSaved: (
    secretSantaId: string,
    memberId: string,
    hint: SecretSantaHint | null
  ) => void;
  onGameMatchSaved: (match: GameMatch) => void;
  onGameMatchDeleted: (matchId: string) => void;
  onTournamentUpdated: (tournament: Tournament) => void;
  onTournamentDeleted: (tournamentId: string) => void;
  onGroupDeleted: () => void;
};

const GroupContext = createContext<GroupContextValue | null>(null);

export function useGroupContext(): GroupContextValue {
  const ctx = useContext(GroupContext);
  if (!ctx) {
    throw new Error('useGroupContext debe usarse dentro de GroupShell.');
  }
  return ctx;
}

function isMissingSchemaError(err: unknown, identifier: string): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (
    rec.code === '42P01' ||
    rec.code === '42703' ||
    rec.code === 'PGRST204' ||
    rec.code === 'PGRST205'
  ) {
    return true;
  }
  if (typeof rec.message === 'string') {
    const lower = rec.message.toLowerCase();
    return (
      lower.includes(identifier.toLowerCase()) ||
      lower.includes('schema cache') ||
      lower.includes('does not exist')
    );
  }
  return false;
}

function HomeNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
    >
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5" />
    </svg>
  );
}

function ActivitiesNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
    >
      <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
    </svg>
  );
}

function GroupNavIcon({ active }: { active: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

export function GroupShell({ children }: { children: ReactNode }) {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const groupId = typeof params.id === 'string' ? params.id : '';

  const [userId, setUserId] = useState<string | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [expenses, setExpenses] = useState<ExpenseWithSplits[]>([]);
  const [events, setEvents] = useState<GroupEvent[]>([]);
  const [eventsUnavailable, setEventsUnavailable] = useState(false);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [draws, setDraws] = useState<Draw[]>([]);
  const [drawsUnavailable, setDrawsUnavailable] = useState(false);
  const [secretSantas, setSecretSantas] = useState<SecretSanta[]>([]);
  const [secretSantaHints, setSecretSantaHints] = useState<SecretSantaHint[]>(
    []
  );
  const [secretSantasUnavailable, setSecretSantasUnavailable] = useState(false);
  const [gameMatches, setGameMatches] = useState<GameMatch[]>([]);
  const [gameMatchesUnavailable, setGameMatchesUnavailable] = useState(false);
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [tournamentMatches, setTournamentMatches] = useState<TournamentMatch[]>(
    []
  );
  const [tournamentsUnavailable, setTournamentsUnavailable] = useState(false);

  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadGroupData = useCallback(async (id: string) => {
    if (!supabase || !id) return;

    const { data: groupData, error: groupError } = await supabase
      .from('groups')
      .select(
        'id, name, icon, invite_code, currency, is_public_view, created_at'
      )
      .eq('id', id)
      .maybeSingle();

    if (groupError) throw groupError;

    if (!groupData) {
      setGroup(null);
      setMembers([]);
      setExpenses([]);
      setEvents([]);
      setSettlements([]);
      setDraws([]);
      setSecretSantas([]);
      setSecretSantaHints([]);
      setGameMatches([]);
      setTournaments([]);
      setTournamentMatches([]);
      setNotFoundError(true);
      return;
    }

    // Columnas explícitas sin claim_token; traemos activos y archivados para historial y saldos
    const [
      membersRes,
      expensesWithEventRes,
      settlementsRes,
      drawsRes,
      eventsRes,
      secretSantasRes,
      gameMatchesRes,
      tournamentsRes,
    ] = await Promise.all([
        supabase
          .from('group_members')
          .select(
            'id, group_id, user_id, display_name, payment_alias, role, status, created_at'
          )
          .eq('group_id', id)
          .order('created_at', { ascending: true }),
        supabase
          .from('expenses')
          .select(
            'id, group_id, event_id, paid_by_member_id, created_by_user_id, updated_by_user_id, title, amount_cents, split_type, expense_date, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('expense_date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('settlements')
          .select(
            'id, group_id, from_member_id, to_member_id, amount_cents, settled_at, created_by_user_id, created_at'
          )
          .eq('group_id', id)
          .order('settled_at', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('draws')
          .select(
            'id, group_id, event_id, draw_type, title, participants, winners, winner_count, excluded_previous_draw_id, created_by_user_id, created_by_name, created_at'
          )
          .eq('group_id', id)
          .order('created_at', { ascending: false }),
        supabase
          .from('group_events')
          .select(
            'id, group_id, title, event_date, end_date, participant_member_ids, created_by_user_id, created_at'
          )
          .eq('group_id', id)
          .order('event_date', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('secret_santas')
          .select(
            'id, group_id, event_id, title, budget_label, participants, exclusions, excluded_previous_id, created_by_user_id, created_by_name, created_at'
          )
          .eq('group_id', id)
          .order('created_at', { ascending: false }),
        supabase
          .from('game_matches')
          .select(
            'id, group_id, event_id, game_name, game_key, format, outcome, sides, note, played_at, created_by_user_id, created_by_name, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('played_at', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('tournaments')
          .select(
            'id, group_id, event_id, name, game_name, game_key, mode, entry_type, status, seeding, bracket_style, has_third_place, grand_final_reset, format_settings, current_stage, standings, bracket_size, total_rounds, entrants, champion_entrant_id, champion_entrant_ids, played_at, note, created_by_member_id, created_by_user_id, created_by_name, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('played_at', { ascending: false })
          .order('created_at', { ascending: false }),
      ]);

    if (membersRes.error) throw membersRes.error;
    if (settlementsRes.error) throw settlementsRes.error;

    let rawExpenses: Expense[] = [];
    let isEventsMissing = false;

    if (expensesWithEventRes.error) {
      if (isMissingSchemaError(expensesWithEventRes.error, 'event_id')) {
        isEventsMissing = true;
        const fallbackExpensesRes = await supabase
          .from('expenses')
          .select(
            'id, group_id, paid_by_member_id, created_by_user_id, updated_by_user_id, title, amount_cents, split_type, expense_date, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('expense_date', { ascending: false })
          .order('created_at', { ascending: false });
        if (fallbackExpensesRes.error) throw fallbackExpensesRes.error;
        rawExpenses = ((fallbackExpensesRes.data ?? []) as Omit<Expense, 'event_id'>[]).map(
          (exp) => ({ ...exp, event_id: null })
        );
      } else {
        throw expensesWithEventRes.error;
      }
    } else {
      rawExpenses = (expensesWithEventRes.data ?? []) as Expense[];
    }

    if (eventsRes.error) {
      if (isMissingSchemaError(eventsRes.error, 'participant_member_ids')) {
        const v6EventsRes = await supabase
          .from('group_events')
          .select(
            'id, group_id, title, event_date, end_date, created_by_user_id, created_at'
          )
          .eq('group_id', id)
          .order('event_date', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false });
        if (!v6EventsRes.error) {
          setEvents(
            ((v6EventsRes.data ?? []) as Omit<GroupEvent, 'participant_member_ids'>[]).map(
              (ev) => ({
                ...ev,
                end_date: ev.end_date ?? null,
                participant_member_ids: null,
              })
            )
          );
        } else if (isMissingSchemaError(v6EventsRes.error, 'end_date')) {
          const fallbackEventsRes = await supabase
            .from('group_events')
            .select(
              'id, group_id, title, event_date, created_by_user_id, created_at'
            )
            .eq('group_id', id)
            .order('event_date', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false });
          if (fallbackEventsRes.error) {
            if (isMissingSchemaError(fallbackEventsRes.error, 'group_events')) {
              isEventsMissing = true;
              setEvents([]);
            } else {
              throw fallbackEventsRes.error;
            }
          } else {
            setEvents(
              ((fallbackEventsRes.data ?? []) as Omit<GroupEvent, 'end_date' | 'participant_member_ids'>[]).map(
                (ev) => ({
                  ...ev,
                  end_date: null,
                  participant_member_ids: null,
                })
              )
            );
          }
        } else if (isMissingSchemaError(v6EventsRes.error, 'group_events')) {
          isEventsMissing = true;
          setEvents([]);
        } else {
          throw v6EventsRes.error;
        }
      } else if (isMissingSchemaError(eventsRes.error, 'end_date')) {
        const fallbackEventsRes = await supabase
          .from('group_events')
          .select(
            'id, group_id, title, event_date, created_by_user_id, created_at'
          )
          .eq('group_id', id)
          .order('event_date', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false });
        if (fallbackEventsRes.error) {
          if (isMissingSchemaError(fallbackEventsRes.error, 'group_events')) {
            isEventsMissing = true;
            setEvents([]);
          } else {
            throw fallbackEventsRes.error;
          }
        } else {
          setEvents(
            ((fallbackEventsRes.data ?? []) as Omit<GroupEvent, 'end_date' | 'participant_member_ids'>[]).map(
              (ev) => ({
                ...ev,
                end_date: null,
                participant_member_ids: null,
              })
            )
          );
        }
      } else if (isMissingSchemaError(eventsRes.error, 'group_events')) {
        isEventsMissing = true;
        setEvents([]);
      } else {
        throw eventsRes.error;
      }
    } else {
      setEvents(
        ((eventsRes.data ?? []) as GroupEvent[]).map((ev) => ({
          ...ev,
          end_date: ev.end_date ?? null,
          participant_member_ids: Array.isArray(ev.participant_member_ids)
            ? ev.participant_member_ids
            : null,
        }))
      );
    }
    setEventsUnavailable(isEventsMissing);

    if (drawsRes.error) {
      if (isMissingSchemaError(drawsRes.error, 'event_id')) {
        const fallbackDrawsRes = await supabase
          .from('draws')
          .select(
            'id, group_id, draw_type, title, participants, winners, winner_count, excluded_previous_draw_id, created_by_user_id, created_by_name, created_at'
          )
          .eq('group_id', id)
          .order('created_at', { ascending: false });
        if (fallbackDrawsRes.error) {
          if (isMissingSchemaError(fallbackDrawsRes.error, 'draws')) {
            setDrawsUnavailable(true);
            setDraws([]);
          } else {
            throw fallbackDrawsRes.error;
          }
        } else {
          setDrawsUnavailable(false);
          setDraws(
            ((fallbackDrawsRes.data ?? []) as Omit<Draw, 'event_id'>[]).map(
              (d) => ({ ...d, event_id: null })
            )
          );
        }
      } else if (isMissingSchemaError(drawsRes.error, 'draws')) {
        setDrawsUnavailable(true);
        setDraws([]);
      } else {
        throw drawsRes.error;
      }
    } else {
      setDrawsUnavailable(false);
      setDraws(
        ((drawsRes.data ?? []) as Draw[]).map((d) => ({
          ...d,
          event_id: d.event_id ?? null,
        }))
      );
    }

    if (secretSantasRes.error) {
      if (isMissingSchemaError(secretSantasRes.error, 'secret_santas')) {
        setSecretSantasUnavailable(true);
        setSecretSantas([]);
        setSecretSantaHints([]);
      } else {
        throw secretSantasRes.error;
      }
    } else {
      const loadedGames = (secretSantasRes.data ?? []) as SecretSanta[];
      setSecretSantasUnavailable(false);
      setSecretSantas(loadedGames);

      const gameIds = loadedGames.map((g) => g.id);
      if (gameIds.length > 0) {
        const { data: hintsData, error: hintsError } = await supabase
          .from('secret_santa_hints')
          .select('secret_santa_id, member_id, hint_text, updated_at')
          .in('secret_santa_id', gameIds);

        if (hintsError) {
          if (isMissingSchemaError(hintsError, 'secret_santa_hints')) {
            setSecretSantaHints([]);
          } else {
            throw hintsError;
          }
        } else {
          setSecretSantaHints((hintsData ?? []) as SecretSantaHint[]);
        }
      } else {
        setSecretSantaHints([]);
      }
    }

    if (gameMatchesRes.error) {
      if (isMissingSchemaError(gameMatchesRes.error, 'game_matches')) {
        setGameMatchesUnavailable(true);
        setGameMatches([]);
      } else {
        throw gameMatchesRes.error;
      }
    } else {
      setGameMatchesUnavailable(false);
      setGameMatches((gameMatchesRes.data ?? []) as GameMatch[]);
    }

    let loadedTournaments: Tournament[] = [];
    let isTournamentsMissing = false;

    if (tournamentsRes.error) {
      if (isMissingSchemaError(tournamentsRes.error, 'champion_entrant_ids')) {
        const v16TournamentsRes = await supabase
          .from('tournaments')
          .select(
            'id, group_id, event_id, name, game_name, game_key, mode, entry_type, status, seeding, bracket_style, has_third_place, grand_final_reset, format_settings, current_stage, standings, bracket_size, total_rounds, entrants, champion_entrant_id, played_at, note, created_by_member_id, created_by_user_id, created_by_name, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('played_at', { ascending: false })
          .order('created_at', { ascending: false });

        if (!v16TournamentsRes.error) {
          loadedTournaments = (
            (v16TournamentsRes.data ?? []) as Omit<
              Tournament,
              'champion_entrant_ids'
            >[]
          ).map((t) => ({
            ...t,
            champion_entrant_ids: t.champion_entrant_id
              ? [t.champion_entrant_id]
              : null,
            created_by_member_id: t.created_by_member_id ?? null,
            bracket_style: t.bracket_style ?? 'single',
            has_third_place: Boolean(t.has_third_place),
            grand_final_reset: t.grand_final_reset ?? true,
            format_settings: t.format_settings ?? {},
            current_stage: t.current_stage ?? 'main',
            standings: t.standings ?? null,
          }));
        } else if (
          isMissingSchemaError(v16TournamentsRes.error, 'format_settings') ||
          isMissingSchemaError(v16TournamentsRes.error, 'current_stage') ||
          isMissingSchemaError(v16TournamentsRes.error, 'standings') ||
          isMissingSchemaError(
            v16TournamentsRes.error,
            'created_by_member_id'
          ) ||
          isMissingSchemaError(v16TournamentsRes.error, 'bracket_style') ||
          isMissingSchemaError(v16TournamentsRes.error, 'has_third_place') ||
          isMissingSchemaError(v16TournamentsRes.error, 'grand_final_reset')
        ) {
          const fallbackTournamentsRes = await supabase
            .from('tournaments')
            .select(
              'id, group_id, event_id, name, game_name, game_key, mode, entry_type, status, seeding, bracket_size, total_rounds, entrants, champion_entrant_id, played_at, note, created_by_user_id, created_by_name, created_at, updated_at'
            )
            .eq('group_id', id)
            .order('played_at', { ascending: false })
            .order('created_at', { ascending: false });

          if (fallbackTournamentsRes.error) {
            if (
              isMissingSchemaError(fallbackTournamentsRes.error, 'tournaments')
            ) {
              isTournamentsMissing = true;
            } else {
              throw fallbackTournamentsRes.error;
            }
          } else {
            loadedTournaments = (
              (fallbackTournamentsRes.data ?? []) as Omit<
                Tournament,
                | 'champion_entrant_ids'
                | 'created_by_member_id'
                | 'bracket_style'
                | 'has_third_place'
                | 'grand_final_reset'
                | 'format_settings'
                | 'current_stage'
                | 'standings'
              >[]
            ).map((t) => ({
              ...t,
              champion_entrant_ids: t.champion_entrant_id
                ? [t.champion_entrant_id]
                : null,
              created_by_member_id: null,
              bracket_style: 'single',
              has_third_place: false,
              grand_final_reset: true,
              format_settings: {},
              current_stage: 'main',
              standings: null,
            }));
          }
        } else if (isMissingSchemaError(v16TournamentsRes.error, 'tournaments')) {
          isTournamentsMissing = true;
        } else {
          throw v16TournamentsRes.error;
        }
      } else if (
        isMissingSchemaError(tournamentsRes.error, 'format_settings') ||
        isMissingSchemaError(tournamentsRes.error, 'current_stage') ||
        isMissingSchemaError(tournamentsRes.error, 'standings') ||
        isMissingSchemaError(tournamentsRes.error, 'created_by_member_id') ||
        isMissingSchemaError(tournamentsRes.error, 'bracket_style') ||
        isMissingSchemaError(tournamentsRes.error, 'has_third_place') ||
        isMissingSchemaError(tournamentsRes.error, 'grand_final_reset')
      ) {
        const fallbackTournamentsRes = await supabase
          .from('tournaments')
          .select(
            'id, group_id, event_id, name, game_name, game_key, mode, entry_type, status, seeding, bracket_size, total_rounds, entrants, champion_entrant_id, played_at, note, created_by_user_id, created_by_name, created_at, updated_at'
          )
          .eq('group_id', id)
          .order('played_at', { ascending: false })
          .order('created_at', { ascending: false });

        if (fallbackTournamentsRes.error) {
          if (isMissingSchemaError(fallbackTournamentsRes.error, 'tournaments')) {
            isTournamentsMissing = true;
          } else {
            throw fallbackTournamentsRes.error;
          }
        } else {
          loadedTournaments = (
            (fallbackTournamentsRes.data ?? []) as Omit<
              Tournament,
              | 'champion_entrant_ids'
              | 'created_by_member_id'
              | 'bracket_style'
              | 'has_third_place'
              | 'grand_final_reset'
              | 'format_settings'
              | 'current_stage'
              | 'standings'
            >[]
          ).map((t) => ({
            ...t,
            champion_entrant_ids: t.champion_entrant_id
              ? [t.champion_entrant_id]
              : null,
            created_by_member_id: null,
            bracket_style: 'single',
            has_third_place: false,
            grand_final_reset: true,
            format_settings: {},
            current_stage: 'main',
            standings: null,
          }));
        }
      } else if (isMissingSchemaError(tournamentsRes.error, 'tournaments')) {
        isTournamentsMissing = true;
      } else {
        throw tournamentsRes.error;
      }
    } else {
      loadedTournaments = ((tournamentsRes.data ?? []) as Tournament[]).map(
        (t) => ({
          ...t,
          champion_entrant_ids:
            t.champion_entrant_ids ??
            (t.champion_entrant_id ? [t.champion_entrant_id] : null),
          created_by_member_id: t.created_by_member_id ?? null,
          bracket_style: t.bracket_style ?? 'single',
          has_third_place: Boolean(t.has_third_place),
          grand_final_reset: t.grand_final_reset ?? true,
          format_settings: t.format_settings ?? {},
          current_stage: t.current_stage ?? 'main',
          standings: t.standings ?? null,
        })
      );
    }

    if (isTournamentsMissing) {
      setTournamentsUnavailable(true);
      setTournaments([]);
      setTournamentMatches([]);
    } else {
      setTournamentsUnavailable(false);
      setTournaments(loadedTournaments);

      const matchBearingIds = loadedTournaments
        .filter(
          (t) =>
            t.mode === 'bracket' ||
            t.mode === 'league' ||
            t.mode === 'swiss' ||
            t.mode === 'groups_knockout'
        )
        .map((t) => t.id);

      if (matchBearingIds.length > 0) {
        const { data: tmData, error: tmError } = await supabase
          .from('tournament_matches')
          .select(
            'id, tournament_id, group_id, bracket_side, group_index, round, match_index, entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye, score_a, score_b, best_of, games, winner_entrant_id, is_bye, is_draw, status, updated_at'
          )
          .in('tournament_id', matchBearingIds)
          .order('round', { ascending: true })
          .order('match_index', { ascending: true });

        if (tmError) {
          if (
            isMissingSchemaError(tmError, 'games') ||
            isMissingSchemaError(tmError, 'group_index') ||
            isMissingSchemaError(tmError, 'best_of')
          ) {
            const { data: v16TmData, error: v16TmError } = await supabase
              .from('tournament_matches')
              .select(
                'id, tournament_id, group_id, bracket_side, group_index, round, match_index, entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye, score_a, score_b, best_of, winner_entrant_id, is_bye, is_draw, status, updated_at'
              )
              .in('tournament_id', matchBearingIds)
              .order('round', { ascending: true })
              .order('match_index', { ascending: true });

            if (!v16TmError) {
              setTournamentMatches(
                (
                  (v16TmData ?? []) as Omit<TournamentMatch, 'games'>[]
                ).map((m) => ({
                  ...m,
                  bracket_side: m.bracket_side ?? 'winners',
                  group_index: m.group_index ?? null,
                  slot_a_is_bye: Boolean(m.slot_a_is_bye),
                  slot_b_is_bye: Boolean(m.slot_b_is_bye),
                  is_draw: Boolean(m.is_draw),
                  best_of: m.best_of ?? null,
                  games: [],
                }))
              );
            } else {
              const { data: v14TmData, error: v14TmError } = await supabase
                .from('tournament_matches')
                .select(
                  'id, tournament_id, group_id, bracket_side, round, match_index, entrant_a_id, entrant_b_id, slot_a_is_bye, slot_b_is_bye, score_a, score_b, winner_entrant_id, is_bye, is_draw, status, updated_at'
                )
                .in('tournament_id', matchBearingIds)
                .order('round', { ascending: true })
                .order('match_index', { ascending: true });

              if (!v14TmError) {
                setTournamentMatches(
                  (
                    (v14TmData ?? []) as Omit<
                      TournamentMatch,
                      'best_of' | 'group_index' | 'games'
                    >[]
                  ).map((m) => ({
                    ...m,
                    bracket_side: m.bracket_side ?? 'winners',
                    group_index: null,
                    slot_a_is_bye: Boolean(m.slot_a_is_bye),
                    slot_b_is_bye: Boolean(m.slot_b_is_bye),
                    is_draw: Boolean(m.is_draw),
                    best_of: null,
                    games: [],
                  }))
                );
              } else if (
                isMissingSchemaError(v14TmError, 'is_draw') ||
                isMissingSchemaError(v14TmError, 'bracket_side') ||
                isMissingSchemaError(v14TmError, 'slot_a_is_bye') ||
                isMissingSchemaError(v14TmError, 'slot_b_is_bye')
              ) {
                const { data: fallbackTmData, error: fallbackTmError } =
                  await supabase
                    .from('tournament_matches')
                    .select(
                      'id, tournament_id, group_id, round, match_index, entrant_a_id, entrant_b_id, score_a, score_b, winner_entrant_id, is_bye, status, updated_at'
                    )
                    .in('tournament_id', matchBearingIds)
                    .order('round', { ascending: true })
                    .order('match_index', { ascending: true });

                if (fallbackTmError) {
                  if (
                    isMissingSchemaError(fallbackTmError, 'tournament_matches')
                  ) {
                    setTournamentMatches([]);
                  } else {
                    throw fallbackTmError;
                  }
                } else {
                  setTournamentMatches(
                    (
                      (fallbackTmData ?? []) as Omit<
                        TournamentMatch,
                        | 'bracket_side'
                        | 'group_index'
                        | 'slot_a_is_bye'
                        | 'slot_b_is_bye'
                        | 'is_draw'
                        | 'best_of'
                        | 'games'
                      >[]
                    ).map((m) => ({
                      ...m,
                      bracket_side: 'winners',
                      group_index: null,
                      slot_a_is_bye: m.is_bye && m.entrant_a_id === null,
                      slot_b_is_bye: m.is_bye && m.entrant_b_id === null,
                      is_draw: false,
                      best_of: null,
                      games: [],
                    }))
                  );
                }
              } else if (
                isMissingSchemaError(v14TmError, 'tournament_matches')
              ) {
                setTournamentMatches([]);
              } else {
                throw v14TmError;
              }
            }
          } else if (
            isMissingSchemaError(tmError, 'is_draw') ||
            isMissingSchemaError(tmError, 'bracket_side') ||
            isMissingSchemaError(tmError, 'slot_a_is_bye') ||
            isMissingSchemaError(tmError, 'slot_b_is_bye')
          ) {
            const { data: fallbackTmData, error: fallbackTmError } =
              await supabase
                .from('tournament_matches')
                .select(
                  'id, tournament_id, group_id, round, match_index, entrant_a_id, entrant_b_id, score_a, score_b, winner_entrant_id, is_bye, status, updated_at'
                )
                .in('tournament_id', matchBearingIds)
                .order('round', { ascending: true })
                .order('match_index', { ascending: true });

            if (fallbackTmError) {
              if (isMissingSchemaError(fallbackTmError, 'tournament_matches')) {
                setTournamentMatches([]);
              } else {
                throw fallbackTmError;
              }
            } else {
              setTournamentMatches(
                (
                  (fallbackTmData ?? []) as Omit<
                    TournamentMatch,
                    | 'bracket_side'
                    | 'group_index'
                    | 'slot_a_is_bye'
                    | 'slot_b_is_bye'
                    | 'is_draw'
                    | 'best_of'
                    | 'games'
                  >[]
                ).map((m) => ({
                  ...m,
                  bracket_side: 'winners',
                  group_index: null,
                  slot_a_is_bye: m.is_bye && m.entrant_a_id === null,
                  slot_b_is_bye: m.is_bye && m.entrant_b_id === null,
                  is_draw: false,
                  best_of: null,
                  games: [],
                }))
              );
            }
          } else if (isMissingSchemaError(tmError, 'tournament_matches')) {
            setTournamentMatches([]);
          } else {
            throw tmError;
          }
        } else {
          setTournamentMatches(
            ((tmData ?? []) as TournamentMatch[]).map((m) => ({
              ...m,
              bracket_side: m.bracket_side ?? 'winners',
              group_index: m.group_index ?? null,
              slot_a_is_bye: Boolean(m.slot_a_is_bye),
              slot_b_is_bye: Boolean(m.slot_b_is_bye),
              is_draw: Boolean(m.is_draw),
              best_of: m.best_of ?? null,
              games: Array.isArray(m.games) ? m.games : [],
            }))
          );
        }
      } else {
        setTournamentMatches([]);
      }
    }

    const expenseIds = rawExpenses.map((e) => e.id);

    let splitsByExpense = new Map<string, ExpenseSplit[]>();
    if (expenseIds.length > 0) {
      const { data: splitsData, error: splitsError } = await supabase
        .from('expense_splits')
        .select('expense_id, member_id, owed_cents, expression')
        .in('expense_id', expenseIds);

      if (splitsError) throw splitsError;

      splitsByExpense = new Map<string, ExpenseSplit[]>();
      for (const split of (splitsData ?? []) as ExpenseSplit[]) {
        const list = splitsByExpense.get(split.expense_id) ?? [];
        list.push(split);
        splitsByExpense.set(split.expense_id, list);
      }
    }

    const hydratedExpenses: ExpenseWithSplits[] = rawExpenses.map((exp) => ({
      ...exp,
      splits: splitsByExpense.get(exp.id) ?? [],
    }));

    setNotFoundError(false);
    setGroup(groupData as Group);
    setMembers((membersRes.data ?? []) as Member[]);
    setExpenses(hydratedExpenses);
    setSettlements((settlementsRes.data ?? []) as Settlement[]);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      if (!groupId) {
        setNotFoundError(true);
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);
        const session = await ensureAnonymousSession();
        if (cancelled) return;

        setUserId(session.user.id);
        await loadGroupData(groupId);
      } catch (err) {
        if (cancelled) return;
        setError(getErrorMessage(err, 'No se pudo cargar el grupo.'));
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    init();

    return () => {
      cancelled = true;
    };
  }, [groupId, loadGroupData]);

  useEffect(() => {
    setError(null);
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [pathname]);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'active'),
    [members]
  );

  const mySeat = useMemo(
    () =>
      activeMembers.find((m) => m.user_id !== null && m.user_id === userId) ??
      null,
    [activeMembers, userId]
  );

  const isAdmin = mySeat?.role === 'admin';

  const reload = useCallback(async () => {
    if (!groupId) return;
    await loadGroupData(groupId);
  }, [groupId, loadGroupData]);

  const handleMemberAdded = useCallback((added: Member) => {
    setMembers((prev) => [...prev, added]);
  }, []);

  const handleMemberUpdated = useCallback((updated: Member) => {
    setMembers((prev) =>
      prev.map((m) => (m.id === updated.id ? updated : m))
    );
  }, []);

  const handlePublicViewChanged = useCallback((isPublicView: boolean) => {
    setGroup((prev) =>
      prev ? { ...prev, is_public_view: isPublicView } : prev
    );
  }, []);

  const handleEventCreated = useCallback((created: GroupEvent) => {
    const normalized: GroupEvent = {
      ...created,
      end_date: created.end_date ?? null,
      participant_member_ids: Array.isArray(created.participant_member_ids)
        ? created.participant_member_ids
        : null,
    };
    setEventsUnavailable(false);
    setEvents((prev) => {
      const next = [normalized, ...prev.filter((e) => e.id !== normalized.id)];
      return next.sort((a, b) => {
        if (a.event_date && b.event_date && a.event_date !== b.event_date) {
          return b.event_date.localeCompare(a.event_date);
        }
        if (a.event_date && !b.event_date) return -1;
        if (!a.event_date && b.event_date) return 1;
        return b.created_at.localeCompare(a.created_at);
      });
    });
  }, []);

  const handleDrawCreated = useCallback((created: Draw) => {
    const normalized: Draw = {
      ...created,
      event_id: created.event_id ?? null,
    };
    setDrawsUnavailable(false);
    setDraws((prev) => [
      normalized,
      ...prev.filter((d) => d.id !== normalized.id),
    ]);
  }, []);

  const handleDrawDeleted = useCallback((drawId: string) => {
    setDraws((prev) => prev.filter((d) => d.id !== drawId));
  }, []);

  const handleSecretSantaCreated = useCallback((created: SecretSanta) => {
    setSecretSantasUnavailable(false);
    setSecretSantas((prev) => [
      created,
      ...prev.filter((g) => g.id !== created.id),
    ]);
  }, []);

  const handleSecretSantaDeleted = useCallback((secretSantaId: string) => {
    setSecretSantas((prev) => prev.filter((g) => g.id !== secretSantaId));
    setSecretSantaHints((prev) =>
      prev.filter((h) => h.secret_santa_id !== secretSantaId)
    );
  }, []);

  const handleSecretSantaHintSaved = useCallback(
    (secretSantaId: string, memberId: string, hint: SecretSantaHint | null) => {
      setSecretSantaHints((prev) => {
        const filtered = prev.filter(
          (h) =>
            !(h.secret_santa_id === secretSantaId && h.member_id === memberId)
        );
        return hint ? [...filtered, hint] : filtered;
      });
    },
    []
  );

  const handleGameMatchSaved = useCallback((saved: GameMatch) => {
    setGameMatchesUnavailable(false);
    setGameMatches((prev) => {
      const next = [saved, ...prev.filter((m) => m.id !== saved.id)];
      return next.sort((a, b) => {
        const dateDiff = b.played_at.localeCompare(a.played_at);
        if (dateDiff !== 0) return dateDiff;
        return b.created_at.localeCompare(a.created_at);
      });
    });
  }, []);

  const handleGameMatchDeleted = useCallback((matchId: string) => {
    setGameMatches((prev) => prev.filter((m) => m.id !== matchId));
  }, []);

  const handleTournamentUpdated = useCallback((updated: Tournament) => {
    const normalized: Tournament = {
      ...updated,
      champion_entrant_ids:
        updated.champion_entrant_ids ??
        (updated.champion_entrant_id ? [updated.champion_entrant_id] : null),
      created_by_member_id: updated.created_by_member_id ?? null,
      bracket_style: updated.bracket_style ?? 'single',
      has_third_place: Boolean(updated.has_third_place),
      grand_final_reset: updated.grand_final_reset ?? true,
      format_settings: updated.format_settings ?? {},
      current_stage: updated.current_stage ?? 'main',
      standings: updated.standings ?? null,
    };
    setTournamentsUnavailable(false);
    setTournaments((prev) => [
      normalized,
      ...prev.filter((t) => t.id !== normalized.id),
    ]);
  }, []);

  const handleTournamentDeleted = useCallback((tournamentId: string) => {
    setTournaments((prev) => prev.filter((t) => t.id !== tournamentId));
    setTournamentMatches((prev) =>
      prev.filter((m) => m.tournament_id !== tournamentId)
    );
  }, []);

  const handleGroupDeleted = useCallback(() => {
    setGroup(null);
    setMembers([]);
    setExpenses([]);
    setEvents([]);
    setSettlements([]);
    setDraws([]);
    setSecretSantas([]);
    setSecretSantaHints([]);
    setGameMatches([]);
    setTournaments([]);
    setTournamentMatches([]);
    router.replace('/');
  }, [router]);

  const basePath = `/g/${groupId}`;
  const normalizedPathname =
    pathname.endsWith('/') && pathname.length > 1
      ? pathname.slice(0, -1)
      : pathname;
  const backNav =
    !groupId || notFoundError || normalizedPathname === basePath
      ? { href: '/', label: 'Mis grupos' }
      : normalizedPathname.startsWith(`${basePath}/juegos/torneos/`)
        ? { href: `${basePath}/juegos`, label: 'Torneos' }
        : { href: basePath, label: 'Inicio' };
  const isHomeActive =
    pathname === basePath ||
    pathname === `${basePath}/` ||
    pathname.startsWith(`${basePath}/eventos`);
  const isGroupActive = pathname.startsWith(`${basePath}/grupo`);
  const isActivitiesActive =
    pathname.startsWith(`${basePath}/actividades`) ||
    pathname.startsWith(`${basePath}/gastos`) ||
    pathname.startsWith(`${basePath}/sorteos`) ||
    pathname.startsWith(`${basePath}/amigo-invisible`) ||
    pathname.startsWith(`${basePath}/juegos`);

  const contextValue = useMemo<GroupContextValue | null>(() => {
    if (!group) return null;
    return {
      userId,
      group,
      members,
      activeMembers,
      mySeat,
      isAdmin,
      expenses,
      events,
      eventsUnavailable,
      settlements,
      draws,
      drawsUnavailable,
      secretSantas,
      secretSantaHints,
      secretSantasUnavailable,
      gameMatches,
      gameMatchesUnavailable,
      tournaments,
      tournamentMatches,
      tournamentsUnavailable,
      error,
      setError,
      reload,
      onMemberAdded: handleMemberAdded,
      onMemberUpdated: handleMemberUpdated,
      onPublicViewChanged: handlePublicViewChanged,
      onEventCreated: handleEventCreated,
      onDrawCreated: handleDrawCreated,
      onDrawDeleted: handleDrawDeleted,
      onSecretSantaCreated: handleSecretSantaCreated,
      onSecretSantaDeleted: handleSecretSantaDeleted,
      onSecretSantaHintSaved: handleSecretSantaHintSaved,
      onGameMatchSaved: handleGameMatchSaved,
      onGameMatchDeleted: handleGameMatchDeleted,
      onTournamentUpdated: handleTournamentUpdated,
      onTournamentDeleted: handleTournamentDeleted,
      onGroupDeleted: handleGroupDeleted,
    };
  }, [
    userId,
    group,
    members,
    activeMembers,
    mySeat,
    isAdmin,
    expenses,
    events,
    eventsUnavailable,
    settlements,
    draws,
    drawsUnavailable,
    secretSantas,
    secretSantaHints,
    secretSantasUnavailable,
    gameMatches,
    gameMatchesUnavailable,
    tournaments,
    tournamentMatches,
    tournamentsUnavailable,
    error,
    reload,
    handleMemberAdded,
    handleMemberUpdated,
    handlePublicViewChanged,
    handleEventCreated,
    handleDrawCreated,
    handleDrawDeleted,
    handleSecretSantaCreated,
    handleSecretSantaDeleted,
    handleSecretSantaHintSaved,
    handleGameMatchSaved,
    handleGameMatchDeleted,
    handleTournamentUpdated,
    handleTournamentDeleted,
    handleGroupDeleted,
  ]);

  return (
    <div className="min-h-dvh text-text">
      <main
        className={`mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 pt-6 ${
          group && !loading && !notFoundError ? 'pb-28' : 'pb-8'
        }`}
      >
        <div className="mb-4">
          <Link
            href={backNav.href}
            className="inline-flex items-center gap-1.5 text-sm text-text-muted transition hover:text-text"
          >
            <span aria-hidden="true">←</span>
            {backNav.label}
          </Link>
        </div>

        {loading ? (
          <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
            Cargando grupo...
          </p>
        ) : notFoundError || !group || !contextValue ? (
          <section className="rounded-2xl border border-border bg-surface p-6 text-center">
            <h1 className="mb-2 font-display text-lg font-bold text-text">
              Grupo no disponible
            </h1>
            <p className="mb-5 text-sm text-text-muted">
              No existe o necesitas un link de invitación para entrar.
            </p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105"
            >
              Volver a mis grupos
            </Link>
          </section>
        ) : (
          <GroupContext.Provider value={contextValue}>
            <header className="mb-5">
              <h1 className="truncate font-display text-2xl font-extrabold tracking-[-0.01em] text-text">
                {group.name}
              </h1>
              <p className="mt-0.5 text-xs tabular-nums text-text-muted">
                {activeMembers.length}{' '}
                {activeMembers.length === 1 ? 'integrante' : 'integrantes'}
              </p>
            </header>

            {error && (
              <div className="mb-5 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-accent-bright">
                {error}
              </div>
            )}

            <div className="flex-1">{children}</div>
          </GroupContext.Provider>
        )}
      </main>

      {group && !loading && !notFoundError && (
        <nav
          aria-label="Navegación del grupo"
          style={{
            paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))',
          }}
          className="fixed right-0 bottom-0 left-0 z-40 border-t border-border bg-bg/95 px-4 pt-2 backdrop-blur"
        >
          <div className="mx-auto grid w-full max-w-md grid-cols-3 gap-1">
            <Link
              href={basePath}
              className={`relative flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
                isHomeActive
                  ? 'text-accent-bright'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {isHomeActive && (
                <span
                  aria-hidden="true"
                  className="absolute -top-2 h-0.5 w-6 rounded-full bg-accent-bright shadow-[0_0_8px_var(--accent-bright)]"
                />
              )}
              <HomeNavIcon active={isHomeActive} />
              <span>Inicio</span>
            </Link>

            <Link
              href={`${basePath}/actividades`}
              className={`relative flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
                isActivitiesActive
                  ? 'text-accent-bright'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {isActivitiesActive && (
                <span
                  aria-hidden="true"
                  className="absolute -top-2 h-0.5 w-6 rounded-full bg-accent-bright shadow-[0_0_8px_var(--accent-bright)]"
                />
              )}
              <ActivitiesNavIcon active={isActivitiesActive} />
              <span>Actividades</span>
            </Link>

            <Link
              href={`${basePath}/grupo`}
              className={`relative flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
                isGroupActive
                  ? 'text-accent-bright'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {isGroupActive && (
                <span
                  aria-hidden="true"
                  className="absolute -top-2 h-0.5 w-6 rounded-full bg-accent-bright shadow-[0_0_8px_var(--accent-bright)]"
                />
              )}
              <GroupNavIcon active={isGroupActive} />
              <span>Grupo</span>
            </Link>
          </div>
        </nav>
      )}
    </div>
  );
}
