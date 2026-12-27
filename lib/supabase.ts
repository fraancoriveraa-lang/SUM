import { createClient, type Session, type User } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const supabase =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey)
    : null;

let pendingSession: Promise<Session> | null = null;
let oauthExchangeInProgress = false;

export function sanitizeNextPath(
  nextPath: string | null | undefined
): string | null {
  if (typeof nextPath !== 'string') return null;
  const trimmed = nextPath.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    /[\r\n]/.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function getAuthCallbackUrl(nextPath?: string): string {
  const safeNext = sanitizeNextPath(nextPath);
  const base =
    typeof window === 'undefined'
      ? '/auth/callback'
      : `${window.location.origin}/auth/callback`;
  if (!safeNext) return base;
  return `${base}?next=${encodeURIComponent(safeNext)}`;
}

export function isOAuthExchangeInProgress(): boolean {
  return oauthExchangeInProgress;
}

export async function exchangeOAuthCodeForSession(code: string): Promise<void> {
  if (!supabase) {
    throw new Error('Falta configurar Supabase.');
  }
  oauthExchangeInProgress = true;
  try {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      throw error;
    }
  } finally {
    oauthExchangeInProgress = false;
  }
}

export function hasPendingOAuthParams(): boolean {
  if (typeof window === 'undefined') return false;

  const search = new URLSearchParams(window.location.search);
  if (
    search.has('code') ||
    search.has('error') ||
    search.has('error_code') ||
    search.has('error_description') ||
    search.has('access_token')
  ) {
    return true;
  }

  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash) return false;

  const hash = new URLSearchParams(rawHash);
  return (
    hash.has('access_token') ||
    hash.has('refresh_token') ||
    hash.has('error') ||
    hash.has('error_code') ||
    hash.has('error_description')
  );
}

export function isAnonymousUser(user: User | null | undefined): boolean {
  if (!user) return false;
  if (typeof user.is_anonymous === 'boolean') {
    return user.is_anonymous;
  }
  const hasGoogleOrEmail =
    Boolean(user.email) || (user.identities?.length ?? 0) > 0;
  return !hasGoogleOrEmail;
}

export function isIdentityAlreadyExistsError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'string') {
    return /identity_already_exists|already\s+(linked|exists|registered|associated|in\s+use)/i.test(
      err
    );
  }
  if (typeof err === 'object') {
    const record = err as {
      code?: unknown;
      error_code?: unknown;
      message?: unknown;
    };
    if (
      record.code === 'identity_already_exists' ||
      record.error_code === 'identity_already_exists'
    ) {
      return true;
    }
    if (typeof record.message === 'string') {
      return /identity_already_exists|identity.*already|already\s+(linked|exists|registered|associated|in\s+use)/i.test(
        record.message
      );
    }
  }
  return false;
}

export async function ensureAnonymousSession(): Promise<Session> {
  if (!supabase) {
    throw new Error(
      'Faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY en .env.local. Guardá el archivo y reiniciá npm run dev.'
    );
  }

  const { data: existing, error: sessionError } =
    await supabase.auth.getSession();

  if (sessionError) {
    throw sessionError;
  }

  if (existing.session) {
    return existing.session;
  }

  // No crear una sesión anónima nueva si hay un retorno OAuth o exchangeCodeForSession en curso
  if (oauthExchangeInProgress || hasPendingOAuthParams()) {
    throw new Error(
      'Hay un inicio de sesión con Google en curso. Esperá un momento y volvé a intentar.'
    );
  }

  if (!pendingSession) {
    pendingSession = supabase.auth
      .signInAnonymously()
      .then(({ data, error }) => {
        if (error) throw error;
        if (!data.session) {
          throw new Error(
            'Supabase no devolvió una sesión. Confirmá que "Allow anonymous sign-ins" esté activo.'
          );
        }
        return data.session;
      })
      .finally(() => {
        pendingSession = null;
      });
  }

  return pendingSession;
}

export async function signInWithGoogle(nextPath?: string): Promise<void> {
  if (!supabase) {
    throw new Error('Falta configurar Supabase en .env.local.');
  }

  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: getAuthCallbackUrl(nextPath),
    },
  });

  if (error) {
    throw error;
  }
}

export async function linkWithGoogle(nextPath?: string): Promise<void> {
  if (!supabase) {
    throw new Error('Falta configurar Supabase en .env.local.');
  }

  const { data, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) {
    throw sessionError;
  }

  const user = data.session?.user;
  if (!user) {
    await signInWithGoogle(nextPath);
    return;
  }

  if (!isAnonymousUser(user)) {
    return;
  }

  const { error } = await supabase.auth.linkIdentity({
    provider: 'google',
    options: {
      redirectTo: getAuthCallbackUrl(nextPath),
    },
  });

  if (error) {
    throw error;
  }
}

export async function signOut(): Promise<void> {
  if (!supabase) {
    throw new Error('Falta configurar Supabase en .env.local.');
  }

  const { error } = await supabase.auth.signOut();
  if (error) {
    throw error;
  }
}
