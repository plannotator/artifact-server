import {useEffect, useRef, useState} from "react";

import {api, type InstallationMember} from "@/api/client";
import {ErrorPanel, PageHeader, StatePanel, StatusBadge} from "@/components/product";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {NativeSelect, NativeSelectOption} from "@/components/ui/native-select";
import {formatTimestamp} from "@/lib/presentation";
import {MemberDialog, type MemberAction} from "./settings-member-dialog.tsx";

type Roster = Awaited<ReturnType<typeof api.members>>;
type OpenDialog = (action: MemberAction, origin: HTMLElement) => void;

function changedMember(action: MemberAction, member: InstallationMember) {
  const name = <bdi>{member.displayName}</bdi>;
  switch (action.kind) {
    case "admit":
      return <>Admitted {name} as {member.role === "administrator" ? "an administrator" : "a member"}.</>;
    case "activate":
      return <>{name} can sign in again.</>;
    case "deactivate":
      return <>{name} was deactivated.</>;
    case "rename":
      return <>Changed the display name to {name}.</>;
  }
  return <>{name} is now {action.role === "administrator" ? "an administrator" : "a member"}.</>;
}

/** Render admission controls only after the server identifies who manages membership. */
export function MembersScreen({viewerId}: {viewerId: string}) {
  const [roster, setRoster] = useState<Roster | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [filter, setFilter] = useState("");
  const nextDialogId = useRef(0);
  const [dialog, setDialog] = useState<{action: MemberAction; origin: HTMLElement; id: number} | null>(null);
  const [notice, setNotice] = useState<{id: string; text: React.ReactNode} | null>(null);
  const load = async () => {
    setError(null);
    try {
      setRoster(await api.members());
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Member list failed."));
    }
  };
  useEffect(() => { void load(); }, []);

  const groupsDecide = roster?.membershipSource === "issuer-groups";
  const members = roster?.members ?? [];
  const administrators = members.filter((member) => member.status === "active" && member.role === "administrator");
  const term = filter.trim().toLowerCase();
  const matches = (member: InstallationMember) => member.displayName.toLowerCase().includes(term)
    || member.email.toLowerCase().includes(term);
  const visible = members.filter(matches);
  const open: OpenDialog = (action, origin) => {
    setNotice(null);
    // A new action can start while the previous dialog is still animating out.
    nextDialogId.current += 1;
    setDialog({action, origin, id: nextDialogId.current});
  };
  const saved = (member: InstallationMember) => {
    if (roster === null || dialog === null) return;
    // Use the confirmed server record. A second list request could fail after a successful mutation.
    const exists = members.some(({id}) => id === member.id);
    setRoster({
      ...roster,
      members: exists ? members.map((entry) => entry.id === member.id ? member : entry) : [member, ...members],
    });
    if (!matches(member)) setFilter("");
    setNotice({id: member.id, text: changedMember(dialog.action, member)});
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        actions={roster === null || groupsDecide ? undefined : (
          <Button onClick={(event) => open({kind: "admit"}, event.currentTarget)} type="button">
            Admit member
          </Button>
        )}
        description={groupsDecide
          ? "Your identity provider's groups decide who is a member and each member's role. Group changes apply at the next sign-in."
          : "Membership applies to every project on this installation."}
        title="Members"
      />
      {error !== null ? <ErrorPanel error={error} onRetry={() => void load()} /> : null}
      {error === null && roster === null ? <p role="status">Loading members…</p> : null}
      {roster === null ? null : (
        <>
          <div className="as-member-search">
            <Input
              aria-label="Search members"
              onChange={(event) => {
                setNotice(null);
                setFilter(event.currentTarget.value);
              }}
              placeholder="Search by name or email"
              type="search"
              value={filter}
            />
            <span role="status">
              {term === "" ? "" : `${visible.length} of `}
              {members.length} {members.length === 1 ? "member" : "members"}
            </span>
          </div>
          {visible.length === 0 ? (
            <StatePanel
              action={term === "" ? undefined : (
                <Button onClick={() => setFilter("")} type="button" variant="outline">Clear search</Button>
              )}
              description={term === "" ? "Admit a member to give them access." : "Try another name or email."}
              title={term === "" ? "No members" : "No matching members"}
            />
          ) : (
            <div className="as-settings-table as-members-table">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Admitted</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((member) => (
                    <MemberRow
                      groupsDecide={groupsDecide}
                      isLastAdministrator={administrators.length === 1 && administrators[0]?.id === member.id}
                      isSelf={member.id === viewerId}
                      key={member.id}
                      member={member}
                      notice={notice?.id === member.id ? notice.text : null}
                      open={open}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {dialog === null ? null : (
        <MemberDialog
          action={dialog.action}
          groupsDecide={groupsDecide}
          key={dialog.id}
          onClose={() => setDialog((current) => current === dialog ? null : current)}
          onSaved={saved}
          origin={dialog.origin}
        />
      )}
    </div>
  );
}

function MemberRow({groupsDecide, isLastAdministrator, isSelf, member, notice, open}: {
  readonly groupsDecide: boolean;
  readonly isLastAdministrator: boolean;
  readonly isSelf: boolean;
  readonly member: InstallationMember;
  readonly notice: React.ReactNode;
  readonly open: OpenDialog;
}) {
  const active = member.status === "active";
  const fixed = isSelf || isLastAdministrator;
  const role = active && !fixed && !groupsDecide ? (
    <NativeSelect
      aria-label={`Role for ${member.displayName} (${member.email})`}
      className="w-40"
      onChange={(event) => open({
        kind: "role", member, role: event.currentTarget.value === "administrator" ? "administrator" : "member",
      }, event.currentTarget)}
      value={member.role}
    >
      <NativeSelectOption value="member">Member</NativeSelectOption>
      <NativeSelectOption value="administrator">Administrator</NativeSelectOption>
    </NativeSelect>
  ) : <span className="capitalize">{member.role}</span>;
  return (
    <tr
      className="border-b last:border-b-0"
      data-changed={notice !== null}
      id={`member-${member.id}`}
      tabIndex={-1}
    >
      <td>
        <strong><bdi>{member.displayName}</bdi></strong>
        {isSelf ? <span className="ml-2 text-muted-foreground">You</span> : null}
        <div className="text-muted-foreground"><bdi>{member.email}</bdi></div>
        {notice === null ? null : <p className="as-member-notice" role="status">{notice}</p>}
      </td>
      <td>
        <span className="as-settings-table__label">Role </span>{role}
        {isLastAdministrator && !isSelf ? <p>At least one administrator must stay active.</p> : null}
      </td>
      <td>
        <StatusBadge tone={active ? "primary" : "neutral"}>{member.status}</StatusBadge>
      </td>
      <td className="text-muted-foreground">
        <span className="as-settings-table__label">Admitted </span>
        <time dateTime={member.createdAt}>{formatTimestamp(member.createdAt)}</time>
      </td>
      <td>
        <div className="flex justify-end gap-1">
          {active ? (
            <Button onClick={(event) => open({kind: "rename", member}, event.currentTarget)} type="button" variant="ghost">
              Rename
            </Button>
          ) : null}
          {active && !fixed ? (
            <Button onClick={(event) => open({kind: "deactivate", member}, event.currentTarget)} type="button" variant="ghost">
              Deactivate
            </Button>
          ) : null}
          {active || groupsDecide ? null : (
            <Button onClick={(event) => open({kind: "activate", member}, event.currentTarget)} type="button" variant="outline">
              Activate
            </Button>
          )}
          {!active && groupsDecide ? (
            <span className="text-xs text-muted-foreground">Returns at sign-in if their groups admit them</span>
          ) : null}
        </div>
      </td>
    </tr>
  );
}
