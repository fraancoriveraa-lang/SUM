'use client';

import { useState, type FormEvent } from 'react';
import { ensureAnonymousSession, supabase } from '../../lib/supabase';
import type { Group, Member } from '../../lib/types';
import { copyText, getErrorMessage } from '../../lib/utils';

type MembersSectionProps = {
  group: Group;
  activeMembers: Member[];
  mySeat: Member | null;
  isAdmin: boolean;
  onMemberAdded: (member: Member) => void;
  onMemberUpdated: (member: Member) => void;
  onPublicViewChanged: (isPublicView: boolean) => void;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
};

export function MembersSection({
  group,
  activeMembers,
  mySeat,
  isAdmin,
  onMemberAdded,
  onMemberUpdated,
  onPublicViewChanged,
  onReload,
  onError,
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
      onError('Escribí el nombre de la persona que querés sumar.');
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
      onError('Tu nombre no puede quedar vacío.');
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

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-300">Integrantes</h2>
          <span className="text-xs text-zinc-500">{activeMembers.length}</span>
        </div>

        <ul className="space-y-2.5">
          {activeMembers.map((member) => {
            const isMe = mySeat?.id === member.id;
            const isClaimed = member.user_id !== null;

            return (
              <li
                key={member.id}
                className="rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-3"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                        isClaimed
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'border border-dashed border-zinc-700 bg-zinc-950 text-zinc-400'
                      }`}
                    >
                      {member.display_name.slice(0, 1).toUpperCase()}
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm font-semibold text-zinc-100">
                          {member.display_name}
                        </p>
                        {isMe && (
                          <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                            Vos
                          </span>
                        )}
                        {member.role === 'admin' && (
                          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            Admin
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-zinc-500">
                        {isClaimed ? 'En la app' : 'Sin entrar todavía'}
                      </p>
                    </div>
                  </div>

                  {isMe && !editingMyProfile && (
                    <button
                      type="button"
                      onClick={startEditingMyProfile}
                      className="shrink-0 rounded-lg border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
                    >
                      Editar
                    </button>
                  )}
                </div>

                {member.payment_alias && !(isMe && editingMyProfile) && (
                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-zinc-950/80 px-3 py-1.5">
                    <span className="truncate font-mono text-xs text-zinc-300">
                      {member.payment_alias}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyAlias(member)}
                      className="shrink-0 text-xs font-medium text-zinc-400 transition hover:text-zinc-100"
                    >
                      {copiedAliasId === member.id ? 'Copiado' : 'Copiar alias'}
                    </button>
                  </div>
                )}

                {isMe && editingMyProfile && (
                  <form
                    onSubmit={handleSaveMyProfile}
                    className="mt-3 space-y-2.5 border-t border-zinc-800 pt-3"
                  >
                    <input
                      type="text"
                      value={myNameDraft}
                      onChange={(e) => setMyNameDraft(e.target.value)}
                      maxLength={60}
                      placeholder="Tu nombre visible"
                      className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={myAliasDraft}
                      onChange={(e) => setMyAliasDraft(e.target.value)}
                      maxLength={100}
                      placeholder="Alias o CVU (opcional)"
                      className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={savingProfile}
                        className="flex-1 rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                      >
                        {savingProfile ? 'Guardando...' : 'Guardar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingMyProfile(false)}
                        className="rounded-xl border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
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

      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
        <h2 className="mb-1 text-sm font-semibold text-zinc-200">
          Sumar alguien que todavía no entró
        </h2>
        <p className="mb-3 text-xs text-zinc-400">
          Después cuando abra el link va a poder tocar su nombre y tomar el
          lugar.
        </p>

        <form onSubmit={handleAddMember} className="space-y-2.5">
          <input
            type="text"
            value={newMemberName}
            onChange={(e) => setNewMemberName(e.target.value)}
            maxLength={60}
            placeholder="Nombre o apodo"
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
          <input
            type="text"
            value={newMemberAlias}
            onChange={(e) => setNewMemberAlias(e.target.value)}
            maxLength={100}
            placeholder="Alias o CVU (opcional)"
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={addingMember}
            className="w-full rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2.5 text-sm font-semibold text-zinc-100 transition hover:bg-zinc-700 disabled:opacity-50"
          >
            {addingMember ? 'Sumando...' : 'Sumar al grupo'}
          </button>
        </form>
      </section>

      {isAdmin && (
        <section className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-zinc-200">
                Vista previa pública del link
              </p>
              <p className="text-xs text-zinc-500">
                Permite ver el resumen de gastos antes de unirse.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={group.is_public_view}
              disabled={togglingPublic}
              onClick={handleTogglePublicView}
              className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${
                group.is_public_view ? 'bg-emerald-500' : 'bg-zinc-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                  group.is_public_view ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
