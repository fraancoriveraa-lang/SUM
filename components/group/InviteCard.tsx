'use client';

import { useEffect, useState } from 'react';
import type { Group } from '../../lib/types';
import { copyText } from '../../lib/utils';

type InviteCardProps = {
  group: Group;
  onError: (message: string | null) => void;
};

export function InviteCard({ group, onError }: InviteCardProps) {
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
      onError('No se pudo copiar automáticamente. Copiá el link de arriba.');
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
          text: `Sumate a "${group.name}" en SUM`,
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
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-zinc-200">
          Invitar al grupo
        </h2>
        <span className="text-[11px] text-zinc-500">
          {group.is_public_view
            ? 'Vista pública activa'
            : 'Solo integrantes ven gastos'}
        </span>
      </div>

      <p className="mb-3 truncate rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-300">
        {inviteUrl}
      </p>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={handleCopyInvite}
          className="rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-100 transition hover:bg-zinc-700"
        >
          {copiedInvite ? 'Link copiado' : 'Copiar link'}
        </button>
        <button
          type="button"
          onClick={handleShareInvite}
          className="rounded-xl bg-zinc-100 px-3 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-white"
        >
          Compartir
        </button>
      </div>
    </section>
  );
}
