export type Group = {
  id: string;
  name: string;
  icon: string | null;
  invite_code: string;
  currency: string;
  is_public_view: boolean;
  created_at: string;
};

export type MemberRole = 'admin' | 'member';
export type MemberStatus = 'active' | 'archived';

export type Member = {
  id: string;
  group_id: string;
  user_id: string | null;
  display_name: string;
  payment_alias: string | null;
  role: MemberRole;
  status: MemberStatus;
  created_at: string;
};

export type SplitType = 'equal' | 'exact';

export type EventTimeStatus = 'ongoing' | 'upcoming' | 'past' | 'undated';

export type GroupEvent = {
  id: string;
  group_id: string;
  title: string;
  event_date: string | null;
  end_date: string | null;
  created_by_user_id: string | null;
  created_at: string;
};

export type Expense = {
  id: string;
  group_id: string;
  event_id: string | null;
  paid_by_member_id: string;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  title: string;
  amount_cents: number;
  split_type: SplitType;
  expense_date: string;
  created_at: string;
  updated_at: string;
};

export type ExpenseSplit = {
  expense_id: string;
  member_id: string;
  owed_cents: number;
  expression: string | null;
};

export type ExpenseWithSplits = Expense & {
  splits: ExpenseSplit[];
};

export type Settlement = {
  id: string;
  group_id: string;
  from_member_id: string;
  to_member_id: string;
  amount_cents: number;
  settled_at: string;
  created_by_user_id: string | null;
  created_at: string;
};

export type SplitInput = {
  member_id: string;
  owed_cents: number;
  expression?: string | null;
};

export type MemberBalance = {
  member_id: string;
  paid_cents: number;
  owed_cents: number;
  sent_cents: number;
  received_cents: number;
  net_cents: number;
};

export type EventMemberSummary = {
  member_id: string;
  paid_cents: number;
  owed_cents: number;
};

export type SuggestedTransfer = {
  from_member_id: string;
  to_member_id: string;
  amount_cents: number;
};

export type DrawType = 'members' | 'items';

export type DrawPersonSnapshot = {
  member_id: string | null;
  display_name: string;
};

export type Draw = {
  id: string;
  group_id: string;
  event_id: string | null;
  draw_type: DrawType;
  title: string;
  participants: DrawPersonSnapshot[];
  winners: DrawPersonSnapshot[];
  winner_count: number;
  excluded_previous_draw_id: string | null;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
};

export type SecretSantaParticipant = {
  member_id: string;
  display_name: string;
};

export type SecretSantaExclusion = {
  a_member_id: string;
  b_member_id: string;
};

export type SecretSanta = {
  id: string;
  group_id: string;
  event_id: string | null;
  title: string;
  budget_label: string | null;
  participants: SecretSantaParticipant[];
  exclusions: SecretSantaExclusion[];
  excluded_previous_id: string | null;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
};

export type SecretSantaHint = {
  secret_santa_id: string;
  member_id: string;
  hint_text: string;
  updated_at: string;
};

export type SecretSantaAssignmentResult = {
  receiver_member_id: string;
  receiver_name: string;
  hint_text: string | null;
};

export type GameFormat = '1v1' | 'teams' | 'ffa';
export type GameOutcome = 'win' | 'draw';

export type GameMatchPlayer = {
  member_id: string | null;
  display_name: string;
};

export type GameMatchSide = {
  id: string;
  label: string | null;
  players: GameMatchPlayer[];
  score: string | null;
  is_winner: boolean;
};

export type GameMatch = {
  id: string;
  group_id: string;
  event_id: string | null;
  game_name: string;
  game_key: string;
  format: GameFormat;
  outcome: GameOutcome;
  sides: GameMatchSide[];
  note: string | null;
  played_at: string;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
};

export type TournamentMode = 'bracket' | 'quick';
export type TournamentEntryType = 'solo' | 'team';
export type TournamentStatus = 'active' | 'completed';
export type TournamentSeeding = 'random' | 'manual';
export type TournamentBracketStyle = 'single' | 'double';
export type TournamentBracketSide =
  | 'winners'
  | 'losers'
  | 'grand_final'
  | 'grand_final_reset'
  | 'third_place';
export type TournamentMatchStatus = 'pending' | 'completed' | 'bye';

export type TournamentEntrant = {
  id: string;
  label: string | null;
  players: GameMatchPlayer[];
};

export type Tournament = {
  id: string;
  group_id: string;
  event_id: string | null;
  name: string;
  game_name: string;
  game_key: string;
  mode: TournamentMode;
  entry_type: TournamentEntryType;
  status: TournamentStatus;
  seeding: TournamentSeeding;
  bracket_style: TournamentBracketStyle;
  has_third_place: boolean;
  grand_final_reset: boolean;
  bracket_size: number | null;
  total_rounds: number | null;
  entrants: TournamentEntrant[];
  champion_entrant_id: string | null;
  played_at: string;
  note: string | null;
  created_by_member_id: string | null;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
};

export type TournamentMatch = {
  id: string;
  tournament_id: string;
  group_id: string;
  bracket_side: TournamentBracketSide;
  round: number;
  match_index: number;
  entrant_a_id: string | null;
  entrant_b_id: string | null;
  slot_a_is_bye: boolean;
  slot_b_is_bye: boolean;
  score_a: string | null;
  score_b: string | null;
  winner_entrant_id: string | null;
  is_bye: boolean;
  status: TournamentMatchStatus;
  updated_at: string;
};
