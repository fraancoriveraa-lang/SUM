'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { BalancesTab } from '../../../components/expenses/BalancesTab';
import { ExpensesTab } from '../../../components/expenses/ExpensesTab';
import { InviteCard } from '../../../components/group/InviteCard';
import { MembersSection } from '../../../components/group/MembersSection';
import {
  calculateBalances,
  calculateMinimumTransfers,
} from '../../../lib/money';
import { ensureAnonymousSession, supabase } from '../../../lib/supabase';
import type {
  Expense,
  ExpenseSplit,
  ExpenseWithSplits,
  Group,
  Member,
  Settlement,
} from '../../../lib/types';
import { getErrorMessage } from '../../../lib/utils';

type HubTab = 'expenses' | 'balances' | 'group';

function GroupHubContent() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const groupId = typeof params.id === 'string' ? params.id : '';

  const [userId, setUserId] = useState<string | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [expenses, setExpenses] = useState<ExpenseWithSplits[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);

  const [activeTab, setActiveTab] = useState<HubTab>('expenses');
  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadGroupData = useCallback(async (id: string) => {
    if (!supabase || !id) return;

    const { data: groupData, error: groupError } = await supabase
      .from('groups')
      .select('id, name, icon, invite_code, currency, is_public_view, created_at')
      .eq('id', id)
      .maybeSingle();

    if (groupError) throw groupError;

    if (!groupData) {
      setGroup(null);
      setMembers([]);
      setExpenses([]);
      setSettlements([]);
      setNotFoundError(true);
      return;
    }

    // Columnas explícitas sin claim_token; traemos activos y archivados para historial y saldos
    const [membersRes, expensesRes, settlementsRes] = await Promise.all([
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
          'id, group_id, paid_by_member_id, created_by_user_id, updated_by_user_id, title, amount_cents, split_type, expense_date, created_at, updated_at'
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
    ]);

    if (membersRes.error) throw membersRes.error;
    if (expensesRes.error) throw expensesRes.error;
    if (settlementsRes.error) throw settlementsRes.error;

    const rawExpenses = (expensesRes.data ?? []) as Expense[];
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

  const pendingTransfersCount = useMemo(() => {
    const balances = calculateBalances(
      members.map((m) => m.id),
      expenses,
      settlements
    );
    return calculateMinimumTransfers(balances).length;
  }, [members, expenses, settlements]);

  const handleReload = useCallback(async () => {
    if (!groupId) return;
    await loadGroupData(groupId);
  }, [groupId, loadGroupData]);

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-6">
        <div className="mb-5">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-sm text-zinc-400 transition hover:text-zinc-100"
          >
            <span aria-hidden="true">←</span>
            Mis grupos
          </Link>
        </div>

        {loading ? (
          <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
            Cargando grupo...
          </p>
        ) : notFoundError || !group ? (
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 text-center">
            <h1 className="mb-2 text-lg font-semibold">
              No podés entrar a este grupo
            </h1>
            <p className="mb-5 text-sm text-zinc-400">
              Puede que no exista o que todavía no te hayas sumado con su link
              de invitación.
            </p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white"
            >
              Volver a mis grupos
            </Link>
          </section>
        ) : (
          <>
            <header className="mb-5 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-2xl font-bold tracking-tight">
                  {group.name}
                </h1>
                <p className="mt-0.5 text-sm text-zinc-400">
                  {group.currency} · {activeMembers.length}{' '}
                  {activeMembers.length === 1 ? 'integrante' : 'integrantes'}
                </p>
              </div>
              <span className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-zinc-300">
                {group.invite_code}
              </span>
            </header>

            <nav
              aria-label="Secciones del grupo"
              className="mb-5 grid grid-cols-3 gap-1.5 rounded-2xl border border-zinc-800 bg-zinc-900 p-1.5"
            >
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setActiveTab('expenses');
                }}
                className={`rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'expenses'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Gastos
                {expenses.length > 0 && (
                  <span className="ml-1 opacity-70">({expenses.length})</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setActiveTab('balances');
                }}
                className={`rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'balances'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Saldos
                {pendingTransfersCount > 0 && (
                  <span
                    className={`ml-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${
                      activeTab === 'balances'
                        ? 'bg-emerald-600'
                        : 'bg-emerald-400'
                    }`}
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setActiveTab('group');
                }}
                className={`rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                  activeTab === 'group'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Grupo
              </button>
            </nav>

            {error && (
              <div className="mb-5 rounded-xl border border-red-900/60 bg-red-950/50 px-4 py-3 text-sm text-red-200">
                {error}
              </div>
            )}

            {activeTab === 'expenses' && (
              <ExpensesTab
                groupId={group.id}
                currency={group.currency}
                userId={userId}
                isAdmin={isAdmin}
                mySeatId={mySeat?.id ?? null}
                members={members}
                expenses={expenses}
                onReload={handleReload}
                onError={setError}
                onGoToGroupTab={() => setActiveTab('group')}
              />
            )}

            {activeTab === 'balances' && (
              <BalancesTab
                groupId={group.id}
                currency={group.currency}
                userId={userId}
                isAdmin={isAdmin}
                mySeatId={mySeat?.id ?? null}
                members={members}
                expenses={expenses}
                settlements={settlements}
                onReload={handleReload}
                onError={setError}
              />
            )}

            {activeTab === 'group' && (
              <div className="space-y-6">
                <InviteCard group={group} onError={setError} />
                <MembersSection
                  group={group}
                  allMembers={members}
                  activeMembers={activeMembers}
                  expenses={expenses}
                  settlements={settlements}
                  mySeat={mySeat}
                  isAdmin={isAdmin}
                  onMemberAdded={(added) =>
                    setMembers((prev) => [...prev, added])
                  }
                  onMemberUpdated={(updated) =>
                    setMembers((prev) =>
                      prev.map((m) => (m.id === updated.id ? updated : m))
                    )
                  }
                  onPublicViewChanged={(isPublic) =>
                    setGroup((prev) =>
                      prev ? { ...prev, is_public_view: isPublic } : prev
                    )
                  }
                  onGroupDeleted={() => {
                    setGroup(null);
                    setMembers([]);
                    setExpenses([]);
                    setSettlements([]);
                    router.replace('/');
                  }}
                  onReload={handleReload}
                  onError={setError}
                />
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default function GroupHubPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-zinc-950 text-zinc-100">
          <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-6">
            <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
              Cargando grupo...
            </p>
          </main>
        </div>
      }
    >
      <GroupHubContent />
    </Suspense>
  );
}
