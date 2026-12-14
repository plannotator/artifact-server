import {Cancel01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useEffect, useRef, useState} from "react";

import {api, ApiError, type AgentDispatch, type AgentPresence} from "@/api/client";
import {maximumDispatchBundleSize} from "@/components/dispatch/dispatch-limits";
import {errorMessage} from "@/lib/presentation";

import {dispatchIsCancelable} from "./dispatch-state";

/** Only confirmed batches can be undone. A retry retains the original
 * recipient, note, remaining thread IDs and idempotency keys in memory. */
interface SentDispatch {
  readonly agent: AgentPresence;
  readonly dispatches: readonly AgentDispatch[];
  readonly remaining?: {
    readonly ids: readonly string[];
    readonly retry: () => Promise<string | null>;
  };
}

export interface DispatchFeedback {
  readonly sendFailed: (message: string) => void;
  readonly sent: (sent: SentDispatch) => void;
}

type Toast =
  | {readonly kind: "notice"; readonly text: string}
  | {readonly kind: "sent"; readonly sent: SentDispatch};

function threadsWord(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

function sendMessage({agent, dispatches, remaining}: SentDispatch) {
  const total = dispatches.reduce((count, dispatch) => count + dispatch.threadIds.length, 0);
  if (remaining !== undefined) {
    const unconfirmed = Math.min(maximumDispatchBundleSize, remaining.ids.length);
    const waiting = remaining.ids.length - unconfirmed;
    const skipped = waiting > 0 ? ` ${waiting} not attempted.` : "";
    return `Sent ${threadsWord(total)} to ${agent.displayName}. ${unconfirmed} unconfirmed.${skipped}`;
  }
  if (agent.capabilities?.evidence === "mailbox") {
    return `Queued for ${agent.displayName} — it picks this up when it next checks in.`;
  }
  return `Sent ${threadsWord(total)} to ${agent.displayName}`;
}

function cancellationMessage(
  dispatches: readonly AgentDispatch[],
  results: readonly PromiseSettledResult<AgentDispatch>[],
) {
  let canceled = 0;
  let conflicts = 0;
  let unconfirmed = 0;
  for (const [index, result] of results.entries()) {
    const count = dispatches[index]?.threadIds.length ?? 0;
    if (result.status === "fulfilled") canceled += count;
    else if (result.reason instanceof ApiError && result.reason.code === "DISPATCH_STATE_CONFLICT") {
      conflicts += count;
    } else unconfirmed += count;
  }
  if (conflicts === 0 && unconfirmed === 0) return "Send canceled — the annotations are back.";
  return [
    canceled > 0 ? `Canceled for ${threadsWord(canceled)}.` : "",
    conflicts > 0 ? `Too late to undo ${threadsWord(conflicts)}. Check Sent for the latest status.` : "",
    unconfirmed > 0 ? `Couldn’t confirm cancellation for ${threadsWord(unconfirmed)}. Check Sent before retrying.` : "",
  ].filter(Boolean).join(" ");
}

/** The same server operation backs immediate Undo and later Cancel in Sent. */
export function useDispatchUndo({
  busy,
  canCancel,
  canRetry,
  onSent,
  projectId,
  receipts,
  refresh,
  showSent,
}: {
  readonly busy: boolean;
  readonly canCancel: boolean;
  readonly canRetry: (ids: readonly string[]) => boolean;
  readonly onSent: () => void;
  readonly projectId: string;
  readonly receipts: ReadonlyMap<string, AgentDispatch>;
  readonly refresh: () => Promise<void>;
  readonly showSent: () => void;
}) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [pending, setPending] = useState<"cancel" | "retry" | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const clock = useRef<{toast: Toast; remaining: number} | null>(null);
  const paused = hovered || focused || pending !== null;
  const sent = toast?.kind === "sent" ? toast.sent : null;
  const remaining = sent?.remaining;
  const cancellable = sent?.dispatches.filter((dispatch) => {
    const current = receipts.get(dispatch.threadIds[0] ?? "");
    return current?.id !== dispatch.id || dispatchIsCancelable(current.state);
  }) ?? [];
  const sending = pending !== null || busy;
  const dismiss = () => {
    setToast(null);
    setRetryError(null);
    setFocused(false);
    setHovered(false);
  };

  useEffect(() => {
    if (toast === null || paused || remaining !== undefined) return undefined;
    if (clock.current?.toast !== toast) {
      clock.current = {toast, remaining: toast.kind === "sent" ? 8_000 : 6_000};
    }
    const countdown = clock.current;
    const start = performance.now();
    const timeout = window.setTimeout(() => setToast(null), countdown.remaining);
    return () => {
      window.clearTimeout(timeout);
      countdown.remaining = Math.max(0, countdown.remaining - (performance.now() - start));
    };
  }, [paused, remaining, toast]);

  const feedback: DispatchFeedback = {
    sendFailed: (text) => setToast({kind: "notice", text}),
    sent: (result) => {
      setRetryError(null);
      onSent();
      setToast({kind: "sent", sent: result});
    },
  };

  const cancel = async (dispatches: readonly AgentDispatch[]) => {
    if (sending || !canCancel) return;
    setPending("cancel");
    try {
      const results = await Promise.allSettled(dispatches.map((dispatch) =>
        api.cancelAgentDispatch(projectId, dispatch.id)
      ));
      setToast({kind: "notice", text: cancellationMessage(dispatches, results)});
      setFocused(false);
      await refresh();
    } finally {
      setPending(null);
    }
  };

  const retry = async () => {
    if (sending || remaining === undefined || !canRetry(remaining.ids)) return;
    setPending("retry");
    setRetryError(null);
    try {
      const issue = await remaining.retry();
      if (issue !== null) setRetryError(issue);
    } catch (caught) {
      setRetryError(caught instanceof Error ? errorMessage(caught) : "Retry failed.");
      await refresh();
    } finally {
      setFocused(false);
      setPending(null);
    }
  };

  const element = toast === null ? null : (
    <section
      aria-label="Send status"
      className="as-dispatch-feedback"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onFocus={() => setFocused(true)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && pending === null) {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <p role="status">{toast.kind === "sent" ? sendMessage(toast.sent) : toast.text}</p>
      {remaining !== undefined && retryError !== null ? <p role="alert">{retryError}</p> : null}
      {sent === null ? null : (
        <div className="as-dispatch-feedback__actions">
          {remaining !== undefined && canRetry(remaining.ids) ? (
            <button className="as-button" disabled={sending} onClick={() => void retry()} type="button">
              {pending === "retry" ? "Retrying…" : `Retry remaining (${remaining.ids.length})`}
            </button>
          ) : null}
          <button
            className="as-button"
            onClick={() => {
              if (remaining === undefined) dismiss();
              showSent();
            }}
            type="button"
          >
            View sent
          </button>
          {!canCancel || cancellable.length === 0 ? null : (
            <button
              className="as-button"
              disabled={sending}
              onClick={() => void cancel(cancellable)}
              type="button"
            >
              {pending === "cancel" ? "Canceling…" : "Undo"}
            </button>
          )}
        </div>
      )}
      <button
        aria-label="Dismiss send status"
        className="as-icon-button"
        disabled={pending !== null}
        onClick={dismiss}
        type="button"
      >
        <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={16} strokeWidth={1.8} />
      </button>
    </section>
  );
  return {cancel, dismiss, element, feedback, pending: pending !== null};
}
