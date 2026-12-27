'use client';

import { useEffect, useState } from 'react';
import type { Group } from '../../lib/types';
import { copyText } from '../../lib/utils';

type InviteCardProps = {
  group: Group;
  subtle?: boolean;
  onError: (message: string | null) => void;
};

export function InviteCard({
  group,
  subtle = false,
  onError,
}: InviteCardProps) {
  const [origin, setOrigin] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const inviteUrl = origin
    ? `${origin}/u/${group.invite_code}`
    : `/u/${group.invite_code}`;

  async function handleCopyInvite() {
    const url = `${window.location.origin}/u/${group.invite_code}`;
    const ok = await copyText(url);
    if (ok) {
      onError(null);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } else {
      onError('No se pudo copiar automáticamente.');
    }
  }

  async function handleShareInvite() {
    const url = `${window.location.origin}/u/${group.invite_code}`;

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function'
    ) {
      try {
        await navigator.share({
          title: `${group.name} · SUM`,
          text: `Únete a "${group.name}" en SUM`,
          url,
        });
        return;
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          err.name === 'AbortError'
        ) {
          return;
        }
      }
    }

    await handleCopyInvite();
  }

  return (
    <section className="rounded-2xl border border-border bg-surface p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-sm font-bold text-text">
            Invitación
          </h2>
          <span className="font-mono text-xs text-text-muted">
            {group.invite_code}
          </span>
        </div>
        <span className="text-[11px] text-text-muted">
          {group.is_public_view ? 'Vista pública' : 'Privado'}
        </span>
      </div>

      <p className="mb-3 truncate rounded-xl border border-border bg-bg px-3 py-2 font-mono text-xs text-text-muted">
        {inviteUrl}
      </p>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={handleCopyInvite}
          className="rounded-xl border border-border bg-surface-elevated px-3 py-2.5 text-sm font-medium text-text transition hover:border-text-muted/50"
        >
          {copiedInvite ? 'Copiado' : 'Copiar link'}
        </button>
        <button
          type="button"
          onClick={handleShareInvite}
          className={
            subtle
              ? 'rounded-xl border border-border bg-surface-elevated px-3 py-2.5 text-sm font-semibold text-text transition hover:border-text-muted/50'
              : 'rounded-xl bg-accent px-3 py-2.5 text-sm font-semibold text-accent-text transition hover:brightness-105'
          }
        >
          Compartir
        </button>
      </div>
    </section>
  );
}
