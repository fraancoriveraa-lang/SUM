'use client';

import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { calculateBalances, formatMoney } from '../../lib/money';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type {
  ExpenseWithSplits,
  Group,
  Member,
  Settlement,
} from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MemberAvatar } from '../ui/MemberAvatar';

type MembersSectionProps = {
  group: Group;
  allMembers: Member[];
  activeMembers: Member[];
  expenses: ExpenseWithSplits[];
  settlements: Settlement[];
  mySeat: Member | null;
  isAdmin: boolean;
  onMemberAdded: (member: Member) => void;
  onMemberUpdated: (member: Member) => void;
  onPublicViewChanged: (isPublicView: boolean) => void;
  onGroupDeleted: () => void;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
  adminExtraSection?: ReactNode;
};

type MemberDialogState =
  | { kind: 'release'; member: Member }
  | { kind: 'remove'; member: Member }
  | null;

export function MembersSection({
  group,
  allMembers,
  activeMembers,
  expenses,
  settlements,
  mySeat,
  isAdmin,
  onMemberAdded,
  onMemberUpdated,
  onPublicViewChanged,
  onGroupDeleted,
  onReload,
  onError,
  adminExtraSection,
}: MembersSectionProps) {
  const [copiedAliasId, setCopiedAliasId] = useState<string | null>(null);

  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberAlias, setNewMemberAlias] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  const [editingMyProfile, setEditingMyProfile] = useState(false);
  const [myNameDraft, setMyNameDraft] = useState('');
  const [myAliasDraft, setMyAliasDraft] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [togglingPublic, setTogglingPublic] = useState(false);

  const [memberDialog, setMemberDialog] = useState<MemberDialogState>(null);
  const [memberActionBusy, setMemberActionBusy] = useState(false);

  const [deleteGroupOpen, setDeleteGroupOpen] = useState(false);
  const [deleteGroupConfirmName, setDeleteGroupConfirmName] = useState('');
  const [deletingGroup, setDeletingGroup] = useState(false);

  const claimedActiveAdminsCount = useMemo(
    () =>
      activeMembers.filter((m) => m.role === 'admin' && m.user_id !== null)
        .length,
    [activeMembers]
  );

  const archivedMembersCount = useMemo(
    () => allMembers.filter((m) => m.status === 'archived').length,
    [allMembers]
  );

  const memberStatsById = useMemo(() => {
    const balances = calculateBalances(
      allMembers.map((m) => m.id),
      expenses,
      settlements
    );
    const netMap = new Map<string, number>();
    for (const b of balances) {
      netMap.set(b.member_id, b.net_cents);
    }

    const movementsCountMap = new Map<string, number>();
    for (const m of allMembers) {
      movementsCountMap.set(m.id, 0);
    }

    for (const exp of expenses) {
      const involved = new Set<string>([
        exp.paid_by_member_id,
        ...exp.splits.map((s) => s.member_id),
      ]);
      for (const memberId of involved) {
        movementsCountMap.set(
          memberId,
          (movementsCountMap.get(memberId) ?? 0) + 1
        );
      }
    }

    for (const settlement of settlements) {
      const involved = new Set<string>([
        settlement.from_member_id,
        settlement.to_member_id,
      ]);
      for (const memberId of involved) {
        movementsCountMap.set(
          memberId,
          (movementsCountMap.get(memberId) ?? 0) + 1
        );
      }
    }

    const stats = new Map<
      string,
      { movementsCount: number; netCents: number }
    >();
    for (const m of allMembers) {
      stats.set(m.id, {
        movementsCount: movementsCountMap.get(m.id) ?? 0,
        netCents: netMap.get(m.id) ?? 0,
      });
    }
    return stats;
  }, [allMembers, expenses, settlements]);

  function isLastClaimedActiveAdmin(member: Member): boolean {
    return (
      member.role === 'admin' &&
      member.status === 'active' &&
      member.user_id !== null &&
      claimedActiveAdminsCount <= 1
    );
  }

  async function handleCopyAlias(member: Member) {
    if (!member.payment_alias) return;
    const ok = await copyText(member.payment_alias);
    if (ok) {
      setCopiedAliasId(member.id);
      setTimeout(() => {
        setCopiedAliasId((prev) => (prev === member.id ? null : prev));
      }, 2000);
    }
  }

  async function handleAddMember(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedName = newMemberName.trim();
    const trimmedAlias = newMemberAlias.trim();

    if (!trimmedName) {
      onError('Escribe un nombre para sumar al integrante.');
      return;
    }

    try {
      setAddingMember(true);
      onError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc('add_group_member', {
        p_group_id: group.id,
        p_display_name: trimmedName,
        p_payment_alias: trimmedAlias || null,
      });

      if (rpcError) throw rpcError;

      if (data) {
        onMemberAdded(data as Member);
      } else {
        await onReload();
      }

      setNewMemberName('');
      setNewMemberAlias('');
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo sumar al integrante.'));
    } finally {
      setAddingMember(false);
    }
  }

  function startEditingMyProfile() {
    if (!mySeat) return;
    setMyNameDraft(mySeat.display_name);
    setMyAliasDraft(mySeat.payment_alias ?? '');
    setEditingMyProfile(true);
    onError(null);
  }

  async function handleSaveMyProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !mySeat) return;

    const trimmedName = myNameDraft.trim();
    const trimmedAlias = myAliasDraft.trim();

    if (!trimmedName) {
      onError('El nombre no puede quedar vacío.');
      return;
    }

    try {
      setSavingProfile(true);
      onError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'update_my_member_profile',
        {
          p_group_id: group.id,
          p_display_name: trimmedName,
          p_payment_alias: trimmedAlias || null,
        }
      );

      if (rpcError) throw rpcError;

      if (data) {
        onMemberUpdated(data as Member);
      } else {
        await onReload();
      }

      setEditingMyProfile(false);
    } catch (err) {
      onError(getErrorMessage(err, 'No se pudo actualizar tu perfil.'));
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTogglePublicView() {
    if (!supabase || !isAdmin) return;

    const nextValue = !group.is_public_view;

    try {
      setTogglingPublic(true);
      onError(null);

      const { data, error: updateError } = await supabase
        .from('groups')
        .update({ is_public_view: nextValue })
        .eq('id', group.id)
        .select('is_public_view')
        .single();

      if (updateError) throw updateError;

      onPublicViewChanged(data.is_public_view);
    } catch (err) {
      onError(
        getErrorMessage(err, 'No se pudo cambiar la visibilidad del link.')
      );
    } finally {
      setTogglingPublic(false);
    }
  }

  async function handleConfirmReleaseSeat(member: Member) {
    if (!supabase) return;

    try {
      setMemberActionBusy(true);
      onError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'release_member_seat',
        { p_member_id: member.id }
      );

      if (rpcError) throw rpcError;

      setMemberDialog(null);
      if (data) {
        onMemberUpdated(data as Member);
      } else {
        await onReload();
      }
    } catch (err) {
      setMemberDialog(null);
      onError(getErrorMessage(err, 'No se pudo desvincular al integrante.'));
    } finally {
      setMemberActionBusy(false);
    }
  }

  async function handleConfirmRemoveMember(member: Member) {
    if (!supabase) return;

    try {
      setMemberActionBusy(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('remove_group_member', {
        p_member_id: member.id,
      });

      if (rpcError) throw rpcError;

      setMemberDialog(null);
      await onReload();
    } catch (err) {
      setMemberDialog(null);
      onError(getErrorMessage(err, 'No se pudo eliminar al integrante.'));
    } finally {
      setMemberActionBusy(false);
    }
  }

  async function handleConfirmDeleteGroup() {
    if (!supabase || deleteGroupConfirmName !== group.name) return;

    try {
      setDeletingGroup(true);
      onError(null);

      await ensureAnonymousSession();

      const { error: rpcError } = await supabase.rpc('delete_group', {
        p_group_id: group.id,
      });

      if (rpcError) throw rpcError;

      setDeleteGroupOpen(false);
      onGroupDeleted();
    } catch (err) {
      setDeleteGroupOpen(false);
      onError(getErrorMessage(err, 'No se pudo eliminar el grupo.'));
    } finally {
      setDeletingGroup(false);
    }
  }

  const removeStats =
    memberDialog?.kind === 'remove'
      ? (memberStatsById.get(memberDialog.member.id) ?? {
          movementsCount: 0,
          netCents: 0,
        })
      : null;

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-text-muted">
            Integrantes
          </h2>
          <span className="text-xs tabular-nums text-text-muted">
            {activeMembers.length}
          </span>
        </div>

        <ul className="space-y-2.5">
          {activeMembers.map((member) => {
            const isMe = mySeat?.id === member.id;
            const isClaimed = member.user_id !== null;
            const canAdminManageMember =
              isAdmin && !isLastClaimedActiveAdmin(member);

            return (
              <li
                key={member.id}
                className="rounded-2xl border border-border bg-surface px-4 py-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <MemberAvatar
                      name={member.display_name}
                      seed={member.id}
                      size="md"
                      claimed={isClaimed}
                    />

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-semibold text-text">
                          {member.display_name}
                        </p>
                        {isMe && (
                          <span className="rounded-md border border-border bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-text">
                            Tú
                          </span>
                        )}
                        {member.role === 'admin' && (
                          <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent-bright">
                            Admin
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-text-muted">
                        {isClaimed ? 'Activo' : 'Sin entrar'}
                      </p>
                    </div>
                  </div>

                  {isMe && !editingMyProfile && (
                    <button
                      type="button"
                      onClick={startEditingMyProfile}
                      className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text transition hover:border-text-muted/50"
                    >
                      Editar
                    </button>
                  )}
                </div>

                {member.payment_alias && !(isMe && editingMyProfile) && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-bg/70 px-3 py-1.5">
                    <span className="truncate font-mono text-xs text-text">
                      {member.payment_alias}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyAlias(member)}
                      className="shrink-0 text-xs font-medium text-text-muted transition hover:text-accent-bright"
                    >
                      {copiedAliasId === member.id ? 'Copiado' : 'Copiar alias'}
                    </button>
                  </div>
                )}

                {canAdminManageMember && !(isMe && editingMyProfile) && (
                  <div className="mt-2.5 flex justify-end gap-2 border-t border-border/70 pt-2.5">
                    {isClaimed && (
                      <button
                        type="button"
                        onClick={() => {
                          onError(null);
                          setMemberDialog({ kind: 'release', member });
                        }}
                        className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                      >
                        Liberar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onError(null);
                        setMemberDialog({ kind: 'remove', member });
                      }}
                      className="rounded-lg border border-border bg-transparent px-2.5 py-1 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                    >
                      Eliminar
                    </button>
                  </div>
                )}

                {isMe && editingMyProfile && (
                  <form
                    onSubmit={handleSaveMyProfile}
                    className="mt-3 space-y-2.5 border-t border-border pt-3"
                  >
                    <input
                      type="text"
                      value={myNameDraft}
                      onChange={(e) => setMyNameDraft(e.target.value)}
                      maxLength={60}
                      placeholder="Nombre"
                      className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                    />
                    <input
                      type="text"
                      value={myAliasDraft}
                      onChange={(e) => setMyAliasDraft(e.target.value)}
                      maxLength={100}
                      placeholder="Alias o CVU (opcional)"
                      className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={savingProfile}
                        className="flex-1 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                      >
                        {savingProfile ? 'Guardando...' : 'Guardar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingMyProfile(false)}
                        className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text-muted transition hover:text-text"
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="rounded-2xl border border-border bg-surface p-4">
        <h2 className="mb-3 font-display text-sm font-bold text-text">
          Sumar integrante
        </h2>

        <form onSubmit={handleAddMember} className="space-y-2.5">
          <input
            type="text"
            value={newMemberName}
            onChange={(e) => setNewMemberName(e.target.value)}
            maxLength={60}
            placeholder="Nombre"
            className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
          />
          <input
            type="text"
            value={newMemberAlias}
            onChange={(e) => setNewMemberAlias(e.target.value)}
            maxLength={100}
            placeholder="Alias o CVU (opcional)"
            className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={addingMember}
            className="w-full rounded-xl border border-border bg-surface-elevated px-4 py-2.5 text-sm font-semibold text-text transition hover:border-text-muted/50 disabled:opacity-50"
          >
            {addingMember ? 'Sumando...' : 'Sumar al grupo'}
          </button>
        </form>
      </section>

      {isAdmin && adminExtraSection}

      {isAdmin && (
        <section className="rounded-2xl border border-border bg-surface/70 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-text">
                Vista pública del link
              </p>
              <p className="text-xs text-text-muted">
                Muestra resumen de gastos antes de unirse.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={group.is_public_view}
              disabled={togglingPublic}
              onClick={handleTogglePublicView}
              className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${
                group.is_public_view ? 'bg-accent' : 'bg-surface-elevated'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-text transition-transform ${
                  group.is_public_view ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </section>
      )}

      {isAdmin && adminExtraSection}

      {isAdmin && (
        <section className="rounded-2xl border border-border bg-surface/70 p-4">
          <h2 className="font-display text-sm font-bold text-text">
            Zona de peligro
          </h2>
          <p className="mt-1 text-xs text-text-muted">
            Elimina el grupo y todo su historial de forma permanente.
          </p>
          <button
            type="button"
            onClick={() => {
              onError(null);
              setDeleteGroupConfirmName('');
              setDeleteGroupOpen(true);
            }}
            className="mt-3 w-full rounded-xl border border-border bg-surface-elevated px-4 py-2.5 text-sm font-semibold text-text-muted transition hover:border-danger/60 hover:text-accent-bright"
          >
            Eliminar grupo
          </button>
        </section>
      )}

      <ConfirmDialog
        open={memberDialog?.kind === 'release'}
        title={
          memberDialog?.kind === 'release'
            ? `Desvincular a ${memberDialog.member.display_name}`
            : ''
        }
        description={
          memberDialog?.kind === 'release'
            ? `¿Seguro que quieres desvincular a ${memberDialog.member.display_name}? Sus gastos se mantienen y el nombre queda libre para volver a reclamarse.`
            : ''
        }
        confirmLabel="Desvincular"
        tone="warning"
        loading={memberActionBusy}
        onConfirm={() => {
          if (memberDialog?.kind === 'release') {
            handleConfirmReleaseSeat(memberDialog.member);
          }
        }}
        onClose={() => setMemberDialog(null)}
      />

      {memberDialog?.kind === 'remove' && removeStats && (
        <ConfirmDialog
          open
          title={
            removeStats.movementsCount === 0
              ? `Eliminar a ${memberDialog.member.display_name}`
              : removeStats.netCents === 0
                ? `Archivar a ${memberDialog.member.display_name}`
                : `No se puede eliminar a ${memberDialog.member.display_name}`
          }
          description={
            removeStats.movementsCount === 0 ? (
              `¿Seguro que quieres eliminar a ${memberDialog.member.display_name}? No tiene gastos ni pagos, se borrará definitivamente.`
            ) : removeStats.netCents === 0 ? (
              `${memberDialog.member.display_name} participa en ${removeStats.movementsCount} ${
                removeStats.movementsCount === 1 ? 'movimiento' : 'movimientos'
              } y está en ${formatMoney(0, group.currency)}. Para conservar el historial no se borra: se archiva y deja de aparecer en nuevos gastos.`
            ) : (
              <>
                <span className="block">
                  {memberDialog.member.display_name} todavía tiene un saldo
                  pendiente:{' '}
                  <strong className="font-semibold tabular-nums text-text">
                    {removeStats.netCents > 0 ? 'le deben ' : 'debe '}
                    {formatMoney(Math.abs(removeStats.netCents), group.currency)}
                  </strong>
                  .
                </span>
                <span className="mt-2 block text-text-muted">
                  Primero deja su saldo en {formatMoney(0, group.currency)}{' '}
                  editando gastos o registrando el pago.
                </span>
              </>
            )
          }
          confirmLabel={
            removeStats.movementsCount === 0 ? 'Sí, eliminar' : 'Archivar'
          }
          cancelLabel={
            removeStats.movementsCount > 0 && removeStats.netCents !== 0
              ? 'Entendido'
              : 'Cancelar'
          }
          tone={removeStats.movementsCount === 0 ? 'danger' : 'warning'}
          showConfirmButton={
            removeStats.movementsCount === 0 || removeStats.netCents === 0
          }
          loading={memberActionBusy}
          onConfirm={() => handleConfirmRemoveMember(memberDialog.member)}
          onClose={() => setMemberDialog(null)}
        />
      )}

      <ConfirmDialog
        open={deleteGroupOpen}
        title={`Eliminar "${group.name}"`}
        description={
          <>
            <span className="block text-accent-bright">
              Esta acción es irreversible.
            </span>
            <span className="mt-2 block text-text-muted">
              Se borrarán definitivamente{' '}
              <strong className="tabular-nums text-text">
                {activeMembers.length}{' '}
                {activeMembers.length === 1 ? 'integrante' : 'integrantes'}
                {archivedMembersCount > 0
                  ? ` (+ ${archivedMembersCount} archivados)`
                  : ''}
              </strong>
              ,{' '}
              <strong className="tabular-nums text-text">
                {expenses.length}{' '}
                {expenses.length === 1 ? 'gasto' : 'gastos'}
              </strong>{' '}
              y{' '}
              <strong className="tabular-nums text-text">
                {settlements.length}{' '}
                {settlements.length === 1
                  ? 'pago registrado'
                  : 'pagos registrados'}
              </strong>
              .
            </span>
          </>
        }
        confirmLabel="Eliminar grupo"
        tone="danger"
        confirmDisabled={deleteGroupConfirmName !== group.name}
        loading={deletingGroup}
        onConfirm={handleConfirmDeleteGroup}
        onClose={() => setDeleteGroupOpen(false)}
      >
        <div>
          <label
            htmlFor="delete-group-confirm"
            className="mb-1.5 block text-xs text-text-muted"
          >
            Escribe{' '}
            <strong className="font-semibold text-text">{group.name}</strong>{' '}
            para confirmar:
          </label>
          <input
            id="delete-group-confirm"
            type="text"
            value={deleteGroupConfirmName}
            onChange={(e) => setDeleteGroupConfirmName(e.target.value)}
            placeholder={group.name}
            autoComplete="off"
            className="w-full rounded-xl border border-border bg-surface-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted/50 focus:border-danger focus:outline-none"
          />
        </div>
      </ConfirmDialog>
    </div>
  );
}
