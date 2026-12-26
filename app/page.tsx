'use client';

import type { User } from '@supabase/supabase-js';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MemberAvatar } from '../components/ui/MemberAvatar';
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
  const label = fullName || email || 'Cuenta';

  return { fullName, email, avatarUrl, label };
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
          // Refresco silencioso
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
        setError(getErrorMessage(err, 'No se pudo conectar con Google.'));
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
      setError(getErrorMessage(err, 'No se pudo iniciar sesión con Google.'));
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
      setError(getErrorMessage(err, 'No se pudo iniciar sesión.'));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCreateGroup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const trimmedGroup = groupName.trim();
    const trimmedName = displayName.trim();

    if (!trimmedGroup || !trimmedName) {
      setError('Completa el nombre del grupo y tu nombre.');
      return;
    }

    if (!supabase) {
      setError('Falta configurar Supabase.');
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
    <div className="min-h-dvh text-text">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="mb-7 flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-1">
            <h1 className="font-display text-2xl font-extrabold tracking-[-0.01em] text-text">
              SUM
            </h1>
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-accent"
            />
          </div>

          {!loading && googleInfo && (
            <div className="flex min-w-0 items-center gap-2 rounded-full border border-border bg-surface py-1 pr-2.5 pl-1.5">
              {googleInfo.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={googleInfo.avatarUrl}
                  alt={googleInfo.label}
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 shrink-0 rounded-full object-cover"
                />
              ) : (
                <MemberAvatar name={googleInfo.label} seed={user?.id} size="xs" />
              )}
              <span className="max-w-28 truncate text-xs text-text">
                {googleInfo.label}
              </span>
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSignOut}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-text-muted transition hover:bg-surface-elevated hover:text-text disabled:opacity-50"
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
              className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text transition hover:border-text-muted/50 hover:bg-surface-elevated disabled:opacity-50"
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
          <section className="mb-5 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
            <p className="font-display font-bold text-text">
              Esta cuenta de Google ya existe en SUM
            </p>
            <p className="mt-1 text-xs leading-relaxed text-text-muted">
              Al iniciar sesión se cargarán los grupos de esa cuenta en lugar de
              esta sesión local.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSwitchToExistingGoogle}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
              >
                <GoogleIcon />
                Iniciar sesión con esa cuenta
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => setIdentityConflict(false)}
                className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text-muted transition hover:text-text"
              >
                Cancelar
              </button>
            </div>
          </section>
        )}

        {signedOut && !user && (
          <section className="mb-5 rounded-2xl border border-border bg-surface p-4">
            <p className="font-display text-sm font-semibold text-text">
              Sesión cerrada
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={authBusy}
                onClick={handleSwitchToExistingGoogle}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
              >
                <GoogleIcon />
                Entrar con Google
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={handleContinueAsGuest}
                className="rounded-xl border border-border bg-surface-elevated px-3 py-2 text-xs font-medium text-text-muted transition hover:text-text disabled:opacity-50"
              >
                Seguir sin cuenta
              </button>
            </div>
          </section>
        )}

        {error && (
          <div className="mb-5 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-accent-bright">
            {error}
          </div>
        )}

        {loading ? (
          <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
            Cargando...
          </p>
        ) : groups.length === 0 ? (
          <>
            <section className="mb-6 rounded-2xl border border-border bg-surface p-4">
              <h2 className="mb-4 font-display text-sm font-bold text-text">
                Crear grupo
              </h2>

              <form onSubmit={handleCreateGroup} className="space-y-3">
                <div>
                  <label
                    htmlFor="group-name"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Nombre del grupo
                  </label>
                  <input
                    id="group-name"
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="Ej. Asado del viernes"
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="display-name"
                    className="mb-1 block text-xs text-text-muted"
                  >
                    Tu nombre
                  </label>
                  <input
                    id="display-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Ej. Ana"
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? 'Creando...' : 'Crear grupo'}
                </button>
              </form>
            </section>

            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-text-muted">
              Sin grupos todavía.
            </p>
          </>
        ) : (
          <div className="flex flex-1 flex-col gap-5">
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-sm font-bold text-text-muted">
                  Mis grupos
                </h2>
                <span className="text-xs tabular-nums text-text-muted">
                  {groups.length}
                </span>
              </div>

              <ul className="space-y-2.5">
                {groups.map((group) => (
                  <li key={group.id}>
                    <Link
                      href={`/g/${group.id}`}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3.5 transition hover:border-text-muted/40 hover:bg-surface-elevated/70 active:scale-[0.99]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <MemberAvatar
                          name={group.name}
                          seed={group.id}
                          size="md"
                        />
                        <div className="min-w-0">
                          <p className="truncate font-display text-sm font-bold text-text">
                            {group.name}
                          </p>
                          <p className="text-xs text-text-muted">
                            {group.currency}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="rounded-lg border border-border bg-surface-elevated px-2.5 py-1 font-mono text-xs text-text-muted">
                          {group.invite_code}
                        </span>
                        <span aria-hidden="true" className="text-text-muted">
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
                  className="flex w-full items-center justify-between rounded-2xl border border-dashed border-border bg-surface/50 px-4 py-3.5 text-left transition hover:border-text-muted/50 hover:bg-surface"
                >
                  <span className="text-sm font-semibold text-text">
                    + Crear grupo
                  </span>
                  <span className="text-xs text-text-muted">Nuevo</span>
                </button>
              ) : (
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <div className="mb-3.5 flex items-center justify-between">
                    <h2 className="font-display text-sm font-bold text-text">
                      Crear grupo
                    </h2>
                    <button
                      type="button"
                      onClick={() => setShowCreateForm(false)}
                      className="text-xs text-text-muted hover:text-text"
                    >
                      Cancelar
                    </button>
                  </div>

                  <form onSubmit={handleCreateGroup} className="space-y-3">
                    <div>
                      <label
                        htmlFor="group-name"
                        className="mb-1 block text-xs text-text-muted"
                      >
                        Nombre del grupo
                      </label>
                      <input
                        id="group-name"
                        type="text"
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                        placeholder="Ej. Asado del viernes"
                        className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="display-name"
                        className="mb-1 block text-xs text-text-muted"
                      >
                        Tu nombre
                      </label>
                      <input
                        id="display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Ej. Ana"
                        className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? 'Creando...' : 'Crear grupo'}
                    </button>
                  </form>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
