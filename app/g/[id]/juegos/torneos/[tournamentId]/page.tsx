'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { TournamentDetailView } from '../../../../../../components/games/TournamentDetailView';

function TournamentDetailContent() {
  const params = useParams<{ id: string; tournamentId: string }>();
  const tournamentId =
    typeof params.tournamentId === 'string' ? params.tournamentId : '';
  return <TournamentDetailView tournamentId={tournamentId} />;
}

export default function GroupTournamentDetailPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando torneo...
        </p>
      }
    >
      <TournamentDetailContent />
    </Suspense>
  );
}
