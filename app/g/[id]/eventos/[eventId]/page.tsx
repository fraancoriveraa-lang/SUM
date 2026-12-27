'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { EventDetailView } from '../../../../../components/events/EventDetailView';

function EventDetailContent() {
  const params = useParams<{ id: string; eventId: string }>();
  const eventId = typeof params.eventId === 'string' ? params.eventId : '';
  return <EventDetailView eventId={eventId} />;
}

export default function GroupEventDetailPage() {
  return (
    <Suspense
      fallback={
        <p className="rounded-2xl border border-border bg-surface/60 px-4 py-8 text-center text-sm text-text-muted">
          Cargando evento...
        </p>
      }
    >
      <EventDetailContent />
    </Suspense>
  );
}
