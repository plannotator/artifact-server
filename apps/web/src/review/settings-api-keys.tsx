import {useEffect, useState} from "react";

import {api, type InstallationMember, type IssuedApiKey, type ManagedApiKey} from "@/api/client";
import {ErrorPanel, PageHeader, StatePanel} from "@/components/product";
import {Button} from "@/components/ui/button";
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {errorMessage, formatTimestamp} from "@/lib/presentation";
import {IssueKey, KeySummary, type KeyDraft} from "./settings-key-issue.tsx";
import {KeySecret} from "./settings-key-secret.tsx";

type KeyAction =
  | {readonly kind: "issue"}
  | {readonly kind: "rotate" | "revoke"; readonly key: ManagedApiKey};

function keyOwner(key: ManagedApiKey, members: readonly InstallationMember[], administrator: boolean) {
  if (key.principalKind === "service") return "Service principal";
  if (!administrator) return "You";
  const owner = members.find((member) => member.id === key.principalId);
  if (owner === undefined) return key.principalId;
  const status = owner.status === "inactive" ? " · inactive" : "";
  return `${owner.displayName} · ${owner.email}${status}`;
}

/** Member sessions use the server's own-key listing. Only administrators load the roster. */
export function ApiKeysScreen({administrator}: {readonly administrator: boolean}) {
  const [keys, setKeys] = useState<readonly ManagedApiKey[]>([]);
  const [members, setMembers] = useState<readonly InstallationMember[]>([]);
  const [action, setAction] = useState<KeyAction | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [listed, people] = await Promise.all([
        api.apiKeys(),
        administrator ? api.members().then((roster) => roster.members) : Promise.resolve([]),
      ]);
      setKeys(listed);
      setMembers(people);
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("API key list failed."));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const open = (next: KeyAction) => {
    setNotice(null);
    setAction(next);
  };
  const close = (result?: ManagedApiKey) => {
    setAction(null);
    if (result === undefined) return;
    // The server returns the replacement and its old ID. Never copy the token into the list.
    setKeys((current) => result.revokedAt === null
      ? [result, ...current.filter((item) => item.id !== result.id)]
      : current.map((item) => item.id === result.id ? result : item));
    const change = result.revokedAt !== null ? "Revoked" : result.rotatedFromId === null ? "Issued" : "Rotated";
    setNotice(`${change} ${result.name}.`);
    window.requestAnimationFrame(() => document.getElementById(`key-${result.id}`)?.focus());
  };
  const replaced = new Set(keys.map((key) => key.rotatedFromId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        actions={administrator ? (
          <Button disabled={loading || error !== null} onClick={() => open({kind: "issue"})} type="button">
            Issue API key
          </Button>
        ) : null}
        description={administrator
          ? "Give a member or service access until a chosen date. Each new secret appears once."
          : "Rotate your own keys here. An administrator can issue or revoke a key for you."}
        {...(administrator ? {} : {eyebrow: "Your account"})}
        title="API keys"
      />
      {action === null ? null : (
        <KeyDialog action={action} administrator={administrator} members={members} onClose={close} />
      )}
      {notice === null ? null : <p role="status">{notice}</p>}
      {error === null ? null : <ErrorPanel error={error} onRetry={() => void load()} />}
      {loading ? <p role="status">Loading API keys…</p> : null}
      {error === null && !loading && keys.length === 0 ? (
        <StatePanel
          description={administrator
            ? "Create a key for a member or a service that needs access to this installation."
            : "An administrator issues API keys. Ask one to issue a key for you."}
          title={administrator ? "No managed API keys" : "No API keys issued to you"}
        />
      ) : null}
      <div className="as-key-list">
        {keys.map((key) => {
          const revoked = key.revokedAt !== null || replaced.has(key.id);
          const expired = new Date(key.expiresAt).getTime() <= now;
          return (
            <article className="as-key-record" id={`key-${key.id}`} key={key.id} tabIndex={-1}>
              <div>
                <h2><bdi>{key.name}</bdi></h2>
                <p className="as-key-prefix" dir="ltr">{key.prefix}…</p>
                <p>Owner · <bdi>{keyOwner(key, members, administrator)}</bdi></p>
              </div>
              <div>
                <p className="as-key-record__state">
                  <strong>{revoked ? "Revoked" : expired ? "Expired" : "Active"}</strong>
                  {revoked && key.revokedAt !== null
                    ? <time dateTime={key.revokedAt}>{formatTimestamp(key.revokedAt)}</time>
                    : revoked ? "Replaced by rotation" : (
                      <time dateTime={key.expiresAt}>{expired ? "" : "Expires "}{formatTimestamp(key.expiresAt)}</time>
                    )}
                </p>
                <ul aria-label="Permissions">
                  {key.capabilities.map((capability) => <li key={capability}>{capability}</li>)}
                </ul>
              </div>
              {revoked || expired ? null : (
                <div className="as-key-record__actions">
                  <Button onClick={() => open({kind: "rotate", key})} type="button" variant="outline">Rotate</Button>
                  {administrator ? (
                    <Button onClick={() => open({kind: "revoke", key})} type="button" variant="ghost">Revoke</Button>
                  ) : null}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function KeyDialog({action, administrator, members, onClose}: {
  readonly action: KeyAction;
  readonly administrator: boolean;
  readonly members: readonly InstallationMember[];
  readonly onClose: (result?: ManagedApiKey) => void;
}) {
  const [issued, setIssued] = useState<IssuedApiKey | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState(false);

  const submit = async (draft?: KeyDraft) => {
    if (pending || issued !== null) return;
    setPending(true);
    setError(null);
    try {
      if (action.kind === "revoke") {
        onClose(await api.revokeApiKey(action.key.id));
      } else if (action.kind === "rotate") {
        setIssued(await api.rotateApiKey(action.key.id));
      } else if (draft !== undefined) {
        setIssued(await api.issueApiKey(draft.name, draft.expiresAt, draft.capabilities, draft.memberId));
      }
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "Couldn’t update this key.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      onOpenChange={(next, details) => {
        if (next) return;
        if (pending || issued !== null) {
          details.cancel();
          if (issued !== null) setWarning(true);
          return;
        }
        onClose();
      }}
      open
    >
      <DialogContent
        className="as-management-dialog as-key-dialog"
        data-mode={issued === null ? action.kind : "secret"}
        showCloseButton={!pending}
      >
        {issued !== null ? (
          <KeySecret issued={issued} onClose={() => onClose(issued.apiKey)} warning={warning} />
        ) : action.kind === "issue" ? (
          <IssueKey
            error={error}
            members={members}
            onEdit={() => setError(null)}
            onSubmit={(draft) => void submit(draft)}
            pending={pending}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{action.kind === "rotate" ? "Rotate API key" : "Revoke API key"}</DialogTitle>
              <DialogDescription>
                {action.kind === "rotate"
                  ? "The current secret will stop working immediately. Update every client with the replacement. The owner, permissions and expiry stay the same."
                  : "Clients using this key will lose access immediately. Past actions will keep their attribution."}
              </DialogDescription>
            </DialogHeader>
            <div className="as-key-scroll">
              <KeySummary {...action.key} owner={keyOwner(action.key, members, administrator)} />
            </div>
            <div className="grid min-w-0 gap-3">
              {error === null ? null : <p className="text-sm text-destructive" role="alert">{error}</p>}
              <DialogFooter>
                <Button disabled={pending} onClick={() => onClose()} type="button" variant="outline">Cancel</Button>
                <Button
                  disabled={pending}
                  onClick={() => void submit()}
                  type="button"
                  variant={action.kind === "revoke" ? "destructive" : "default"}
                >
                  {pending ? "Saving…" : action.kind === "rotate" ? "Rotate API key" : "Revoke API key"}
                </Button>
              </DialogFooter>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
