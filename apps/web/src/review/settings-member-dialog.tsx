import {useEffect, useRef, useState} from "react";

import {api, type InstallationMember} from "@/api/client";
import {Button} from "@/components/ui/button";
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {NativeSelect, NativeSelectOption} from "@/components/ui/native-select";
import {errorMessage} from "@/lib/presentation";

type MemberRole = InstallationMember["role"];

export type MemberAction =
  | {readonly kind: "admit"}
  | {readonly kind: "activate" | "deactivate" | "rename"; readonly member: InstallationMember}
  | {readonly kind: "role"; readonly member: InstallationMember; readonly role: MemberRole};

const actionLabels = {
  admit: "Admit member",
  activate: "Activate member",
  deactivate: "Deactivate member",
  rename: "Rename member",
  role: "Change role",
} satisfies Record<MemberAction["kind"], string>;

function accessFor(role: MemberRole) {
  return role === "administrator"
    ? "Administrators manage every project, member access, API keys and public links."
    : "Members can manage artifacts in every project on this installation.";
}

function describeAction(action: MemberAction, groupsDecide: boolean) {
  if (action.kind === "admit") return "Use the email this person signs in with. No email will be sent.";
  const identity = <strong><bdi>{action.member.displayName}</bdi> (<bdi>{action.member.email}</bdi>)</strong>;
  switch (action.kind) {
    case "activate":
      return <>{identity} can sign in again. {accessFor(action.member.role)}</>;
    case "deactivate":
      return (
        <>
          {identity} will lose access to all projects and the API. Their artifacts, comments and attribution will remain.
          {groupsDecide
            ? " If their identity provider groups still admit them, their next sign-in restores access. Remove them from those groups to keep them out."
            : null}
        </>
      );
    case "rename":
      return <>Change the display name for {identity}.</>;
  }
  return <>{identity} will become {action.role === "administrator" ? "an administrator" : "a member"}. {accessFor(action.role)}</>;
}

function saveMember(action: MemberAction, name: string, email: string, role: MemberRole) {
  switch (action.kind) {
    case "admit":
      return api.admitMember(name.trim(), email.trim(), role);
    case "rename":
      return api.updateMemberDisplayName(action.member.id, name.trim());
    case "activate":
      return api.activateMember(action.member.id);
    case "deactivate":
      return api.deactivateMember(action.member.id);
  }
  return api.setMemberRole(action.member.id, action.role);
}

export function MemberDialog({action, groupsDecide, onClose, onSaved, origin}: {
  readonly action: MemberAction;
  readonly groupsDecide: boolean;
  readonly onClose: () => void;
  readonly onSaved: (member: InstallationMember) => void;
  readonly origin: HTMLElement;
}) {
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(action.kind === "rename" ? action.member.displayName : "");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  const savedId = useRef<string | null>(null);
  const problem = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error !== null) problem.current?.focus();
  }, [error]);
  const needsName = action.kind === "admit" || action.kind === "rename";
  const disabled = pending || (needsName && name.trim() === "")
    || (action.kind === "admit" && email.trim() === "")
    || (action.kind === "rename" && name.trim() === action.member.displayName);
  const submit = async () => {
    if (disabled) return;
    setPending(true);
    setError(null);
    try {
      const saved = await saveMember(action, name, email, role);
      savedId.current = saved.id;
      onSaved(saved);
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "Couldn’t update this member. Try again.");
      setPending(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => { if (!pending) setOpen(next); }}
      onOpenChangeComplete={(visible) => { if (!visible) onClose(); }}
      open={open}
    >
      <DialogContent
        className="as-management-dialog"
        finalFocus={() => savedId.current === null ? origin : document.getElementById(`member-${savedId.current}`)}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{actionLabels[action.kind]}</DialogTitle>
          <DialogDescription>{describeAction(action, groupsDecide)}</DialogDescription>
        </DialogHeader>
        <form
          aria-busy={pending}
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {needsName ? (
            <div className="grid gap-2">
              <Label htmlFor="member-name">Display name</Label>
              <Input
                autoComplete="off"
                disabled={pending}
                id="member-name"
                maxLength={200}
                onChange={(event) => setName(event.currentTarget.value)}
                required
                value={name}
              />
            </div>
          ) : null}
          {action.kind === "admit" ? (
            <>
              <div className="grid gap-2">
                <Label htmlFor="member-email">Email</Label>
                <Input
                  autoComplete="off"
                  disabled={pending}
                  id="member-email"
                  maxLength={320}
                  onChange={(event) => setEmail(event.currentTarget.value)}
                  required
                  type="email"
                  value={email}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="member-role">Role</Label>
                <NativeSelect
                  aria-describedby="member-access"
                  className="w-full"
                  disabled={pending}
                  id="member-role"
                  onChange={(event) => setRole(event.currentTarget.value === "administrator" ? "administrator" : "member")}
                  value={role}
                >
                  <NativeSelectOption value="member">Member</NativeSelectOption>
                  <NativeSelectOption value="administrator">Administrator</NativeSelectOption>
                </NativeSelect>
                <p className="text-sm text-muted-foreground" id="member-access">{accessFor(role)}</p>
              </div>
            </>
          ) : null}
          {error === null ? null : <p className="text-sm text-destructive" ref={problem} role="alert" tabIndex={-1}>{error}</p>}
          <DialogFooter>
            <Button disabled={pending} onClick={() => setOpen(false)} type="button" variant="outline">Cancel</Button>
            <Button disabled={disabled} type="submit" variant={action.kind === "deactivate" ? "destructive" : "default"}>
              {pending ? "Saving…" : actionLabels[action.kind]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
