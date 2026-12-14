import {useEffect, useRef, useState} from "react";
import type {InstallationMember, PrincipalCapability} from "@/api/client";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {DialogDescription, DialogFooter, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {NativeSelect, NativeSelectOption} from "@/components/ui/native-select";

const permissions = {
  "artifact:read": ["Read artifacts", "List artifacts and read their metadata."],
  "content-session:issue": ["Issue content sessions", "Open content that requires an account."],
  "artifact:create": ["Create artifacts", "Publish new artifacts."],
  "artifact:publish:any": ["Publish versions", "Add versions to existing artifacts."],
  "artifact:manage:any": ["Manage artifacts", "Restore versions, change access or tags, and delete artifacts."],
  "project:manage": ["Manage projects", "Create, rename, archive and reopen projects."],
  "comment:write": ["Manage comments", "Read, reply to and resolve comments."],
  "agent:connect": ["Connect agents", "Register an agent and collect comments sent to it."],
} satisfies Record<PrincipalCapability, readonly [string, string]>;

const groups = [
  {label: "Reading", items: ["artifact:read", "content-session:issue"]},
  {label: "Publishing", items: ["artifact:create", "artifact:publish:any"]},
  {label: "Administration", items: ["artifact:manage:any", "project:manage"]},
  {label: "Review", items: ["comment:write", "agent:connect"]},
] as const;

export interface KeyDraft {
  readonly name: string;
  readonly capabilities: readonly PrincipalCapability[];
  readonly expiresAt: string;
  readonly memberId: string | undefined;
}

/** Native datetime-local fields use a wall clock. Convert only after validating
 * against the browser's time zone, including skipped spring-forward minutes. */
function localMinute(date: Date): string {
  const local = date.getTime() - date.getTimezoneOffset() * 60_000;
  return new Date(local).toISOString().slice(0, 16);
}

function expirationProblem(value: string, date: Date) {
  if (value === "") return null;
  if (!Number.isFinite(date.getTime()) || localMinute(date) !== value) return "Choose a valid local date and time.";
  return date.getTime() <= Date.now() ? "Choose a future date and time." : null;
}

export function KeySummary({name, capabilities, owner, expiresAt}: {
  readonly name: string;
  readonly capabilities: readonly PrincipalCapability[];
  readonly owner: string;
  readonly expiresAt: string;
}) {
  return (
    <dl className="as-key-summary">
      <dt>Name</dt><dd><bdi>{name}</bdi></dd>
      <dt>Owner</dt><dd><bdi>{owner}</bdi></dd>
      <dt>Expires</dt>
      <dd>
        <time dateTime={expiresAt}>
          {new Date(expiresAt).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "long"})}
        </time>
      </dd>
      <dt>Permissions ({capabilities.length})</dt>
      <dd>
        <ul>
          {capabilities.map((value) => (
            <li key={value}>
              {permissions[value][0]}
              <code>{value}</code>
            </li>
          ))}
        </ul>
      </dd>
    </dl>
  );
}

export function IssueKey({members, pending, error, onSubmit, onEdit}: {
  readonly members: readonly InstallationMember[];
  readonly pending: boolean;
  readonly error: string | null;
  readonly onSubmit: (draft: KeyDraft) => void;
  readonly onEdit: () => void;
}) {
  const [name, setName] = useState("");
  const [expiration, setExpiration] = useState("");
  const [memberId, setMemberId] = useState("");
  const [selected, setSelected] = useState<readonly PrincipalCapability[]>([]);
  const [review, setReview] = useState(false);
  const [timeError, setTimeError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const expires = new Date(expiration);
  const problem = timeError ?? expirationProblem(expiration, expires);
  const owner = members.find((member) => member.id === memberId);
  const ownerLabel = owner ? `${owner.displayName} · ${owner.email}` : "Service principal";
  const complete = name.trim() !== "" && expiration !== "" && problem === null && selected.length > 0;
  const toggle = (capability: PrincipalCapability, checked: boolean) => {
    setSelected((current) => checked
      ? [...current, capability]
      : current.filter((item) => item !== capability));
  };
  useEffect(() => {
    if (review) title.current?.focus();
    else nameField.current?.focus();
  }, [review]);
  const advance = () => {
    const issue = expirationProblem(expiration, expires);
    if (issue !== null) {
      setTimeError(issue);
      return;
    }
    if (!complete || pending) return;
    if (!review) {
      setReview(true);
      return;
    }
    onSubmit({
      capabilities: selected,
      expiresAt: expires.toISOString(),
      memberId: memberId === "" ? undefined : memberId,
      name: name.trim(),
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1}>{review ? "Review API key" : "Issue API key"}</DialogTitle>
        <DialogDescription>
          {review ? "Check the owner and permissions. The secret will appear once." : "Choose only the permissions this key needs."}
        </DialogDescription>
      </DialogHeader>
      {review ? (
        <div className="as-key-scroll">
          <KeySummary capabilities={selected} expiresAt={expires.toISOString()} name={name.trim()} owner={ownerLabel} />
        </div>
      ) : (
        <div className="as-key-scroll">
          <div className="grid gap-2">
            <Label htmlFor="api-key-name">Name</Label>
            <Input
              autoComplete="off"
              id="api-key-name"
              maxLength={200}
              onChange={(event) => setName(event.currentTarget.value)}
              ref={nameField}
              value={name}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="api-key-expiration">Expires at</Label>
            <Input
              aria-describedby="expiration-zone"
              aria-invalid={problem !== null}
              id="api-key-expiration"
              min={localMinute(new Date())}
              onChange={(event) => {
                setTimeError(null);
                setExpiration(event.currentTarget.value);
              }}
              type="datetime-local"
              value={expiration}
            />
            <p className="text-sm text-muted-foreground" id="expiration-zone">
              Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="api-key-owner">Owner</Label>
            <NativeSelect className="w-full" id="api-key-owner" onChange={(event) => setMemberId(event.currentTarget.value)} value={memberId}>
              <NativeSelectOption value="">Service principal</NativeSelectOption>
              {members.filter((member) => member.status === "active").map((member) => (
                <NativeSelectOption key={member.id} value={member.id}>
                  {member.displayName} · {member.email}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {groups.map(({label, items}) => (
            <fieldset className="as-key-permissions" key={label}>
              <legend>{label}</legend>
              {items.map((value) => (
                <label key={value}>
                  <Checkbox checked={selected.includes(value)} onCheckedChange={(checked) => toggle(value, checked)} />
                  <span>
                    {permissions[value][0]}
                    <small>{permissions[value][1]}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      )}
      <div className="grid min-w-0 gap-3">
        {review ? null : (
          <p className="as-key-recap">
            <span title={ownerLabel}><bdi>{ownerLabel}</bdi></span>
            <span>{expiration === "" || problem !== null ? "Set an expiry" : expires.toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"})}</span>
            <span>{selected.length} selected</span>
          </p>
        )}
        {problem === null && error === null ? null : <p className="text-sm text-destructive" role="alert">{problem ?? error}</p>}
        <DialogFooter>
          {review ? (
            <Button
              disabled={pending}
              onClick={() => {
                onEdit();
                setReview(false);
              }}
              type="button"
              variant="outline"
            >
              Edit
            </Button>
          ) : null}
          <Button disabled={!complete || pending} onClick={advance} type="button">
            {pending ? "Issuing…" : review ? "Issue API key" : "Review key"}
          </Button>
        </DialogFooter>
      </div>
    </>
  );
}
