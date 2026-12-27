'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { GamesModule } from '../../../../components/games/GamesModule';

function GroupGamesContent() {
  const searchParams = useSearchParams();
  const initialEventId = searchParams.get('eventId');
  const newParam = searchParams.get('new');
  const initialNewMode =
    newParam === 'tournament'
      ? 'tournament'
      : newParam === '1'
        ? 'match'
        : null;

  return (
    <GamesModule
      initialEventId={initialEventId}
      initialNewMode={initialNewMode}
    />
  );
}

export default function GroupGamesPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando torneos...
        </p>
      }
    >
      <GroupGamesContent />
    </Suspense>
  );
}
