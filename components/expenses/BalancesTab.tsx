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

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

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

  // Mostrar todos los activos + archivados que todavía tengan saldo distinto de 0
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
      onError('Ingresá un monto válido mayor a cero para registrar el pago.');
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
    const defaultFrom =
      mySeatId ?? manualSelectableMembers[0]?.id ?? '';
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
      onError('Elegí quién pagó y quién recibió.');
      return;
    }
    if (manualFromId === manualToId) {
      onError('Quien paga y quien recibe tienen que ser personas distintas.');
      return;
    }

    const amountCents = parseMoneyToCents(manualAmountRaw);
    if (amountCents === null || amountCents <= 0) {
      onError('Ingresá un monto válido mayor a cero.');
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

  async function handleDeleteSettlement(settlementId: string) {
    if (!supabase) return;

    try {
      setDeletingId(settlementId);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_settlement', {
        p_settlement_id: settlementId,
      });

      if (rpcError) throw rpcError;

      setConfirmDeleteId(null);
      await onReload();
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo eliminar el pago registrado.'));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-200">
            Cómo saldar cuentas
          </h2>
          {transfers.length > 0 && (
            <span className="text-xs text-zinc-500">
              {transfers.length}{' '}
              {transfers.length === 1 ? 'pago sugerido' : 'pagos sugeridos'}
            </span>
          )}
        </div>

        {transfers.length === 0 ? (
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-5 text-center">
            <p className="text-sm font-semibold text-emerald-200">
              ¡Todo saldado!
            </p>
            <p className="mt-1 text-xs text-emerald-300/80">
              Nadie le debe plata a nadie en este grupo.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {transfers.map((transfer) => {
              const key = `${transfer.from_member_id}->${transfer.to_member_id}`;
              const toMember = memberById.get(transfer.to_member_id);
              const isSettling = settlingKey === key;

              return (
                <li
                  key={key}
                  className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-zinc-200">
                        <strong className="font-semibold text-zinc-100">
                          {getDisplayName(transfer.from_member_id)}
                        </strong>{' '}
                        <span className="text-zinc-500">→</span>{' '}
                        <strong className="font-semibold text-zinc-100">
                          {getDisplayName(transfer.to_member_id)}
                        </strong>
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-bold tabular-nums text-emerald-300">
                      {formatMoney(transfer.amount_cents, currency)}
                    </span>
                  </div>

                  {toMember?.payment_alias && (
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-zinc-950/80 px-3 py-1.5">
                      <span className="truncate font-mono text-xs text-zinc-300">
                        {toMember.payment_alias}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyAlias(key, toMember.payment_alias!)
                        }
                        className="shrink-0 text-xs font-medium text-zinc-400 transition hover:text-zinc-100"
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
                      className="mt-3 space-y-2 border-t border-zinc-800 pt-3"
                    >
                      <label
                        htmlFor={`settle-${key}`}
                        className="block text-xs text-zinc-400"
                      >
                        Monto transferido ({currency})
                      </label>
                      <input
                        id={`settle-${key}`}
                        type="text"
                        inputMode="decimal"
                        value={settleAmountRaw}
                        onChange={(e) => setSettleAmountRaw(e.target.value)}
                        className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100 focus:border-zinc-500 focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={savingSettlement}
                          className="flex-1 rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                        >
                          {savingSettlement
                            ? 'Registrando...'
                            : 'Confirmar pago'}
                        </button>
                        <button
                          type="button"
                          disabled={savingSettlement}
                          onClick={() => setSettlingKey(null)}
                          className="rounded-xl border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => startSettlingTransfer(key, transfer)}
                      className="mt-3 w-full rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-700"
                    >
                      Marcar como pagado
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
          <h2 className="text-sm font-semibold text-zinc-200">
            Balance por persona
          </h2>
          <span className="text-xs text-zinc-500">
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
                className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="truncate text-sm font-semibold text-zinc-100">
                      {member?.display_name ?? 'Integrante'}
                    </p>
                    {isMe && (
                      <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                        Vos
                      </span>
                    )}
                    {isArchived && (
                      <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                        Archivado
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500 tabular-nums">
                    Pagó {formatMoney(balance.paid_cents, currency)} · Le tocó{' '}
                    {formatMoney(balance.owed_cents, currency)}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  {net > 0 ? (
                    <>
                      <p className="text-sm font-bold tabular-nums text-emerald-300">
                        +{formatMoney(net, currency)}
                      </p>
                      <p className="text-[11px] text-emerald-400/80">
                        Le deben
                      </p>
                    </>
                  ) : net < 0 ? (
                    <>
                      <p className="text-sm font-bold tabular-nums text-rose-300">
                        -{formatMoney(Math.abs(net), currency)}
                      </p>
                      <p className="text-[11px] text-rose-400/80">Debe</p>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-semibold tabular-nums text-zinc-400">
                        {formatMoney(0, currency)}
                      </p>
                      <p className="text-[11px] text-zinc-500">Al día</p>
                    </>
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
              className="w-full rounded-2xl border border-dashed border-zinc-700 bg-zinc-900/40 px-4 py-3 text-xs font-medium text-zinc-300 transition hover:border-zinc-500 hover:text-zinc-100"
            >
              + Registrar otro pago manualmente
            </button>
          ) : (
            <div className="rounded-2xl border border-zinc-700 bg-zinc-900 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Registrar pago manual
                </h3>
                <button
                  type="button"
                  onClick={() => setShowManualForm(false)}
                  className="text-xs text-zinc-400 hover:text-zinc-100"
                >
                  Cancelar
                </button>
              </div>

              <form onSubmit={handleManualSettlement} className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="manual-from"
                      className="mb-1 block text-xs text-zinc-400"
                    >
                      Pagó
                    </label>
                    <select
                      id="manual-from"
                      value={manualFromId}
                      onChange={(e) => setManualFromId(e.target.value)}
                      className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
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
                      className="mb-1 block text-xs text-zinc-400"
                    >
                      Recibió
                    </label>
                    <select
                      id="manual-to"
                      value={manualToId}
                      onChange={(e) => setManualToId(e.target.value)}
                      className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-zinc-500 focus:outline-none"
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
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Monto ({currency})
                  </label>
                  <input
                    id="manual-amount"
                    type="text"
                    inputMode="decimal"
                    value={manualAmountRaw}
                    onChange={(e) => setManualAmountRaw(e.target.value)}
                    placeholder="Ej. 5.000"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-sm tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingManual}
                  className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                >
                  {savingManual ? 'Registrando...' : 'Registrar pago'}
                </button>
              </form>
            </div>
          )}
        </section>
      )}

      {settlements.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-200">
              Pagos registrados
            </h2>
            <span className="text-xs text-zinc-500">{settlements.length}</span>
          </div>

          <ul className="space-y-2">
            {settlements.map((settlement) => {
              const canDelete = canDeleteSettlement(settlement);

              return (
                <li
                  key={settlement.id}
                  className="rounded-2xl border border-zinc-800/80 bg-zinc-900/60 px-4 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-zinc-200">
                        <span className="font-medium text-zinc-100">
                          {getDisplayName(settlement.from_member_id)}
                        </span>{' '}
                        le pagó a{' '}
                        <span className="font-medium text-zinc-100">
                          {getDisplayName(settlement.to_member_id)}
                        </span>
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-500">
                        {formatTimestampDate(settlement.settled_at)}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-sm font-semibold tabular-nums text-emerald-300">
                        {formatMoney(settlement.amount_cents, currency)}
                      </span>

                      {canDelete && confirmDeleteId !== settlement.id && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(settlement.id)}
                          className="text-[11px] font-medium text-zinc-500 transition hover:text-red-300"
                        >
                          Borrar
                        </button>
                      )}
                    </div>
                  </div>

                  {canDelete && confirmDeleteId === settlement.id && (
                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-zinc-800 pt-2.5">
                      <span className="text-xs text-red-300">
                        ¿Eliminar este pago?
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={deletingId === settlement.id}
                          onClick={() => handleDeleteSettlement(settlement.id)}
                          className="rounded-lg bg-red-500/20 px-2.5 py-1 text-xs font-semibold text-red-200 transition hover:bg-red-500/30 disabled:opacity-50"
                        >
                          {deletingId === settlement.id
                            ? 'Borrando...'
                            : 'Sí, borrar'}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === settlement.id}
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
                        >
                          No
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
