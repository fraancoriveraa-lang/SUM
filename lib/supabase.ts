import { createClient, type Session } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const supabase =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey)
    : null;

let pendingSession: Promise<Session> | null = null;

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
