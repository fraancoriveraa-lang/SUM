'use client';

import { useGroupContext } from '../../../../components/group/GroupContext';
import { InviteCard } from '../../../../components/group/InviteCard';
import { MembersSection } from '../../../../components/group/MembersSection';

export default function GroupSettingsPage() {
  const {
    group,
    members,
    activeMembers,
    expenses,
    settlements,
    mySeat,
    isAdmin,
    onMemberAdded,
    onMemberUpdated,
    onPublicViewChanged,
    onGroupDeleted,
    reload,
    setError,
  } = useGroupContext();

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
      />
    </div>
  );
}
