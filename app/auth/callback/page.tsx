'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import {
  isIdentityAlreadyExistsError,
  supabase,
} from '../../../lib/supabase';
import { getErrorMessage } from '../../../lib/utils';

function AuthCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function finishAuth() {
      if (!supabase) {
        setError('Falta configurar Supabase.');
        return;
      }

      const rawHash =
        typeof window !== 'undefined'
          ? window.location.hash.replace(/^#/, '')
          : '';
      const hashParams = new URLSearchParams(rawHash);

      const oauthError =
        searchParams.get('error') ?? hashParams.get('error') ?? '';
      const oauthErrorCode =
        searchParams.get('error_code') ?? hashParams.get('error_code') ?? '';
      const oauthErrorDesc =
        searchParams.get('error_description') ??
        hashParams.get('error_description') ??
        '';

      if (oauthError || oauthErrorCode || oauthErrorDesc) {
        const combined = `${oauthErrorCode} ${oauthError} ${oauthErrorDesc}`;
        if (isIdentityAlreadyExistsError(combined)) {
          router.replace('/?auth_error=identity_already_exists');
          return;
        }

        const friendly =
          oauthError === 'access_denied'
            ? 'Cancelaste el inicio de sesión con Google.'
            : oauthErrorDesc || 'No se pudo completar el inicio de sesión con Google.';
        router.replace(`/?auth_error=${encodeURIComponent(friendly)}`);
        return;
      }

      try {
        // getSession espera la inicialización interna de Supabase (incluyendo PKCE detectSessionInUrl)
        const { data: sessionData, error: sessionError } =
          await supabase.auth.getSession();

        if (sessionError) {
          throw sessionError;
        }

        const code = searchParams.get('code');
        if (!sessionData.session && code) {
          const { error: exchangeError } =
            await supabase.auth.exchangeCodeForSession(code);
          if (exchangeError) {
            throw exchangeError;
          }
        }

        if (!cancelled) {
          router.replace('/');
        }
      } catch (err) {
        if (cancelled) return;
        if (isIdentityAlreadyExistsError(err)) {
          router.replace('/?auth_error=identity_already_exists');
          return;
        }
        setError(
          getErrorMessage(
            err,
            'No se pudo completar el inicio de sesión con Google.'
          )
        );
      }
    }

    finishAuth();

    return () => {
      cancelled = true;
    };
  }, [router, searchParams]);

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-8">
        {error ? (
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 text-center">
            <h1 className="mb-2 text-lg font-semibold">
              No pudimos conectar tu cuenta
            </h1>
            <p className="mb-5 text-sm text-zinc-400">{error}</p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white"
            >
              Volver a SUM
            </Link>
          </section>
        ) : (
          <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
            Conectando tu cuenta de Google...
          </p>
        )}
      </main>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-zinc-950 text-zinc-100">
          <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-8">
            <p className="rounded-2xl border border-zinc-800 bg-zinc-900/50 px-4 py-8 text-center text-sm text-zinc-400">
              Conectando tu cuenta de Google...
            </p>
          </main>
        </div>
      }
    >
      <AuthCallbackContent />
    </Suspense>
  );
}
