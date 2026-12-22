'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ensureAnonymousSession, supabase } from '../lib/supabase';

type Group = {
  id: string;
  name: string;
  icon: string | null;
  invite_code: string;
  currency: string;
  created_at: string;
};

function getErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

export default function HomePage() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [groupName, setGroupName] = useState('');
  const [displayName, setDisplayName] = useState('');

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
        const session = await ensureAnonymousSession();
        if (cancelled) return;

        setUserId(session.user.id);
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

    return () => {
      cancelled = true;
    };
  }, [loadGroups]);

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

      await ensureAnonymousSession();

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
        router.push(`/g/${created.id}`);
        return;
      }

      await loadGroups();
      setGroupName('');
      setDisplayName('');
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo crear el grupo.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">SUM</h1>
            <p className="text-sm text-zinc-400">Tus grupos</p>
          </div>

          {userId && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Invitado · {userId.slice(0, 6)}
            </span>
          )}
        </header>

        {error && (
          <div className="mb-5 rounded-xl border border-red-900/60 bg-red-950/50 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        <section className="mb-8 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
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
              disabled={submitting || loading || !userId}
              className="w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Creando...' : 'Crear grupo'}
            </button>
          </form>
        </section>

        <section className="flex-1">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-300">Mis grupos</h2>
            <span className="text-xs text-zinc-500">{groups.length}</span>
          </div>

          {loading ? (
            <p className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-6 text-center text-sm text-zinc-400">
              Conectando con Supabase...
            </p>
          ) : groups.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-zinc-800 px-4 py-8 text-center text-sm text-zinc-400">
              Todavía no estás en ningún grupo. Creá el primero arriba.
            </p>
          ) : (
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
                      <p className="text-xs text-zinc-500">{group.currency}</p>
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
          )}
        </section>
      </main>
    </div>
  );
}