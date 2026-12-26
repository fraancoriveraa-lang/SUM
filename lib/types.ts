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

export type GroupEvent = {
  id: string;
  group_id: string;
  title: string;
  event_date: string | null;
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

export type DrawPersonSnapshot = {
  member_id: string;
  display_name: string;
};

export type Draw = {
  id: string;
  group_id: string;
  draw_type: 'members';
  title: string;
  participants: DrawPersonSnapshot[];
  winners: DrawPersonSnapshot[];
  winner_count: number;
  excluded_previous_draw_id: string | null;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: string;
};
