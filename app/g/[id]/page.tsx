'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { ensureAnonymousSession, supabase } from '../../../lib/supabase';

type Group = {
  id: string;
  name: string;
  icon: string | null;
  invite_code: string;
  currency: string;
  is_public_view: boolean;
  created_at: string;
};

type Member = {
  id: string;
  group_id: string;
  user_id: string | null;
  display_name: string;
  payment_alias: string | null;
  role: 'admin' | 'member';
  status: 'active' | 'archived';
  created_at: string;
};

function getErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback abajo
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function GroupLobbyContent() {
  const params = useParams<{ id: string }>();
  const groupId = typeof params.id === 'string' ? params.id : '';

  const [userId, setUserId] = useState<string | null>(null);
  const [origin, setOrigin] = useState('');
  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedAliasId, setCopiedAliasId] = useState<string | null>(null);

  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberAlias, setNewMemberAlias] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  const [editingMyProfile, setEditingMyProfile] = useState(false);
  const [myNameDraft, setMyNameDraft] = useState('');
  const [myAliasDraft, setMyAliasDraft] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [togglingPublic, setTogglingPublic] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const loadGroup = useCallback(async (id: string) => {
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
      setNotFoundError(true);
      return;
    }

    const { data: membersData, error: membersError } = await supabase
      .from('group_members')
      .select('id, group_id, user_id, display_name, payment_alias, role, status, created_at')
      .eq('group_id', id)
      .eq('status', 'active')
      .order('created_at', { ascending: true });

    if (membersError) throw membersError;

    setNotFoundError(false);
    setGroup(groupData as Group);
    setMembers((membersData ?? []) as Member[]);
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
        await loadGroup(groupId);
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
  }, [groupId, loadGroup]);

  const mySeat = members.find((m) => m.user_id !== null && m.user_id === userId) ?? null;
  const isAdmin = mySeat?.role === 'admin';
  const inviteUrl = group && origin ? `${origin}/u/${group.invite_code}` : '';

  async function handleCopyInvite() {
    if (!group) return;
    const url = `${window.location.origin}/u/${group.invite_code}`;
    const ok = await copyText(url);
    if (ok) {
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } else {
      setError('No se pudo copiar automáticamente. Copiá el link de arriba.');
    }
  }

  async function handleShareInvite() {
    if (!group) return;
    const url = `${window.location.origin}/u/${group.invite_code}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${group.name} · SUM`,
          text: `Sumate a "${group.name}" en SUM`,
          url,
        });
        return;
      } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
          return;
        }
      }
    }

    await handleCopyInvite();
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
    if (!supabase || !group) return;

    const trimmedName = newMemberName.trim();
    const trimmedAlias = newMemberAlias.trim();

    if (!trimmedName) {
      setError('Escribí el nombre de la persona que querés sumar.');
      return;
    }

    try {
      setAddingMember(true);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc('add_group_member', {
        p_group_id: group.id,
        p_display_name: trimmedName,
        p_payment_alias: trimmedAlias || null,
      });

      if (rpcError) throw rpcError;

      if (data) {
        setMembers((prev) => [...prev, data as Member]);
      } else {
        await loadGroup(group.id);
      }

      setNewMemberName('');
      setNewMemberAlias('');
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo sumar al integrante.'));
    } finally {
      setAddingMember(false);
    }
  }

  function startEditingMyProfile() {
    if (!mySeat) return;
    setMyNameDraft(mySeat.display_name);
    setMyAliasDraft(mySeat.payment_alias ?? '');
    setEditingMyProfile(true);
    setError(null);
  }

  async function handleSaveMyProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !group || !mySeat) return;

    const trimmedName = myNameDraft.trim();
    const trimmedAlias = myAliasDraft.trim();

    if (!trimmedName) {
      setError('Tu nombre no puede quedar vacío.');
      return;
    }

    try {
      setSavingProfile(true);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc('update_my_member_profile', {
        p_group_id: group.id,
        p_display_name: trimmedName,
        p_payment_alias: trimmedAlias || null,
      });

      if (rpcError) throw rpcError;

      if (data) {
        const updated = data as Member;
        setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      }

      setEditingMyProfile(false);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo actualizar tu perfil.'));
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleTogglePublicView() {
    if (!supabase || !group || !isAdmin) return;

    const nextValue = !group.is_public_view;

    try {
      setTogglingPublic(true);
      setError(null);

      const { data, error: updateError } = await supabase
        .from('groups')
        .update({ is_public_view: nextValue })
        .eq('id', group.id)
        .select('is_public_view')
        .single();

      if (updateError) throw updateError;

      setGroup((prev) =>
        prev ? { ...prev, is_public_view: data.is_public_view } : prev
      );
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo cambiar la visibilidad del link.'));
    } finally {
      setTogglingPublic(false);
    }
  }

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
            <h1 className="mb-2 text-lg font-semibold">No podés entrar a este grupo</h1>
            <p className="mb-5 text-sm text-zinc-400">
              Puede que no exista o que todavía no te hayas sumado con su link de invitación.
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
            <header className="mb-6 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-2xl font-bold tracking-tight">
                  {group.name}
                </h1>
                <p className="mt-0.5 text-sm text-zinc-400">
                  {group.currency} · {members.length}{' '}
                  {members.length === 1 ? 'integrante' : 'integrantes'}
                </p>
              </div>
              <span className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-zinc-300">
                {group.invite_code}
              </span>
            </header>

            {error && (
              <div className="mb-5 rounded-xl border border-red-900/60 bg-red-950/50 px-4 py-3 text-sm text-red-200">
                {error}
              </div>
            )}

            <section className="mb-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-zinc-200">
                  Invitar al grupo
                </h2>
                <span className="text-[11px] text-zinc-500">
                  {group.is_public_view ? 'Vista pública activa' : 'Solo integrantes ven gastos'}
                </span>
              </div>

              <p className="mb-3 truncate rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-300">
                {inviteUrl || `/u/${group.invite_code}`}
              </p>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-100 transition hover:bg-zinc-700"
                >
                  {copiedInvite ? 'Link copiado' : 'Copiar link'}
                </button>
                <button
                  type="button"
                  onClick={handleShareInvite}
                  className="rounded-xl bg-zinc-100 px-3 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white"
                >
                  Compartir
                </button>
              </div>
            </section>

            <section className="mb-6">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-zinc-300">Integrantes</h2>
                <span className="text-xs text-zinc-500">{members.length}</span>
              </div>

              <ul className="space-y-2.5">
                {members.map((member) => {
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

            <section className="mb-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
              <h2 className="mb-1 text-sm font-semibold text-zinc-200">
                Sumar alguien que todavía no entró
              </h2>
              <p className="mb-3 text-xs text-zinc-400">
                Después cuando abra el link va a poder tocar su nombre y tomar el lugar.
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
          </>
        )}
      </main>
    </div>
  );
}
export default function GroupLobbyPage() {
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
      <GroupLobbyContent />
    </Suspense>
  );
}