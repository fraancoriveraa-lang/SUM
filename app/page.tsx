'use client';

import type { User } from '@supabase/supabase-js';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ensureAnonymousSession,
  hasPendingOAuthParams,
  isAnonymousUser,
  isIdentityAlreadyExistsError,
  linkWithGoogle,
  signInWithGoogle,
  signOut,
  supabase,
} from '../lib/supabase';
import { getErrorMessage } from '../lib/utils';

type Group = {
  id: string;
  name: string;
  icon: string | null;
  invite_code: string;
  currency: string;
  created_at: string;
};

function getGoogleUserInfo(user: User) {
  const meta = user.user_metadata as
    | {
        full_name?: unknown;
        name?: unknown;
        avatar_url?: unknown;
        picture?: unknown;
      }
    | undefined;

  const fullName =
    typeof meta?.full_name === 'string' && meta.full_name.trim()
      ? meta.full_name.trim()
      : typeof meta?.name === 'string' && meta.name.trim()
        ? meta.name.trim()
        : null;

  const avatarUrl =
    typeof meta?.avatar_url === 'string' && meta.avatar_url.trim()
      ? meta.avatar_url.trim()
      : typeof meta?.picture === 'string' && meta.picture.trim()
        ? meta.picture.trim()
        : null;

  const email = user.email ?? null;
  const label = fullName || email || 'Tu cuenta';
  const initial = label.slice(0, 1).toUpperCase();

  return { fullName, email, avatarUrl, label, initial };
}

function GoogleIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.88Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.94-2.91l-3.88-3.01c-1.08.72-2.45 1.16-4.06 1.16-3.13 0-5.78-2.11-6.73-4.96H1.27v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.37-2.28v-3.1H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.38l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.62l4 3.1c.95-2.85 3.6-4.96 6.73-4.96Z"
      />
    </svg>
  );
}

