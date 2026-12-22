'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { formatMoney, formatShortDate } from '../../../lib/money';
import { ensureAnonymousSession, supabase } from '../../../lib/supabase';
import { getErrorMessage } from '../../../lib/utils';

type PreviewMember = {
  id: string;
  display_name: string;
  role: 'admin' | 'member';
  is_claimed: boolean;
};

type PreviewExpense = {
  id: string;
  title: string;
  amount_cents: number;
  expense_date: string;
  paid_by_name: string;
};

type GroupPreview = {
  group: {
    id: string | null;
    name: string;
    icon: string | null;
    invite_code: string;
    currency: string;
    is_public_view: boolean;
    created_at: string;
  };
  my_member_id: string | null;
  members: PreviewMember[];
  expenses_count: number;
  total_spent_cents: number;
  recent_expenses: PreviewExpense[];
};

type JoinResult = {
  group_id: string;
  member_id: string;
  already_member: boolean;
};

function normalizeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function InviteContent() {
  const params = useParams<{ code: string }>();
  const router = useRouter();
  const normalizedCode =
    typeof params.code === 'string' ? params.code.trim().toUpperCase() : '';

  const [preview, setPreview] = useState<GroupPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [redirecting, setRedirecting] = useState(false);
  const [invalidCode, setInvalidCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedSeatId, setSelectedSeatId] = useState<string | null>(null);
  const [claimingSeatId, setClaimingSeatId] = useState<string | null>(null);

  const [showNewMemberForm, setShowNewMemberForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newAlias, setNewAlias] = useState('');
  const [joiningNew, setJoiningNew] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      if (!normalizedCode) {
        setInvalidCode(true);
        setLoading(false);
        return;
      }

      try {
        setError(null);
        await ensureAnonymousSession();
        if (cancelled || !supabase) return;

        const { data, error: rpcError } = await supabase.rpc(
          'get_group_preview_by_invite',
          { p_invite_code: normalizedCode }
        );

        if (rpcError) throw rpcError;
        if (cancelled) return;

        if (!data) {
          setInvalidCode(true);
          return;
        }

        const parsed = data as GroupPreview;
        setPreview(parsed);

        if (parsed.my_member_id && parsed.group.id) {
          setRedirecting(true);
          router.replace(`/g/${parsed.group.id}`);
        }
      } catch (err) {
        if (cancelled) return;
        setError(getErrorMessage(err, 'No se pudo abrir la invitación.'));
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
  }, [normalizedCode, router]);

  const unclaimedSeats = useMemo(
    () => preview?.members.filter((m) => !m.is_claimed) ?? [],
    [preview]
  );

  const claimedMembers = useMemo(
    () => preview?.members.filter((m) => m.is_claimed) ?? [],
    [preview]
  );

  const selectedSeat =
    unclaimedSeats.find((m) => m.id === selectedSeatId) ?? null;

  // Freno anti-duplicados: busca coincidencias normalizadas (exacta o prefijo >= 3 letras)
  const matchingUnclaimedSeats = useMemo(() => {
    const typed = normalizeName(newName);
    if (!typed) return [];

    return unclaimedSeats.filter((seat) => {
      const seatNorm = normalizeName(seat.display_name);
      if (!seatNorm) return false;
      if (seatNorm === typed) return true;
      if (typed.length >= 3) {
        if (seatNorm.startsWith(typed)) return true;
        if (seatNorm.length >= 3 && typed.startsWith(seatNorm)) return true;
      }
      return false;
    });
  }, [newName, unclaimedSeats]);

  async function claimSeatById(seatId: string) {
    if (!supabase) return;

    try {
      setClaimingSeatId(seatId);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc('claim_member_seat', {
        p_invite_code: normalizedCode,
        p_member_id: seatId,
      });

      if (rpcError) throw rpcError;

      const result = data as JoinResult;
      setRedirecting(true);
      router.replace(`/g/${result.group_id}`);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo reclamar ese lugar.'));
      setClaimingSeatId(null);
    }
  }

  async function handleJoinNew(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;

    const trimmedName = newName.trim();
    const trimmedAlias = newAlias.trim();

    if (!trimmedName) {
      setError('Escribí tu nombre para sumarte al grupo.');
      return;
    }

    try {
      setJoiningNew(true);
      setError(null);

      await ensureAnonymousSession();

      const { data, error: rpcError } = await supabase.rpc(
        'join_group_as_new_member',
        {
          p_invite_code: normalizedCode,
          p_display_name: trimmedName,
          p_payment_alias: trimmedAlias || null,
        }
      );

      if (rpcError) throw rpcError;

      const result = data as JoinResult;
      setRedirecting(true);
      router.replace(`/g/${result.group_id}`);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo unir al grupo.'));
      setJoiningNew(false);
    }
  }

  const isBusy = claimingSeatId !== null || joiningNew;
  const shouldShowNewForm = unclaimedSeats.length === 0 || showNewMemberForm;

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="mb-6 flex items-center justify-between">
          <Link href="/" className="text-lg font-bold tracking-tight">
            SUM
          </Link>
          <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-xs text-zinc-400">
            {normalizedCode || '---'}
          </span>
        </header>

        {loading || redirecting ? (
          <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
            {redirecting ? 'Entrando al grupo...' : 'Abriendo invitación...'}
          </p>
        ) : invalidCode || !preview ? (
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 text-center">
            <h1 className="mb-2 text-lg font-semibold">
              Link inválido o vencido
            </h1>
            <p className="mb-5 text-sm text-zinc-400">
              No encontramos ningún grupo con el código{' '}
              <span className="font-mono text-zinc-200">{normalizedCode}</span>.
            </p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white"
            >
              Ir a SUM
            </Link>
          </section>
        ) : (
          <>
            <section className="mb-6">
              <p className="mb-1 text-xs font-medium tracking-wide text-emerald-400 uppercase">
                Te invitaron a
              </p>
              <h1 className="text-2xl font-bold tracking-tight">
                {preview.group.name}
              </h1>
              <p className="mt-1 text-sm text-zinc-400">
                {preview.group.currency} · {preview.members.length}{' '}
                {preview.members.length === 1 ? 'integrante' : 'integrantes'}
              </p>
            </section>

            {error && (
              <div className="mb-5 rounded-xl border border-red-900/60 bg-red-950/50 px-4 py-3 text-sm text-red-200">
                {error}
              </div>
            )}

            {/* Prioridad visual arriba: asientos libres listos para reclamar */}
            {unclaimedSeats.length > 0 && (
              <section className="mb-6 rounded-2xl border border-emerald-500/35 bg-zinc-900/90 p-4">
                <h2 className="mb-1 text-base font-semibold text-zinc-100">
                  ¿Ya estás en la lista? Tocá tu nombre
                </h2>
                <p className="mb-3.5 text-xs text-zinc-400">
                  Si ya te cargaron en el grupo, elegí tu nombre para entrar con
                  tus gastos y no duplicarte.
                </p>

                <div className="grid grid-cols-2 gap-2">
                  {unclaimedSeats.map((seat) => {
                    const selected = seat.id === selectedSeatId;
                    return (
                      <button
                        key={seat.id}
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          setSelectedSeatId(selected ? null : seat.id)
                        }
                        className={`truncate rounded-xl border px-3 py-2.5 text-left text-sm font-medium transition disabled:opacity-50 ${
                          selected
                            ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-200 hover:border-zinc-600'
                        }`}
                      >
                        {seat.display_name}
                      </button>
                    );
                  })}
                </div>

                {selectedSeat && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => claimSeatById(selectedSeat.id)}
                    className="mt-3 w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                  >
                    {claimingSeatId === selectedSeat.id
                      ? 'Entrando...'
                      : `Entrar como ${selectedSeat.display_name}`}
                  </button>
                )}
              </section>
            )}

            {preview.group.is_public_view && (
              <section className="mb-6 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
                    Vista rápida (solo lectura)
                  </h2>
                  <span className="text-xs text-zinc-500">
                    {preview.expenses_count}{' '}
                    {preview.expenses_count === 1 ? 'gasto' : 'gastos'}
                  </span>
                </div>

                <p className="text-xl font-bold tabular-nums text-zinc-100">
                  {formatMoney(preview.total_spent_cents, preview.group.currency)}
                </p>

                {preview.recent_expenses.length > 0 ? (
                  <ul className="mt-3 space-y-2 border-t border-zinc-800 pt-3">
                    {preview.recent_expenses.map((exp) => (
                      <li
                        key={exp.id}
                        className="flex items-center justify-between gap-2 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-zinc-200">{exp.title}</p>
                          <p className="text-xs text-zinc-500">
                            Pagó {exp.paid_by_name} ·{' '}
                            {formatShortDate(exp.expense_date)}
                          </p>
                        </div>
                        <span className="shrink-0 font-medium tabular-nums text-zinc-200">
                          {formatMoney(exp.amount_cents, preview.group.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-zinc-500">
                    Todavía no cargaron gastos en este grupo.
                  </p>
                )}
              </section>
            )}

            {/* Opción secundaria: colapsada si hay asientos libres para frenar duplicados */}
            {!shouldShowNewForm ? (
              <section className="mb-6">
                <button
                  type="button"
                  onClick={() => setShowNewMemberForm(true)}
                  className="w-full rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-3 text-center text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  No estoy en la lista / Entrar como nuevo
                </button>
              </section>
            ) : (
              <section className="mb-6 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-zinc-200">
                    {unclaimedSeats.length > 0
                      ? 'Entrar como integrante nuevo'
                      : 'Sumarme al grupo'}
                  </h2>
                  {unclaimedSeats.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowNewMemberForm(false)}
                      className="text-xs text-zinc-400 hover:text-zinc-200"
                    >
                      Ocultar
                    </button>
                  )}
                </div>

                <form onSubmit={handleJoinNew} className="space-y-2.5">
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    maxLength={60}
                    placeholder="Tu nombre o apodo"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                  />

                  {matchingUnclaimedSeats.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
                      {matchingUnclaimedSeats.map((seat) => (
                        <div
                          key={seat.id}
                          className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <p className="text-xs text-amber-100">
                            Ya está{' '}
                            <strong className="font-semibold text-white">
                              &ldquo;{seat.display_name}&rdquo;
                            </strong>{' '}
                            sin entrar — ¿sos vos?
                          </p>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => claimSeatById(seat.id)}
                            className="shrink-0 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
                          >
                            {claimingSeatId === seat.id
                              ? 'Entrando...'
                              : `Sí, soy ${seat.display_name}`}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <input
                    type="text"
                    value={newAlias}
                    onChange={(e) => setNewAlias(e.target.value)}
                    maxLength={100}
                    placeholder="Tu alias o CVU (opcional)"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
                  />

                  <button
                    type="submit"
                    disabled={isBusy}
                    className={`w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50 ${
                      unclaimedSeats.length > 0
                        ? 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                        : 'bg-zinc-100 text-zinc-950 hover:bg-white'
                    }`}
                  >
                    {joiningNew ? 'Sumando...' : 'Entrar al grupo'}
                  </button>
                </form>
              </section>
            )}

            {claimedMembers.length > 0 && (
              <p className="mb-4 text-center text-xs text-zinc-500">
                Ya adentro:{' '}
                {claimedMembers.map((m) => m.display_name).join(', ')}
              </p>
            )}

            <p className="mt-auto text-center text-xs text-zinc-500">
              Entrás sin crear cuenta. Después vas a poder vincular Google para
              no perder tus grupos.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

export default function InvitePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-zinc-950 text-zinc-100">
          <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
            <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
              Abriendo invitación...
            </p>
          </main>
        </div>
      }
    >
      <InviteContent />
    </Suspense>
  );
}

