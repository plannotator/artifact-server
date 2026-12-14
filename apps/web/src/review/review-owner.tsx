import {Dialog} from "@base-ui/react/dialog";
import {useCallback, useEffect, useRef, useState} from "react";

import {
  api,
  type Artifact,
  type InstallationMember,
  type Principal,
} from "@/api/client";
import {isDirectAdministrator} from "./artifact-ownership.ts";

/**
 * The owner of one artifact, for the Details inspector. Administrators see the
 * owner's name and can hand the artifact to another active member; everyone
 * else sees "You" for their own artifacts and "Another member" otherwise, since
 * only administrators can read the member directory.
 */
export function ArtifactOwner({
  artifact,
  onTransfer,
  viewer,
}: {
  readonly artifact: Artifact;
  /** Hand the artifact over; rejects with a message fit to show as is. */
  readonly onTransfer: (ownerPrincipalId: string) => Promise<void>;
  readonly viewer: Principal;
}) {
  const administrator = isDirectAdministrator(viewer);
  const [members, setMembers] = useState<readonly InstallationMember[] | null>(null);
  const [membersError, setMembersError] = useState<Error | null>(null);
  const mounted = useRef(true);

  const loadMembers = useCallback(async (): Promise<void> => {
    if (!administrator) return;
    try {
      const listed = await api.members();
      if (!mounted.current) return;
      setMembers(listed.members);
      setMembersError(null);
    } catch (caught) {
      if (!mounted.current) return;
      setMembersError(caught instanceof Error
        ? caught
        : new Error("The member list could not be loaded."));
    }
  }, [administrator]);

  useEffect(() => {
    mounted.current = true;
    void loadMembers();
    return () => {
      mounted.current = false;
    };
  }, [loadMembers]);

  const ownerId = artifact.ownerPrincipalId;
  const ownerMember = members?.find((member) => member.id === ownerId) ?? null;
  const ownerName = ownerId === null
    ? "Not recorded"
    : ownerId === viewer.id
      ? "You"
      : !administrator
        ? "Another member"
        : ownerMember?.displayName ?? ownerId;
  const showsId = ownerName === ownerId;

  return (
    <span className="as-owner">
      <span
        aria-live="polite"
        className={showsId ? "as-owner__name as-mono" : "as-owner__name"}
        title={ownerId ?? undefined}
      >
        {ownerName}
      </span>
      {administrator ? (
        <ChangeOwnerControl
          artifact={artifact}
          currentOwnerName={ownerName === "You" ? "you" : ownerName}
          members={members}
          membersError={membersError}
          onRefreshMembers={loadMembers}
          onTransfer={onTransfer}
        />
      ) : null}
    </span>
  );
}

function ChangeOwnerControl({
  artifact,
  currentOwnerName,
  members,
  membersError,
  onRefreshMembers,
  onTransfer,
}: {
  readonly artifact: Artifact;
  readonly currentOwnerName: string;
  readonly members: readonly InstallationMember[] | null;
  readonly membersError: Error | null;
  readonly onRefreshMembers: () => Promise<void>;
  readonly onTransfer: (ownerPrincipalId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = (members ?? []).filter((member) =>
    member.status === "active" && member.id !== artifact.ownerPrincipalId);
  const selectedStillListed = candidates.some((member) => member.id === selected);

  const updateOpen = (next: boolean): void => {
    if (pending) return;
    setOpen(next);
    setSelected("");
    setError(null);
    // Members change while the panel stays open; offer the current list.
    if (next) void onRefreshMembers();
  };
  const confirm = async (): Promise<void> => {
    if (selected === "") return;
    setPending(true);
    setError(null);
    try {
      await onTransfer(selected);
      setPending(false);
      setOpen(false);
      setSelected("");
    } catch (caught) {
      setPending(false);
      setError(caught instanceof Error ? caught.message : "The owner could not be changed.");
      await onRefreshMembers();
    }
  };

  return (
    <Dialog.Root onOpenChange={updateOpen} open={open}>
      <Dialog.Trigger className="as-inspector-section__action as-owner__action">
        Change
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>Change owner</Dialog.Title>
          <Dialog.Description>
            {artifact.name} is owned by {currentOwnerName}. The new owner can manage it
            {artifact.accessSetting === "restricted"
              ? ", and because it is restricted, only the new owner and administrators will see it. The current owner loses access at once."
              : " and choose who sees it."}
          </Dialog.Description>
          {membersError !== null ? (
            <p className="as-confirm-dialog__error" role="alert">{membersError.message}</p>
          ) : members === null ? (
            <p>Loading members…</p>
          ) : candidates.length === 0 ? (
            <p>No other active member can own this artifact. Admit or reactivate a member in Settings first.</p>
          ) : (
            <label>
              <span>New owner</span>
              <select
                disabled={pending}
                onChange={(event) => setSelected(event.currentTarget.value)}
                value={selectedStillListed ? selected : ""}
              >
                <option disabled value="">Choose a member</option>
                {candidates.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.displayName} · {member.email}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error === null ? null : (
            <p className="as-confirm-dialog__error" role="alert">{error}</p>
          )}
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button" disabled={pending}>Cancel</Dialog.Close>
            <button
              className="as-button as-button--primary"
              disabled={pending || !selectedStillListed}
              onClick={() => void confirm()}
              type="button"
            >
              {pending ? "Changing…" : "Change owner"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
