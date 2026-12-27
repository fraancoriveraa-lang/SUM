'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { SecretSantaModule } from '../../../../components/secret-santa/SecretSantaModule';

function GroupSecretSantaContent() {
  const searchParams = useSearchParams();
  const initialEventId = searchParams.get('eventId');
  const initialOpenCreate = searchParams.get('new') === '1';

  return (
    <SecretSantaModule
      initialEventId={initialEventId}
      initialOpenCreate={initialOpenCreate}
    />
  );
}

export default function GroupSecretSantaPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando Amigo Invisible...
        </p>
      }
    >
      <GroupSecretSantaContent />
    </Suspense>
  );
}