export default function HomePage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityConflict, setIdentityConflict] = useState(false);

  const [groupName, setGroupName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);

  const loadGroups = useCallback(async () => {
    if (!supabase) return;

    const { data, error: queryError } = await supabase
      .from('groups')
      .select('id, name, icon, invite_code, currency, created_at')
      .order('created_at', { ascending: false });

    if (queryError) {
      throw queryError;
    }

    setGroups(data ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        setError(null);

        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search);
          const authError = params.get('auth_error');
          if (authError) {
            if (authError === 'identity_already_exists') {
              setIdentityConflict(true);
            } else {
              setError(authError);
            }
            window.history.replaceState({}, '', '/');
          }
        }

        if (!supabase) {
          throw new Error(
            'Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY en .env.local.'
          );
        }

        if (hasPendingOAuthParams()) {
          const { data } = await supabase.auth.getSession();
          if (cancelled) return;
          setUser(data.session?.user ?? null);
          if (data.session) {
            await loadGroups();
          }
          return;
        }

        const session = await ensureAnonymousSession();
        if (cancelled) return;

        setUser(session.user);
        setSignedOut(false);
        await loadGroups();
      } catch (err) {
        if (cancelled) return;
        setError(getErrorMessage(err, 'No se pudo conectar con Supabase.'));
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    init();

    const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;
      setUser(session?.user ?? null);
      if (session?.user) {
        setSignedOut(false);
        loadGroups().catch(() => {
          // Si falla el refresco silencioso, se muestra al interactuar
        });
      } else {
        setGroups([]);
      }
    });

    return () => {
      cancelled = true;
      subscription?.data.subscription.unsubscribe();
    };
  }, [loadGroups]);

  const isGuest = isAnonymousUser(user);
  const googleInfo = user && !isGuest ? getGoogleUserInfo(user) : null;

  async function handleConnectGoogle() {
    try {
      setAuthBusy(true);
      setError(null);
      setIdentityConflict(false);

      if (user && isGuest) {
        await linkWithGoogle();
      } else {
        await signInWithGoogle();
      }
    } catch (err) {
      if (isIdentityAlreadyExistsError(err)) {
        setIdentityConflict(true);
      } else {
        setError(
          getErrorMessage(err, 'No se pudo conectar con Google. Volvé a intentar.')
        );
      }
      setAuthBusy(false);
    }
  }

  async function handleSwitchToExistingGoogle() {
    try {
      setAuthBusy(true);
      setError(null);
      setIdentityConflict(false);
      await signInWithGoogle();
    } catch (err) {
      setError(
        getErrorMessage(err, 'No se pudo iniciar sesión con Google.')
      );
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      setAuthBusy(true);
      setError(null);
      setIdentityConflict(false);
      await signOut();
      setUser(null);
      setGroups([]);
      setSignedOut(true);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo cerrar sesión.'));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleContinueAsGuest() {
    try {
      setAuthBusy(true);
      setError(null);
      const session = await ensureAnonymousSession();
      setUser(session.user);
      setSignedOut(false);
      await loadGroups();
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo iniciar sesión como invitado.'));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCreateGroup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const trimmedGroup = groupName.trim();
    const trimmedName = displayName.trim();

    if (!trimmedGroup || !trimmedName) {
      setError('Completá el nombre del grupo y tu nombre.');
      return;
    }

    if (!supabase) {
      setError('Falta configurar .env.local y reiniciar npm run dev.');
      return;
    }

    try {
      setSubmitting(true);
      setError(null);

      const session = await ensureAnonymousSession();
      setUser(session.user);
      setSignedOut(false);

      const { data, error: rpcError } = await supabase.rpc('create_group', {
        p_name: trimmedGroup,
        p_creator_display_name: trimmedName,
        p_icon: null,
        p_currency: 'ARS',
      });

      if (rpcError) {
        throw rpcError;
      }

      if (data) {
        const created = data as Group;
        setGroups((prev) => [created, ...prev]);
        setGroupName('');
        setDisplayName('');
        setShowCreateForm(false);
        router.push(`/g/${created.id}`);
        return;
      }

      await loadGroups();
      setGroupName('');
      setDisplayName('');
      setShowCreateForm(false);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo crear el grupo.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="mb-6 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">SUM</h1>
            <p className="text-sm text-zinc-400">Tus grupos</p>
          </div>

          {!loading && googleInfo && (
            <div className="flex min-w-0 items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900 py-1 pr-2.5 pl-1.5">
              {googleInfo.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={googleInfo.avatarUrl}
                  alt={googleInfo.label}
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-xs font-semibold text-emerald-300">
                  {googleInfo.initial}
                </span>
              )}
              <span className="max-w-28 truncate text-xs text-zinc-200">
                {googleInfo.label}
              </span>
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSignOut}
                className="shrink-0 rounded-full border border-zinc-700 px-2 py-0.5 text-[11px] font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
              >
                Salir
              </button>
            </div>
          )}

          {!loading && (!user || isGuest) && (
            <button
              type="button"
              disabled={authBusy}
              onClick={handleConnectGoogle}
              className="inline-flex shrink-0 items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-zinc-500 hover:bg-zinc-800 disabled:opacity-50"
            >
              <GoogleIcon />
              {authBusy
                ? 'Conectando...'
                : isGuest && groups.length > 0
                  ? 'Guardar grupos'
                  : 'Entrar con Google'}
            </button>
          )}
        </header>

        {identityConflict && (
          <section className="mb-5 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
            <p className="font-semibold text-amber-200">
              Esa cuenta de Google ya existe en SUM
            </p>
            <p className="mt-1 text-xs leading-relaxed text-amber-100/80">
              Si iniciás sesión con esa cuenta, se van a cargar los grupos que
              ya tenías guardados ahí (en lugar de esta sesión de invitado).
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSwitchToExistingGoogle}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
              >
                <GoogleIcon />
                Iniciar sesión con esa cuenta
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => setIdentityConflict(false)}
                className="rounded-xl border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
              >
                Cancelar
              </button>
            </div>
          </section>
        )}

        {signedOut && !user && (
          <section className="mb-5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
            <p className="text-sm font-medium text-zinc-200">Cerraste sesión</p>
            <p className="mt-1 text-xs text-zinc-400">
              Entrá con Google para abrir tus grupos en cualquier dispositivo, o
              seguí como invitado.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSwitchToExistingGoogle}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
              >
                <GoogleIcon />
                Entrar con Google
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={handleContinueAsGuest}
                className="rounded-xl border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
              >
                Seguir sin cuenta
              </button>
            </div>
          </section>
        )}

        {error && (
          <div className="mb-5 rounded-xl border border-red-900/60 bg-red-950/50 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {loading ? (
          <p className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-8 text-center text-sm text-zinc-400">
            Conectando con Supabase...
          </p>
        ) : groups.length === 0 ? (
          <>
            <section className="mb-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
              <h2 className="mb-4 text-sm font-semibold text-zinc-200">
                Crear nuevo grupo
              </h2>

              <form onSubmit={handleCreateGroup} className="space-y-3">
                <div>
                  <label
                    htmlFor="group-name"
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Nombre del grupo
                  </label>
                  <input
                    id="group-name"
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="Ej. Asado de los jueves"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="display-name"
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Tu nombre en el grupo
                  </label>
                  <input
                    id="display-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Ej. Tu apodo"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? 'Creando...' : 'Crear grupo'}
                </button>
              </form>
            </section>

            <p className="rounded-2xl border border-dashed border-zinc-800 px-4 py-8 text-center text-sm text-zinc-400">
              Todavía no estás en ningún grupo. Creá el primero arriba o entrá
              con un link de invitación.
            </p>
          </>
        ) : (
          <div className="flex flex-1 flex-col gap-5">
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-zinc-300">
                  Mis grupos
                </h2>
                <span className="text-xs text-zinc-500">{groups.length}</span>
              </div>

              <ul className="space-y-2.5">
                {groups.map((group) => (
                  <li key={group.id}>
                    <Link
                      href={`/g/${group.id}`}
                      className="flex items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-900 px-4 py-3.5 transition hover:border-zinc-700 hover:bg-zinc-900/80 active:scale-[0.99]"
                    >
                      <div className="min-w-0 pr-3">
                        <p className="truncate text-sm font-semibold text-zinc-100">
                          {group.name}
                        </p>
                        <p className="text-xs text-zinc-500">
                          {group.currency}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="rounded-lg bg-zinc-800 px-2.5 py-1 font-mono text-xs text-zinc-300">
                          {group.invite_code}
                        </span>
                        <span aria-hidden="true" className="text-zinc-500">
                          →
                        </span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              {!showCreateForm ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setShowCreateForm(true);
                  }}
                  className="flex w-full items-center justify-between rounded-2xl border border-dashed border-zinc-700 bg-zinc-900/40 px-4 py-3.5 text-left transition hover:border-zinc-500 hover:bg-zinc-900/70"
                >
                  <span className="text-sm font-semibold text-zinc-200">
                    + Crear grupo
                  </span>
                  <span className="text-xs text-zinc-500">Nuevo espacio</span>
                </button>
              ) : (
                <div className="rounded-2xl border border-zinc-700 bg-zinc-900/80 p-4">
                  <div className="mb-3.5 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Crear nuevo grupo
                    </h2>
                    <button
                      type="button"
                      onClick={() => setShowCreateForm(false)}
                      className="text-xs text-zinc-400 hover:text-zinc-100"
                    >
                      Cancelar
                    </button>
                  </div>

                  <form onSubmit={handleCreateGroup} className="space-y-3">
                    <div>
                      <label
                        htmlFor="group-name"
                        className="mb-1 block text-xs text-zinc-400"
                      >
                        Nombre del grupo
                      </label>
                      <input
                        id="group-name"
                        type="text"
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                        placeholder="Ej. Asado de los jueves"
                        className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="display-name"
                        className="mb-1 block text-xs text-zinc-400"
                      >
                        Tu nombre en el grupo
                      </label>
                      <input
                        id="display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Ej. Tu apodo"
                        className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? 'Creando...' : 'Crear grupo'}
                    </button>
                  </form>
                </div>
              )}
            </section>

            {isGuest && (
              <p className="mt-auto pt-2 text-center text-xs text-zinc-500">
                Estás usando SUM como invitado en este navegador. Tocá{' '}
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={handleConnectGoogle}
                  className="font-medium text-zinc-300 underline decoration-zinc-600 underline-offset-2 hover:text-white"
                >
                  Guardar grupos
                </button>{' '}
                para vincular tu cuenta de Google y abrirlos desde otro celu o
                PC.
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
