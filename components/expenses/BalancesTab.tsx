'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  calculateBalances,
  calculateMinimumTransfers,
  centsToInputValue,
  formatMoney,
  formatTimestampDate,
  parseMoneyToCents,
} from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  ExpenseWithSplits,
  Member,
  Settlement,
  SuggestedTransfer,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';

type BalancesTabProps = {
  groupId: string;
  currency: string;
  userId: string | null;
  isAdmin: boolean;
  mySeatId: string | null;
  members: Member[];
  expenses: ExpenseWithSplits[];
  settlements: Settlement[];
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
};

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 shrink-0 text-text-muted transition-transform ${
        open ? 'rotate-180' : ''
      }`}
    >
      <path d="M5 8l5 5 5-5" />
    </svg>
  );
}

export function BalancesTab({
  groupId,
  currency,
  userId,
  isAdmin,
  mySeatId,
  members,
  expenses,
  settlements,
  onReload,
  onError,
}: BalancesTabProps) {
  const [copiedAliasKey, setCopiedAliasKey] = useState<string | null>(null);

  const [settlingKey, setSettlingKey] = useState<string | null>(null);
  const [settleAmountRaw, setSettleAmountRaw] = useState('');
  const [savingSettlement, setSavingSettlement] = useState(false);

  const [showManualForm, setShowManualForm] = useState(false);
  const [manualFromId, setManualFromId] = useState('');
  const [manualToId, setManualToId] = useState('');
  const [manualAmountRaw, setManualAmountRaw] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  const [settlementToDelete, setSettlementToDelete] =
    useState<Settlement | null>(null);
  const [deletingSettlement, setDeletingSettlement] = useState(false);

  const [showSettlements, setShowSettlements] = useState(false);
  const [showHistoricalSummary, setShowHistoricalSummary] = useState(false);

  const memberById = useMemo(() => {
    const map = new Map<string, Member>();
    for (const member of members) {
      map.set(member.id, member);
    }
    return map;
  }, [members]);

  const balances = useMemo(
    () =>
      calculateBalances(
        members.map((m) => m.id),
        expenses,
        settlements
      ),
    [members, expenses, settlements]
  );

  const transfers = useMemo(
    () => calculateMinimumTransfers(balances),
    [balances]
  );

  const visibleBalances = useMemo(() => {
    const filtered = balances.filter((b) => {
      const member = memberById.get(b.member_id);
      if (!member) return b.net_cents !== 0;
      return member.status === 'active' || b.net_cents !== 0;
    });

    return filtered.sort((a, b) => {
      if (a.net_cents !== b.net_cents) {
        if (a.net_cents > 0 && b.net_cents <= 0) return -1;
        if (b.net_cents > 0 && a.net_cents <= 0) return 1;
        if (a.net_cents < 0 && b.net_cents === 0) return -1;
        if (b.net_cents < 0 && a.net_cents === 0) return 1;
        return Math.abs(b.net_cents) - Math.abs(a.net_cents);
      }
      const nameA = memberById.get(a.member_id)?.display_name ?? '';
      const nameB = memberById.get(b.member_id)?.display_name ?? '';
      return nameA.localeCompare(nameB);
    });
  }, [balances, memberById]);

  const manualSelectableMembers = useMemo(() => {
    const nonZeroIds = new Set(
      balances.filter((b) => b.net_cents !== 0).map((b) => b.member_id)
    );
    return members.filter(
      (m) => m.status === 'active' || nonZeroIds.has(m.id)
    );
  }, [members, balances]);

  const totalSpentCents = useMemo(
    () => expenses.reduce((acc, exp) => acc + Math.trunc(exp.amount_cents), 0),
    [expenses]
  );

  const historicalBalances = useMemo(() => {
    return balances
      .filter(
        (b) =>
          b.paid_cents > 0 ||
          b.owed_cents > 0 ||
          b.sent_cents > 0 ||
          b.received_cents > 0 ||
          b.net_cents !== 0
      )
      .sort((a, b) => {
        const nameA = memberById.get(a.member_id)?.display_name ?? '';
        const nameB = memberById.get(b.member_id)?.display_name ?? '';
        return nameA.localeCompare(nameB);
      });
  }, [balances, memberById]);

  function getDisplayName(memberId: string): string {
    const member = memberById.get(memberId);
    if (!member) return 'Integrante';
    return member.status === 'archived'
      ? `${member.display_name} (archivado)`
      : member.display_name;
  }

  async function handleCopyAlias(key: string, alias: string) {
    const ok = await copyText(alias);
    if (ok) {
      setCopiedAliasKey(key);
      setTimeout(() => {
        setCopiedAliasKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  }

  function startSettlingTransfer(key: string, transfer: SuggestedTransfer) {
    onError(null);
    setSettlingKey(key);
    setSettleAmountRaw(centsToInputValue(transfer.amount_cents));
  }

  async function handleConfirmSuggestedSettlement(
    e: FormEvent<HTMLFormElement>,
    transfer: SuggestedTransfer
  ) {
    e.preventDefault();
    if (!supabase) return;

    const amountCents = parseMoneyToCents(settleAmountRaw);
    if (amountCents === null || amountCents <= 0) {
      onError('Ingresa un monto mayor a cero.');
      return;
    }

    try {
      setSavingSettlement(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('record_settlement', {
        p_group_id: groupId,
        p_from_member_id: transfer.from_member_id,
        p_to_member_id: transfer.to_member_id,
        p_amount_cents: amountCents,
      });

      if (rpcError) throw rpcError;

      setSettlingKey(null);
      setSettleAmountRaw('');
      await onReload();
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo registrar el pago.'));
    } finally {
      setSavingSettlement(false);
    }
  }

  function openManualForm() {
    onError(null);
    const defaultFrom = mySeatId ?? manualSelectableMembers[0]?.id ?? '';
    const defaultTo =
      manualSelectableMembers.find((m) => m.id !== defaultFrom)?.id ?? '';
    setManualFromId(defaultFrom);
    setManualToId(defaultTo);
    setManualAmountRaw('');
    setShowManualForm(true);
  }

  async function handleManualSettlement(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    if (!manualFromId || !manualToId) {
      onError('Selecciona quién pagó y quién recibió.');
      return;
    }
    if (manualFromId === manualToId) {
      onError('Quien paga y quien recibe deben ser personas distintas.');
      return;
    }

    const amountCents = parseMoneyToCents(manualAmountRaw);
    if (amountCents === null || amountCents <= 0) {
      onError('Ingresa un monto mayor a cero.');
      return;
    }

    try {
      setSavingManual(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('record_settlement', {
        p_group_id: groupId,
        p_from_member_id: manualFromId,
        p_to_member_id: manualToId,
        p_amount_cents: amountCents,
      });

      if (rpcError) throw rpcError;

      setShowManualForm(false);
      setManualAmountRaw('');
      await onReload();
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo registrar el pago.'));
    } finally {
      setSavingManual(false);
    }
  }

  function canDeleteSettlement(settlement: Settlement): boolean {
    if (isAdmin) return true;
    return userId !== null && settlement.created_by_user_id === userId;
  }

  async function handleConfirmDeleteSettlement() {
    if (!supabase || !settlementToDelete) return;

    try {
      setDeletingSettlement(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_settlement', {
        p_settlement_id: settlementToDelete.id,
      });

      if (rpcError) throw rpcError;

      setSettlementToDelete(null);
      await onReload();
    } catch (err) {
      setSettlementToDelete(null);
      onError(getErrorMessage(err, 'No se pudo eliminar el pago.'));
    } finally {
      setDeletingSettlement(false);
    }
  }

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-bold text-text-muted">
              Por saldar
            </h2>
            {transfers.length > 0 && (
              <span className="text-xs tabular-nums text-text-muted">
                ({transfers.length})
              </span>
            )}
          </div>
          <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-text-muted">
            Moneda: {currency}
          </span>
        </div>

        {transfers.length === 0 ? (
          <div className="rounded-2xl border border-positive/30 bg-positive/10 px-4 py-5 text-center">
            <p className="font-display text-sm font-bold text-positive">
              Todo saldado
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {transfers.map((transfer) => {
              const key = `${transfer.from_member_id}->${transfer.to_member_id}`;
              const fromMember = memberById.get(transfer.from_member_id);
              const toMember = memberById.get(transfer.to_member_id);
              const isSettling = settlingKey === key;

              return (
                <li
                  key={key}
                  className="rounded-2xl border border-border bg-surface p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <MemberAvatar
                        name={fromMember?.display_name ?? 'Integrante'}
                        seed={transfer.from_member_id}
                        size="xs"
                        claimed={
                          fromMember ? fromMember.user_id !== null : true
                        }
                      />
                      <p className="truncate text-sm text-text">
                        <strong className="font-semibold">
                          {getDisplayName(transfer.from_member_id)}
                        </strong>{' '}
                        <span className="text-text-muted">→</span>{' '}
                        <strong className="font-semibold">
                          {getDisplayName(transfer.to_member_id)}
                        </strong>
                      </p>
                    </div>
                    <span className="shrink-0 font-display text-sm font-bold tabular-nums text-text">
                      {formatMoney(transfer.amount_cents, currency)}
                    </span>
                  </div>

                  {toMember?.payment_alias && (
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-bg/70 px-3 py-1.5">
                      <span className="truncate font-mono text-xs text-text">
                        {toMember.payment_alias}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyAlias(key, toMember.payment_alias!)
                        }
                        className="shrink-0 text-xs font-medium text-text-muted transition hover:text-accent-bright"
                      >
                        {copiedAliasKey === key ? 'Copiado' : 'Copiar alias'}
                      </button>
                    </div>
                  )}

                  {isSettling ? (
                    <form
                      onSubmit={(e) =>
                        handleConfirmSuggestedSettlement(e, transfer)
                      }
                      className="mt-3 space-y-2 border-t border-border pt-3"
                    >
                      <label
                        htmlFor={`settle-${key}`}
                        className="block text-xs text-text-muted"
                      >
                        Monto ({currency})
                      </label>
                      <input
                        id={`settle-${key}`}
                        type="text"
                        inputMode="decimal"
                        value={settleAmountRaw}
                        onChange={(e) => setSettleAmountRaw(e.target.value)}
                        className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm tabular-nums text-text focus:border-accent focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={savingSettlement}
                          className="flex-1 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                        >
                          {savingSettlement ? 'Guardando...' : 'Confirmar pago'}
                        </button>
                        <button
                          type="button"
                          disabled={savingSettlement}
                          onClick={() => setSettlingKey(null)}
                          className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text-muted transition hover:text-text"
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => startSettlingTransfer(key, transfer)}
                      className="mt-3 w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-semibold text-text transition hover:border-text-muted/50"
                    >
                      Saldar
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-text-muted">
            Saldos
          </h2>
          <span className="text-xs tabular-nums text-text-muted">
            {visibleBalances.length}
          </span>
        </div>

        <ul className="space-y-2">
          {visibleBalances.map((balance) => {
            const member = memberById.get(balance.member_id);
            const isMe = mySeatId === balance.member_id;
            const isArchived = member?.status === 'archived';
            const net = balance.net_cents;

            return (
              <li
                key={balance.member_id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <MemberAvatar
                    name={member?.display_name ?? 'Integrante'}
                    seed={balance.member_id}
                    size="sm"
                    claimed={member ? member.user_id !== null : true}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-sm font-semibold text-text">
                        {member?.display_name ?? 'Integrante'}
                      </p>
                      {isMe && (
                        <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text">
                          Tú
                        </span>
                      )}
                      {isArchived && (
                        <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                          Archivado
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="shrink-0 text-right">
                  {net > 0 ? (
                    <p className="font-display text-sm font-bold tabular-nums text-positive">
                      +{formatMoney(net, currency)}
                    </p>
                  ) : net < 0 ? (
                    <p className="font-display text-sm font-bold tabular-nums text-negative">
                      -{formatMoney(Math.abs(net), currency)}
                    </p>
                  ) : (
                    <p className="font-display text-sm font-semibold tabular-nums text-text-muted">
                      {formatMoney(0, currency)}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {manualSelectableMembers.length >= 2 && (
        <section>
          {!showManualForm ? (
            <button
              type="button"
              onClick={openManualForm}
              className="w-full rounded-2xl border border-dashed border-border bg-surface/50 px-4 py-3 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
            >
              + Registrar pago
            </button>
          ) : (
            <div className="rounded-2xl border border-border bg-surface p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-text">
                  Registrar pago
                </h3>
                <button
                  type="button"
                  onClick={() => setShowManualForm(false)}
                  className="text-xs text-text-muted hover:text-text"
                >
                  Cancelar
                </button>
              </div>

              <form onSubmit={handleManualSettlement} className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="manual-from"
                      className="mb-1 block text-xs text-text-muted"
                    >
                      Pagó
                    </label>
                    <select
                      id="manual-from"
                      value={manualFromId}
                      onChange={(e) => setManualFromId(e.target.value)}
                      className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm text-text focus:border-accent focus:outline-none"
                    >
                      {manualSelectableMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.display_name}
                          {m.status === 'archived' ? ' (archivado)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="manual-to"
                      className="mb-1 block text-xs text-text-muted"
                    >
                      Recibió
                    </label>
                    <select
                      id="manual-to"
                      value={manualToId}
                      onChange={(e) => setManualToId(e.target.value)}
                      className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm text-text focus:border-accent focus:outline-none"
                    >
                      {manualSelectableMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.display_name}
                          {m.status === 'archived' ? ' (archivado)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="manual-amount"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Monto ({currency})
                  </label>
                  <input
                    id="manual-amount"
                    type="text"
                    inputMode="decimal"
                    value={manualAmountRaw}
                    onChange={(e) => setManualAmountRaw(e.target.value)}
                    placeholder="Ej. 5000"
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2 text-sm tabular-nums text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingManual}
                  className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                >
                  {savingManual ? 'Guardando...' : 'Registrar pago'}
                </button>
              </form>
            </div>
          )}
        </section>
      )}

      {settlements.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-border bg-surface">
          <button
            type="button"
            aria-expanded={showSettlements}
            onClick={() => setShowSettlements((prev) => !prev)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-surface-elevated/40"
          >
            <span className="font-display text-sm font-bold text-text-muted">
              Pagos registrados{' '}
              <span className="font-normal tabular-nums">
                ({settlements.length})
              </span>
            </span>
            <ChevronIcon open={showSettlements} />
          </button>

          {showSettlements && (
            <ul className="space-y-2 border-t border-border p-3.5">
              {settlements.map((settlement) => {
                const canDelete = canDeleteSettlement(settlement);

                return (
                  <li
                    key={settlement.id}
                    className="rounded-xl border border-border/80 bg-bg/60 px-3.5 py-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm text-text">
                          <span className="font-medium">
                            {getDisplayName(settlement.from_member_id)}
                          </span>{' '}
                          <span className="text-text-muted">→</span>{' '}
                          <span className="font-medium">
                            {getDisplayName(settlement.to_member_id)}
                          </span>
                        </p>
                        <p className="mt-0.5 text-xs text-text-muted">
                          {formatTimestampDate(settlement.settled_at)}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="font-display text-sm font-semibold tabular-nums text-positive">
                          {formatMoney(settlement.amount_cents, currency)}
                        </span>

                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => {
                              onError(null);
                              setSettlementToDelete(settlement);
                            }}
                            className="text-[11px] font-medium text-text-muted transition hover:text-text"
                          >
                            Eliminar
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {(expenses.length > 0 || settlements.length > 0) && (
        <section className="overflow-hidden rounded-2xl border border-border bg-surface">
          <button
            type="button"
            aria-expanded={showHistoricalSummary}
            onClick={() => setShowHistoricalSummary((prev) => !prev)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-surface-elevated/40"
          >
            <span className="font-display text-sm font-bold text-text-muted">
              Resumen histórico
            </span>
            <ChevronIcon open={showHistoricalSummary} />
          </button>

          {showHistoricalSummary && (
            <div className="space-y-3 border-t border-border p-3.5">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border/80 bg-bg/60 px-3.5 py-3">
                <div>
                  <p className="text-xs font-medium text-text-muted">
                    Total gastado
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-text-muted">
                    {expenses.length}{' '}
                    {expenses.length === 1 ? 'gasto' : 'gastos'}
                  </p>
                </div>
                <p className="font-display text-base font-bold tabular-nums text-text">
                  {formatMoney(totalSpentCents, currency)}
                </p>
              </div>

              {historicalBalances.length > 0 && (
                <ul className="space-y-2.5">
                  {historicalBalances.map((balance) => {
                    const member = memberById.get(balance.member_id);
                    const isMe = mySeatId === balance.member_id;
                    const isArchived = member?.status === 'archived';
                    const net = balance.net_cents;

                    return (
                      <li
                        key={balance.member_id}
                        className="rounded-xl border border-border/80 bg-bg/60 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <MemberAvatar
                              name={member?.display_name ?? 'Integrante'}
                              seed={balance.member_id}
                              size="xs"
                              claimed={member ? member.user_id !== null : true}
                            />
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <p className="truncate text-xs font-semibold text-text">
                                {member?.display_name ?? 'Integrante'}
                              </p>
                              {isMe && (
                                <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text">
                                  Tú
                                </span>
                              )}
                              {isArchived && (
                                <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                                  Archivado
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="shrink-0 text-right">
                            <p className="text-[10px] text-text-muted">
                              Saldo neto
                            </p>
                            {net > 0 ? (
                              <p className="font-display text-xs font-bold tabular-nums text-positive">
                                +{formatMoney(net, currency)}
                              </p>
                            ) : net < 0 ? (
                              <p className="font-display text-xs font-bold tabular-nums text-negative">
                                -{formatMoney(Math.abs(net), currency)}
                              </p>
                            ) : (
                              <p className="font-display text-xs font-semibold tabular-nums text-text-muted">
                                {formatMoney(0, currency)}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-border/70 pt-2.5 text-xs tabular-nums">
                          <div>
                            <p className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                              Gastos
                            </p>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-text-muted">Pagó</span>
                                <span className="text-text">
                                  {formatMoney(balance.paid_cents, currency)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-text-muted">
                                  Su parte
                                </span>
                                <span className="text-text">
                                  {formatMoney(balance.owed_cents, currency)}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="border-l border-border/70 pl-2.5">
                            <p className="text-[10px] font-semibold tracking-wide text-text-muted uppercase">
                              Transferencias
                            </p>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-text-muted">Envió</span>
                                <span className="text-text">
                                  {formatMoney(balance.sent_cents, currency)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-text-muted">Recibió</span>
                                <span className="text-text">
                                  {formatMoney(
                                    balance.received_cents,
                                    currency
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      <ConfirmDialog
        open={settlementToDelete !== null}
        title="Eliminar pago"
        description={
          settlementToDelete
            ? `¿Seguro que quieres eliminar el pago de ${getDisplayName(settlementToDelete.from_member_id)} a ${getDisplayName(settlementToDelete.to_member_id)} por ${formatMoney(settlementToDelete.amount_cents, currency)}? Los saldos del grupo se recalcularán.`
            : ''
        }
        confirmLabel="Sí, eliminar"
        tone="danger"
        loading={deletingSettlement}
        onConfirm={handleConfirmDeleteSettlement}
        onClose={() => setSettlementToDelete(null)}
      />
    </div>
  );
}
