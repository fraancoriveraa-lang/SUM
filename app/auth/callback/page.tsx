'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import {
  exchangeOAuthCodeForSession,
  isIdentityAlreadyExistsError,
  sanitizeNextPath,
  supabase,
} from '../../../lib/supabase';
import { getErrorMessage } from '../../../lib/utils';

function AuthCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const nextPath = sanitizeNextPath(searchParams.get('next')) ?? '/';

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
            ? 'Inicio de sesión cancelado.'
            : oauthErrorDesc || 'No se pudo iniciar sesión con Google.';
        router.replace(`/?auth_error=${encodeURIComponent(friendly)}`);
        return;
      }

      try {
        const { data: sessionData, error: sessionError } =
          await supabase.auth.getSession();

        if (sessionError) {
          throw sessionError;
        }

        const code = searchParams.get('code');
        if (!sessionData.session && code) {
          await exchangeOAuthCodeForSession(code);
        }

        if (!cancelled) {
          router.replace(nextPath);
        }
      } catch (err) {
        if (cancelled) return;
        if (isIdentityAlreadyExistsError(err)) {
          router.replace('/?auth_error=identity_already_exists');
          return;
        }
        setError(
          getErrorMessage(err, 'No se pudo iniciar sesión con Google.')
        );
      }
    }

    finishAuth();

    return () => {
      cancelled = true;
    };
  }, [router, searchParams, nextPath]);

  return (
    <div className="min-h-dvh text-text">
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-8">
        {error ? (
          <section className="rounded-2xl border border-border bg-surface p-6 text-center">
            <h1 className="mb-2 font-display text-lg font-bold text-text">
              Error de acceso
            </h1>
            <p className="mb-5 text-sm text-text-muted">{error}</p>
            <Link
              href="/"
              className="inline-flex rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105"
            >
              Volver a SUM
            </Link>
          </section>
        ) : (
          <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
            Conectando cuenta...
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
        <div className="min-h-dvh text-text">
          <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-8">
            <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
              Conectando cuenta...
            </p>
          </main>
        </div>
      }
    >
      <AuthCallbackContent />
    </Suspense>
  );
}
