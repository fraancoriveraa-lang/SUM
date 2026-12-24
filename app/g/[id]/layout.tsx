import type { Metadata } from 'next';
import { Suspense, type ReactNode } from 'react';
import { GroupShell } from '../../../components/group/GroupContext';

export const metadata: Metadata = {
  title: 'Inicio',
};

export default function GroupLayout({ children }: { children: ReactNode }) {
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
      <GroupShell>{children}</GroupShell>
    </Suspense>
  );
}
