'use client';

import { useMemo, useState } from 'react';
import { useGroupContext } from '../../../../components/group/GroupContext';
import { InviteCard } from '../../../../components/group/InviteCard';
import { LinkGuestModal } from '../../../../components/group/LinkGuestModal';
import { MembersSection } from '../../../../components/group/MembersSection';
import { MemberAvatar } from '../../../../components/ui/MemberAvatar';
import {
  detectUnlinkedGuests,
  formatGuestAppearanceCounts,
  formatLinkGuestResultMessage,
} from '../../../../lib/guests';
import type { LinkGuestResult } from '../../../../lib/types';

export default function GroupSettingsPage() {
  const {
    group,
    members,
    activeMembers,
    expenses,
    settlements,
    draws,
    gameMatches,
    tournaments,
    mySeat,
    isAdmin,
    onMemberAdded,
    onMemberUpdated,
    onPublicViewChanged,
    onGroupDeleted,
    reload,
    setError,
  } = useGroupContext();

  const [linkingGuestName, setLinkingGuestName] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);

  const unlinkedGuests = useMemo(
    () =>
      isAdmin ? detectUnlinkedGuests(tournaments, gameMatches, draws) : [],
    [isAdmin, tournaments, gameMatches, draws]
  );

  async function handleGuestLinked(result: LinkGuestResult) {
    setLinkingGuestName(null);
    setLinkNotice(formatLinkGuestResultMessage(result));
    await reload();
  }

  const unlinkedGuestsSection =
    isAdmin && (unlinkedGuests.length > 0 || linkNotice) ? (
      <section className="space-y-2.5">
        {linkNotice && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-positive/40 bg-positive/10 px-3.5 py-2.5 text-xs text-text">
            <span>{linkNotice}</span>
            <button
              type="button"
              onClick={() => setLinkNotice(null)}
              className="shrink-0 text-text-muted hover:text-text"
            >
              ×
            </button>
          </div>
        )}

        {unlinkedGuests.length > 0 && (
          <div className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
              <h2 className="font-display text-sm font-bold text-text">
                Invitados sin vincular
              </h2>
              <span className="text-xs tabular-nums text-text-muted">
                {unlinkedGuests.length}
              </span>
            </div>

            <ul className="divide-y divide-border/70">
              {unlinkedGuests.map((guest) => (
                <li
                  key={guest.key}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <MemberAvatar
                      name={guest.displayName}
                      seed={guest.displayName}
                      size="xs"
                      claimed={false}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-text">
                        {guest.displayName}
                      </p>
                      <p className="truncate text-[11px] tabular-nums text-text-muted">
                        {formatGuestAppearanceCounts(guest)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setLinkNotice(null);
                      setLinkingGuestName(guest.displayName);
                    }}
                    className="shrink-0 rounded-lg border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-text-muted transition hover:border-text-muted/50 hover:text-text"
                  >
                    Vincular
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    ) : null;

  return (
    <div className="space-y-6">
      <InviteCard group={group} onError={setError} />
      <MembersSection
        group={group}
        allMembers={members}
        activeMembers={activeMembers}
        expenses={expenses}
        settlements={settlements}
        mySeat={mySeat}
        isAdmin={isAdmin}
        onMemberAdded={onMemberAdded}
        onMemberUpdated={onMemberUpdated}
        onPublicViewChanged={onPublicViewChanged}
        onGroupDeleted={onGroupDeleted}
        onReload={reload}
        onError={setError}
        adminExtraSection={unlinkedGuestsSection}
      />

      {isAdmin && linkingGuestName !== null && (
        <LinkGuestModal
          open={true}
          groupId={group.id}
          guestName={linkingGuestName}
          activeMembers={activeMembers}
          onLinked={handleGuestLinked}
          onClose={() => setLinkingGuestName(null)}
        />
      )}
    </div>
  );
}
