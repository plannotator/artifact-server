import {useId, useRef, useState} from "react";

import {ArrowDown01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";

import {api, type AgentDispatch, type AgentPresence} from "@/api/client";
import type {DispatchBundle} from "@/components/dispatch/dispatch-bundle";
import {
  maximumDispatchBundleSize,
  maximumDispatchNoteCharacters,
} from "@/components/dispatch/dispatch-limits";
import type {DispatchFeedback} from "@/components/dispatch/dispatch-toast";
import type {AgentDestination} from "@/components/dispatch/use-agent-destination";
import {PresenceGlyph, presenceRing} from "@/components/dispatch/presence-avatar";
import {Button} from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {Label} from "@/components/ui/label";
import {Popover, PopoverContent, PopoverTrigger} from "@/components/ui/popover";
import {Textarea} from "@/components/ui/textarea";
import {errorMessage, formatRelativeTime} from "@/lib/presentation";

function annotationCount(count: number): string {
  return count === 1 ? "1 annotation" : `${count} annotations`;
}

function dispatchBatches(threadIds: readonly string[]): readonly (readonly string[])[] {
  return Array.from(
    {length: Math.ceil(threadIds.length / maximumDispatchBundleSize)},
    (_, index) => threadIds.slice(
      index * maximumDispatchBundleSize,
      (index + 1) * maximumDispatchBundleSize,
    ),
  );
}

interface DispatchAttemptResult {
  readonly dispatches: readonly AgentDispatch[];
  readonly failure: Error | null;
}

async function createDispatchBatches(
  projectId: string,
  agentId: string,
  note: string | null,
  batches: readonly (readonly string[])[],
  idempotencyKeys: readonly string[],
  index = 0,
  created: readonly AgentDispatch[] = [],
): Promise<DispatchAttemptResult> {
  const threadIds = batches[index];
  if (threadIds === undefined) return {dispatches: created, failure: null};
  try {
    const result = await api.createAgentDispatch(
      projectId,
      {agentId, note, threadIds},
      idempotencyKeys[index] ?? crypto.randomUUID(),
    );
    return createDispatchBatches(
      projectId,
      agentId,
      note,
      batches,
      idempotencyKeys,
      index + 1,
      [...created, result.dispatch],
    );
  } catch (caught) {
    return {
      dispatches: created,
      failure: caught instanceof Error ? caught : new Error("Sending failed."),
    };
  }
}

/**
 * Send one exact annotation set to an agent with an honest tier-aware control.
 *
 * The remembered destination is a per-principal, per-project convenience. A
 * disconnected remembered agent disables the main action instead of silently
 * choosing another. The caret remains available to pick a connected agent or
 * add the optional bundle note. Sets above the server's per-dispatch bound are
 * split into ordered batches while one human click remains the initiating act.
 */
export function SendToAgentControl({
  destination,
  buttonSize = "xs",
  buttonVariant = "outline",
  feedback,
  label,
  onRefresh,
  oneAgentLabel,
  openCount,
  projectId,
  reasonDisplay = "inline",
  resolveBundle,
}: {
  readonly destination: AgentDestination;
  readonly buttonSize?: "default" | "sm" | "xs";
  readonly buttonVariant?: "default" | "outline" | "secondary";
  readonly feedback: DispatchFeedback;
  /** Label used before the first destination is chosen. */
  readonly label: string;
  readonly onRefresh: () => Promise<void>;
  /** Exact number of open, undispatched annotations represented. */
  readonly openCount: number;
  readonly oneAgentLabel?: (name: string) => string;
  readonly projectId: string;
  /** Whether this control repeats its disabled-state explanation beside the buttons. */
  readonly reasonDisplay?: "hidden" | "inline";
  readonly resolveBundle: () => Promise<DispatchBundle>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [quickPending, setQuickPending] = useState(false);
  const [dialogAgents, setDialogAgents] = useState<readonly AgentPresence[]>([]);
  const [bundle, setBundle] = useState<DispatchBundle | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const attemptKeys = useRef<readonly string[]>([]);
  const dialogId = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const {mainAgent, disconnectedName, connected, busy, setBusy} = destination;
  const noAgents = connected.length === 0;
  const nothingToSend = openCount === 0;
  const mainReason = nothingToSend
    ? "Nothing open to send."
    : disconnectedName !== null
      ? `${disconnectedName} disconnected — pick another`
      : noAgents
        ? "No agent connected — connect one to send."
        : null;
  const mainLabel = mainAgent === null
    ? disconnectedName === null || oneAgentLabel === undefined
      ? label
      : oneAgentLabel(disconnectedName)
    : oneAgentLabel === undefined
      ? label
      : oneAgentLabel(mainAgent.displayName);
  const trimmedNote = note.trim();
  const noteTooLong = trimmedNote.length > maximumDispatchNoteCharacters;
  const connectedDialogAgents = dialogAgents.filter((agent) => agent.connected);
  const threadIds = bundle?.threadIds ?? [];

  const reportAttempt = async (
    agent: AgentPresence,
    resolved: DispatchBundle,
    result: DispatchAttemptResult,
  ): Promise<void> => {
    if (result.dispatches.length > 0) {
      destination.remember(agent);
      const sentCount = result.dispatches.reduce(
        (count, dispatch) => count + dispatch.threadIds.length,
        0,
      );
      if (result.failure === null) {
        feedback.sent({agent, dispatches: result.dispatches});
      } else {
        feedback.sent({
          agent,
          dispatches: result.dispatches,
          incompleteCount: resolved.threadIds.length - sentCount,
        });
      }
      await onRefresh();
      return;
    }
    throw result.failure ?? new Error("Sending failed.");
  };

  const dispatchTo = async (
    agent: AgentPresence,
    resolved: DispatchBundle,
    dispatchNote: string | null,
    keys: readonly string[],
  ): Promise<string | null> => {
    // Presence may have gone stale while a menu or the note was open.
    // Recheck the exact registration, never a peer with the same name.
    const listed = await api.agentPresence();
    const latest = listed.find((item) => item.id === agent.id);
    if (!latest?.connected || latest.workingDirectory !== agent.workingDirectory ||
        latest.displayName !== agent.displayName) {
      setAgentId(null);
      setDialogAgents(listed);
      await onRefresh();
      return `${agent.displayName} is no longer available. Choose a connected agent.`;
    }
    const result = await createDispatchBatches(
      projectId,
      agent.id,
      dispatchNote,
      dispatchBatches(resolved.threadIds),
      keys,
    );
    await reportAttempt(agent, resolved, result);
    return null;
  };

  const quickSend = async (agent: AgentPresence): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setQuickPending(true);
    try {
      const resolved = await resolveBundle();
      if (resolved.threadIds.length === 0) {
        feedback.sendFailed("Nothing open to send.");
        return;
      }
      const issue = await dispatchTo(
        agent,
        resolved,
        null,
        dispatchBatches(resolved.threadIds).map(() => crypto.randomUUID()),
      );
      if (issue !== null) feedback.sendFailed(issue);
    } catch (caught) {
      feedback.sendFailed(caught instanceof Error ? errorMessage(caught) : "Sending failed.");
    } finally {
      setBusy(false);
      setQuickPending(false);
    }
  };

  const prepareNote = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    attemptKeys.current = [];
    try {
      const [listedAgents, resolved] = await Promise.all([
        api.agentPresence(),
        resolveBundle(),
      ]);
      setDialogAgents(listedAgents);
      setBundle(resolved);
      const preferred = listedAgents.find((agent) => agent.id === mainAgent?.id && agent.connected);
      setAgentId(preferred?.id ?? null);
      setNow(Date.now());
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "Couldn’t load agents.");
    } finally {
      setLoading(false);
    }
  };

  const changeNoteOpen = (nextOpen: boolean): void => {
    if (pending) return;
    setNoteOpen(nextOpen);
    if (nextOpen) {
      void prepareNote();
      return;
    }
    setDialogAgents([]);
    setBundle(null);
    setAgentId(null);
    setNote("");
    setError(null);
    attemptKeys.current = [];
  };

  const sendWithNote = async (): Promise<void> => {
    const chosen = dialogAgents.find((agent) =>
      agent.id === agentId && agent.connected
    ) ?? null;
    if (busy || chosen === null || bundle === null || threadIds.length === 0 || noteTooLong) return;
    const batches = dispatchBatches(threadIds);
    if (attemptKeys.current.length !== batches.length) {
      attemptKeys.current = batches.map(() => crypto.randomUUID());
    }
    setBusy(true);
    setPending(true);
    setError(null);
    try {
      const issue = await dispatchTo(
        chosen,
        bundle,
        trimmedNote === "" ? null : trimmedNote,
        attemptKeys.current,
      );
      if (issue === null) changeNoteOpen(false);
      else setError(issue);
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "Sending failed.");
    } finally {
      setBusy(false);
      setPending(false);
    }
  };

  const menuAgents = connected.filter((agent) => agent.id !== mainAgent?.id);
  const caretDisabled = noAgents || nothingToSend || busy;
  const folder = mainAgent !== null && destination.ambiguous(mainAgent)
    ? destination.directory(mainAgent) : null;

  return (
    <div className="as-send-to-agent inline-flex flex-wrap items-center gap-2">
      <span className="as-send-to-agent__buttons inline-flex">
        <Button
          aria-busy={quickPending}
          aria-label={folder === null ? undefined : `${mainLabel} · ${folder}`}
          ref={primary}
          title={mainReason ?? (folder === null ? mainLabel : `${mainLabel} · ${folder}`)}
          className="as-send-to-agent__primary"
          disabled={mainAgent === null || mainReason !== null || busy}
          onClick={() => {
            if (mainAgent !== null) void quickSend(mainAgent);
          }}
          size={buttonSize}
          type="button"
          variant={buttonVariant}
        >
          {mainAgent === null ? null : (
            <PresenceGlyph
              className="-my-1"
              kind={mainAgent.kind}
              ring={presenceRing(mainAgent)}
            />
          )}
          <span className="min-w-0 truncate">
            {quickPending ? "Sending…" : mainLabel}
          </span>
        </Button>
        <Popover onOpenChange={setMenuOpen} open={menuOpen}>
          <PopoverTrigger
            render={(
              <Button
                aria-label="Choose agent or send with a note"
                className="as-send-to-agent__menu -ml-px px-1.5"
                disabled={caretDisabled}
                size={buttonSize}
                type="button"
                variant={buttonVariant}
              />
            )}
          >
            <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={1.8} />
          </PopoverTrigger>
          <PopoverContent align="end" aria-label="Send options" className="as-agent-options gap-2 p-2">
            {menuAgents.length === 0 ? null : (
              <div className="grid gap-1">
                {menuAgents.map((agent) => (
                  <button
                    className="flex items-center gap-3 p-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
                    key={agent.id}
                    onClick={() => {
                      setMenuOpen(false);
                      if (destination.ambiguous(agent)) {
                        destination.choose(agent);
                        window.requestAnimationFrame(() => primary.current?.focus());
                      } else {
                        void quickSend(agent);
                      }
                    }}
                    type="button"
                  >
                    <PresenceGlyph kind={agent.kind} ring={presenceRing(agent)} />
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm"><bdi>{agent.displayName}</bdi></strong>
                      <span className="block text-xs text-muted-foreground" dir="auto">
                        {destination.directory(agent)}
                      </span>
                    </span>
                    <span className="as-agent-options__verb">
                      {destination.ambiguous(agent) ? "Choose" : "Send"}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <button
              className="border-t p-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
              onClick={() => {
                setMenuOpen(false);
                changeNoteOpen(true);
              }}
              type="button"
            >
              Send with a note…
            </button>
          </PopoverContent>
        </Popover>
      </span>
      {folder === null || reasonDisplay === "hidden" ? null : (
        <span className="as-agent-folder" dir="auto">{folder}</span>
      )}
      {mainAgent?.capabilities?.evidence === "mailbox" && !nothingToSend && reasonDisplay !== "hidden" ? (
        <span className="as-agent-hint">Waits for the agent’s next check-in.</span>
      ) : null}
      {mainReason === null || reasonDisplay === "hidden" ? null : (
        <span className="text-xs text-muted-foreground" role="status">
          {mainReason}
        </span>
      )}

      <Dialog onOpenChange={changeNoteOpen} open={noteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send with a note</DialogTitle>
            <DialogDescription>
              Sent comments leave Open. You can cancel until the agent receives them.
            </DialogDescription>
          </DialogHeader>

          {error === null ? null : (
            <p className="text-sm leading-6 text-destructive" role="alert">{error}</p>
          )}

          {loading ? (
            <p className="text-sm text-muted-foreground">Reading connected agents…</p>
          ) : connectedDialogAgents.length === 0 ? (
            <p className="text-sm leading-6 text-muted-foreground">
              No agent connected — connect one to send.
            </p>
          ) : (
            <>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-xs font-semibold tracking-wide uppercase">
                  Destination
                </legend>
                {dialogAgents.map((agent) => (
                  <label className="flex items-start gap-3 border p-3" key={agent.id}>
                    <input
                      checked={agentId === agent.id}
                      className="mt-1 size-4 accent-primary"
                      disabled={!agent.connected || pending}
                      name={`${dialogId}-agent`}
                      onChange={() => {
                        setAgentId(agent.id);
                        attemptKeys.current = [];
                      }}
                      type="radio"
                      value={agent.id}
                    />
                    <PresenceGlyph
                      className="mt-0.5"
                      kind={agent.kind}
                      ring={presenceRing(agent)}
                    />
                    <span className="min-w-0">
                      <span className="block font-heading text-sm font-semibold">
                        {agent.displayName}
                      </span>
                      <span className="block font-mono text-xs break-all text-muted-foreground">
                        {destination.directory(agent)}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {agent.connected
                          ? "Connected"
                          : `Not connected, last seen ${formatRelativeTime(agent.lastSeenAt, now)}`}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>

              <div className="grid gap-2">
                <Label htmlFor={`${dialogId}-note`}>Note for the agent</Label>
                <Textarea
                  aria-describedby={noteTooLong ? `${dialogId}-note-limit` : undefined}
                  aria-invalid={noteTooLong}
                  disabled={pending}
                  id={`${dialogId}-note`}
                  onChange={(event) => {
                    setNote(event.currentTarget.value);
                    attemptKeys.current = [];
                  }}
                  placeholder="What should the agent do with these comments?"
                  value={note}
                />
                {noteTooLong ? (
                  <p className="text-xs text-destructive" id={`${dialogId}-note-limit`}>
                    {`A note holds at most ${maximumDispatchNoteCharacters} characters. Remove ${
                      trimmedNote.length - maximumDispatchNoteCharacters
                    }.`}
                  </p>
                ) : null}
              </div>
            </>
          )}

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" />}>
              Cancel
            </DialogClose>
            {connectedDialogAgents.length === 0 ? null : (
              <Button
                disabled={busy || pending || loading || agentId === null
                  || threadIds.length === 0 || noteTooLong}
                onClick={() => void sendWithNote()}
                type="button"
              >
                {pending ? "Sending…" : `Send ${annotationCount(threadIds.length)}`}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
