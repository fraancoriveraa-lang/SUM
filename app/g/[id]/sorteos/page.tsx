'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DrawsModule } from '../../../../components/draws/DrawsModule';

function GroupDrawsContent() {
  const searchParams = useSearchParams();
  const initialEventId = searchParams.get('eventId');
  return <DrawsModule initialEventId={initialEventId} />;
}

export default function GroupDrawsPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando sorteos...
        </p>
      }
    >
      <GroupDrawsContent />
    </Suspense>
  );
}
