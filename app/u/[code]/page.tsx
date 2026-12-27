'use client';

import type { User } from '@supabase/supabase-js';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { MemberAvatar } from '../../../components/ui/MemberAvatar';
import { formatMoney, formatShortDate } from '../../../lib/money';
import {
  ensureAnonymousSession,
  isAnonymousUser,
  signInWithGoogle,
  supabase,
} from '../../../lib/supabase';
import { copyText, getErrorMessage } from '../../../lib/utils';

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

  const [sessionUser, setSessionUser] = useState<User | null>(null);
  const [inAppBrowser, setInAppBrowser] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [copiedInviteLink, setCopiedInviteLink] = useState(false);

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
    if (typeof navigator !== 'undefined') {
      setInAppBrowser(/WhatsApp|Instagram|FBAN|FBAV/i.test(navigator.userAgent));
    }
  }, []);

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
        const session = await ensureAnonymousSession();
        if (cancelled || !supabase) return;
        setSessionUser(session.user);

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
      setError('Escribe tu nombre para unirte.');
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

  const isAnonSession = isAnonymousUser(sessionUser);
  const isBusy = claimingSeatId !== null || joiningNew || googleBusy;
  const shouldShowNewForm = unclaimedSeats.length === 0 || showNewMemberForm;

  async function handleGoogleSignInFromInvite() {
    try {
      setGoogleBusy(true);
      setError(null);
      await signInWithGoogle(`/u/${normalizedCode}`);
    } catch (err) {
      setError(getErrorMessage(err, 'No se pudo iniciar sesión con Google.'));
      setGoogleBusy(false);
    }
  }

  async function handleCopyInviteLink() {
    if (typeof window === 'undefined') return;
    const ok = await copyText(window.location.href);
    if (ok) {
      setCopiedInviteLink(true);
      setTimeout(() => setCopiedInviteLink(false), 2000);
    }
  }

  return (
    <div className="min-h-dvh text-text">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
        <header className="mb-6 flex items-center justify-between">
          <Link href="/" className="flex items-baseline gap-1">
            <span className="font-display text-lg font-extrabold tracking-tight text-text">
              SUM
            </span>
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-accent"
            />
          </Link>
          <span className="rounded-lg border border-border bg-surface px-2.5 py-1 font-mono text-xs text-text-muted">
            {normalizedCode || '---'}
          </span>
        </header>

        {loading || redirecting ? (
          <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
            {redirecting ? 'Entrando al grupo...' : 'Cargando invitación...'}
          </p>
        ) : invalidCode || !preview ? (
          <section className="rounded-2xl border border-border bg-surface p-6 text-center">
            <h1 className="mb-2 font-display text-lg font-bold text-text">
              Link inválido
            </h1>
            <p className="mb-5 text-sm text-text-muted">
              No existe un grupo con el código{' '}
              <span className="font-mono text-text">{normalizedCode}</span>.
            </p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105"
            >
              Ir a SUM
            </Link>
          </section>
        ) : (
          <>
            <section className="mb-6">
              <p className="mb-1 text-xs font-semibold tracking-wide text-accent-bright uppercase">
                Invitación
              </p>
              <h1 className="font-display text-2xl font-extrabold tracking-[-0.01em] text-text">
                {preview.group.name}
              </h1>
              <p className="mt-1 text-sm tabular-nums text-text-muted">
                {preview.group.currency} · {preview.members.length}{' '}
                {preview.members.length === 1 ? 'integrante' : 'integrantes'}
              </p>
            </section>

            {error && (
              <div className="mb-5 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-accent-bright">
                {error}
              </div>
            )}

            {sessionUser && !isAnonSession ? (
              <p className="mb-4 truncate text-xs text-text-muted">
                Entrando como{' '}
                <span className="font-medium text-text">
                  {sessionUser.email || 'tu cuenta de Google'}
                </span>
              </p>
            ) : isAnonSession ? (
              inAppBrowser ? (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs">
                  <p className="text-text-muted">
                    Para usar tu cuenta de Google, abrí este link en Chrome o
                    Safari.
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyInviteLink}
                    className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 font-medium text-text transition hover:border-text-muted/50"
                  >
                    {copiedInviteLink ? 'Copiado' : 'Copiar link'}
                  </button>
                </div>
              ) : (
                <div className="mb-4 flex items-center justify-between gap-2 text-xs">
                  <span className="text-text-muted">¿Ya tenés cuenta?</span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleGoogleSignInFromInvite}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 font-medium text-text transition hover:border-text-muted/50 hover:bg-surface-elevated disabled:opacity-50"
                  >
                    {googleBusy ? 'Conectando...' : 'Entrar con Google'}
                  </button>
                </div>
              )
            ) : null}

            {unclaimedSeats.length > 0 && (
              <section className="mb-5 rounded-2xl border border-accent/40 bg-surface p-4">
                <h2 className="mb-3 font-display text-sm font-bold text-text">
                  ¿Ya estás en la lista? Toca tu nombre
                </h2>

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
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm font-medium transition disabled:opacity-50 ${
                          selected
                            ? 'border-accent bg-accent/15 text-text'
                            : 'border-border bg-surface-elevated text-text hover:border-text-muted/50'
                        }`}
                      >
                        <MemberAvatar
                          name={seat.display_name}
                          seed={seat.id}
                          size="xs"
                          claimed={false}
                        />
                        <span className="truncate">{seat.display_name}</span>
                      </button>
                    );
                  })}
                </div>

                {selectedSeat && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => claimSeatById(selectedSeat.id)}
                    className="mt-3 w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                  >
                    {claimingSeatId === selectedSeat.id
                      ? 'Entrando...'
                      : `Entrar como ${selectedSeat.display_name}`}
                  </button>
                )}
              </section>
            )}

            {preview.group.is_public_view && (
              <section className="mb-5 rounded-2xl border border-border bg-surface p-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <h2 className="text-xs font-semibold tracking-wide text-text-muted uppercase">
                    Resumen
                  </h2>
                  <span className="text-xs tabular-nums text-text-muted">
                    {preview.expenses_count}{' '}
                    {preview.expenses_count === 1 ? 'gasto' : 'gastos'}
                  </span>
                </div>

                <p className="font-display text-xl font-bold tabular-nums text-text">
                  {formatMoney(preview.total_spent_cents, preview.group.currency)}
                </p>

                {preview.recent_expenses.length > 0 ? (
                  <ul className="mt-3 space-y-2 border-t border-border pt-3">
                    {preview.recent_expenses.map((exp) => (
                      <li
                        key={exp.id}
                        className="flex items-center justify-between gap-2 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-text">{exp.title}</p>
                          <p className="text-xs text-text-muted">
                            Pagó {exp.paid_by_name} ·{' '}
                            {formatShortDate(exp.expense_date)}
                          </p>
                        </div>
                        <span className="shrink-0 font-medium tabular-nums text-text">
                          {formatMoney(exp.amount_cents, preview.group.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-text-muted">
                    Sin gastos todavía.
                  </p>
                )}
              </section>
            )}

            {!shouldShowNewForm ? (
              <section className="mb-5">
                <button
                  type="button"
                  onClick={() => setShowNewMemberForm(true)}
                  className="w-full rounded-2xl border border-border bg-surface/60 px-4 py-3 text-center text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                >
                  No estoy en la lista / Entrar como nuevo
                </button>
              </section>
            ) : (
              <section className="mb-5 rounded-2xl border border-border bg-surface p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-bold text-text">
                    {unclaimedSeats.length > 0
                      ? 'Entrar como nuevo'
                      : 'Unirme al grupo'}
                  </h2>
                  {unclaimedSeats.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowNewMemberForm(false)}
                      className="text-xs text-text-muted hover:text-text"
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
                    placeholder="Tu nombre"
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                  />

                  {matchingUnclaimedSeats.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3">
                      {matchingUnclaimedSeats.map((seat) => (
                        <div
                          key={seat.id}
                          className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <p className="text-xs text-text">
                            Ya está{' '}
                            <strong className="font-semibold">
                              &ldquo;{seat.display_name}&rdquo;
                            </strong>{' '}
                            sin entrar — ¿eres tú?
                          </p>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => claimSeatById(seat.id)}
                            className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-text transition hover:brightness-105 disabled:opacity-50"
                          >
                            {claimingSeatId === seat.id
                              ? 'Entrando...'
                              : `Entrar como ${seat.display_name}`}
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
                    placeholder="Alias o CVU (opcional)"
                    className="w-full rounded-xl border border-border bg-surface-elevated px-3.5 py-2.5 text-sm text-text placeholder:text-text-muted/60 focus:border-accent focus:outline-none"
                  />

                  <button
                    type="submit"
                    disabled={isBusy}
                    className={`w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50 ${
                      unclaimedSeats.length > 0
                        ? 'border border-border bg-surface-elevated text-text hover:border-text-muted/50'
                        : 'bg-accent text-accent-text hover:brightness-105'
                    }`}
                  >
                    {joiningNew ? 'Entrando...' : 'Entrar al grupo'}
                  </button>
                </form>
              </section>
            )}

            {claimedMembers.length > 0 && (
              <p className="text-center text-xs text-text-muted">
                En el grupo:{' '}
                {claimedMembers.map((m) => m.display_name).join(', ')}
              </p>
            )}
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
        <div className="min-h-dvh text-text">
          <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 py-8">
            <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
              Cargando invitación...
            </p>
          </main>
        </div>
      }
    >
      <InviteContent />
    </Suspense>
  );
}
