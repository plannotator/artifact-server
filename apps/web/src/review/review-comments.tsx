import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {Popover} from "@base-ui/react/popover";
import {Cancel01Icon, FilterIcon, Link01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";

import {
  api,
  type AgentPresence,
  type CommentThread,
} from "@/api/client";
import {useCommentPoll} from "@/components/comments/comment-poll";
import {bundleOfThreads} from "@/components/dispatch/dispatch-bundle";
import {
  dispatchIsCancelable,
  DispatchReceipt,
} from "@/components/dispatch/dispatch-state";
import {useDispatchUndo} from "@/components/dispatch/dispatch-toast";
import {PresenceAvatar} from "@/components/dispatch/presence-avatar";
import {SendToAgentControl} from "@/components/dispatch/send-to-agent-dialog";
import {useAgentDestination} from "@/components/dispatch/use-agent-destination";
import {formatTimestamp} from "@/lib/presentation";
import {reviewAnchorSchema} from "@/review-frame/protocol";

import {ReviewReply} from "./review-reply.tsx";
import {ReviewDraftComposer} from "./review-draft-composer.tsx";
import {SelectionComposer, type SelectionEditor} from "./review-selection.tsx";
import {useCommentViewport} from "./use-comment-viewport.ts";
import type {ReviewCommentSession} from "./use-review-comments.ts";
import {useSentComments} from "./use-sent-comments.ts";

function agentPresenceSummary(agents: readonly AgentPresence[] | null): string {
  if (agents === null) return "Checking presence…";
  const connectedCount = agents.filter((agent) => agent.connected).length;
  const offlineCount = agents.length - connectedCount;
  if (offlineCount === 0) {
    return connectedCount === 0 ? "No agents connected" : `${connectedCount} connected`;
  }
  return `${connectedCount} connected · ${offlineCount} offline`;
}

type CommentView = "all" | "open" | "resolved" | "sent";

export interface ReviewCommentsInspectorHandle {
  readonly reload: () => Promise<void>;
  readonly compose: () => void;
}

/** The same discussion appears in the desktop inspector and the mobile sheet. */
export const ReviewCommentsInspector = forwardRef<ReviewCommentsInspectorHandle, {
  readonly canDeleteAny: boolean;
  readonly canDispatch: boolean;
  readonly editor: SelectionEditor;
  readonly canComment: boolean;
  readonly principalId: string;
  readonly session: ReviewCommentSession;
  readonly versionId: string | null;
}>(function ReviewCommentsInspector({
  canDeleteAny,
  canDispatch,
  canComment,
  editor,
  principalId,
  session,
  versionId,
}, ref) {
  const unanchored = new Set(session.unanchoredIds);
  const numbering = useMemo(() => new Map(
    session.annotations.map(({threadId}, index) => [threadId, index + 1]),
  ), [session.annotations]);
  const [agents, setAgents] = useState<readonly AgentPresence[] | null>(null);
  const [agentError, setAgentError] = useState<Error | null>(null);
  const destination = useAgentDestination(agents ?? [], principalId, session.projectId, agents !== null);
  const presenceRequest = useRef(0);
  const [view, setView] = useState<CommentView>("open");
  const {
    error: sentError,
    load: loadSent,
    loading: sentLoading,
    receipts,
    replies: sentReplies,
    threads: sentThreads,
  } = useSentComments(session, versionId, view === "sent");
  const selectedCard = useRef<HTMLElement>(null);
  const commentsRoot = useRef<HTMLDivElement>(null);
  useCommentViewport(commentsRoot);
  const filter = useRef<HTMLSelectElement>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [resolved, setResolved] = useState<CommentThread | null>(null);

  const loadAgents = useCallback(async (): Promise<void> => {
    const request = ++presenceRequest.current;
    try {
      const listed = await api.agentPresence();
      if (presenceRequest.current !== request) return;
      setAgents(listed);
      setAgentError(null);
    } catch (caught) {
      if (presenceRequest.current !== request) return;
      setAgentError(caught instanceof Error ? caught : new Error("Agent presence failed."));
    }
  }, []);

  const reloadDispatchSurface = useCallback(async (): Promise<void> => {
    await Promise.all([session.reload(), loadSent(), loadAgents()]);
  }, [loadAgents, loadSent, session.reload]);
  useImperativeHandle(ref, () => ({
    compose: () => {
      const root = commentsRoot.current;
      const input = root?.querySelector("div[data-new-thread-composer] textarea");
      if (input instanceof HTMLTextAreaElement) input.focus();
      else root?.querySelector<HTMLButtonElement>(".as-comments__start")?.click();
    },
    reload: reloadDispatchSurface,
  }), [reloadDispatchSurface]);
  useEffect(() => {
    void loadAgents();
    return () => { presenceRequest.current += 1; };
  }, [loadAgents]);
  useCommentPoll(loadAgents, session.projectId !== "");

  const openThreads = session.threads.filter((thread) => thread.state === "open");
  const showSent = () => {
    setView("sent");
    setResolved(null);
    filter.current?.focus();
  };
  const dispatchUndo = useDispatchUndo({
    busy: destination.busy,
    canCancel: canDispatch,
    canRetry: (ids) => {
      if (!canDispatch || session.loadError !== null || agentError !== null) return false;
      const open = new Set(openThreads.map(({id}) => id));
      return ids.every((id) => open.has(id));
    },
    onSent: () => setResolved(null),
    projectId: session.projectId,
    receipts,
    refresh: reloadDispatchSurface,
    showSent,
  });
  const returned = openThreads.filter(({id}) => {
    const state = receipts.get(id)?.state;
    return state === "canceled" || state === "failed";
  });
  const resolvedThreads = session.threads.filter((thread) => thread.state === "resolved");
  const visibleThreads = view === "sent"
    ? sentThreads
    : view === "all"
      ? [...openThreads, ...resolvedThreads]
      : view === "open"
        ? openThreads
        : resolvedThreads;
  const visibleReplies = view === "sent" ? sentReplies : session.repliesByThread;
  const loadingVisible = view === "sent" ? sentLoading : session.loading;
  const visibleError = view === "sent" ? sentError : session.loadError;
  const now = Date.now();
  const hasDestination = destination.connected.length > 0;
  const canSend = canDispatch && !dispatchUndo.pending && agentError === null && session.loadError === null;

  useEffect(() => {
    if (session.selectedThreadId === null) return undefined;
    setView((previous) => previous === "all" ? previous : "open");
    const frame = window.requestAnimationFrame(() => {
      selectedCard.current?.scrollIntoView({block: "nearest"});
    });
    return () => window.cancelAnimationFrame(frame);
  }, [session.selectedThreadId, session.selectionRequest]);

  const undoAvailable = resolved !== null && canComment && view !== "sent" &&
    session.threads.some((item) => item.id === resolved.id && item.state === "resolved" &&
      item.updatedAt === resolved.updatedAt);

  const changeState = async (thread: CommentThread, undo = false): Promise<void> => {
    if (changing !== null) return;
    const origin = document.activeElement;
    const index = visibleThreads.findIndex(({id}) => id === thread.id);
    const neighbor = visibleThreads[index + 1] ?? visibleThreads[index - 1];
    setChanging(thread.id);
    const updated = await session.changeState(thread);
    setChanging(null);
    if (updated === null) return;
    setResolved(updated.state === "resolved" ? updated : null);
    if (undo) session.selectThread(updated.id);
    // Preserve focus if the user moved elsewhere while saving.
    window.requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== origin) return;
      const cards = Array.from(commentsRoot.current?.querySelectorAll("article") ?? []);
      const card = cards.find((item) => item.dataset["thread"] === updated.id)
        ?? cards.find((item) => item.dataset["thread"] === neighbor?.id);
      (card ?? filter.current)?.focus();
    });
  };

  return (
    <div className="as-comments" ref={commentsRoot}>
      {dispatchUndo.element}
      <div className="as-comments__tools">
        <label className="as-comment-filter">
          <HugeiconsIcon aria-hidden="true" icon={FilterIcon} size={16} strokeWidth={1.6} />
          <select
            aria-label="Comment filter"
            ref={filter}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "open" || value === "all" || value === "resolved" || value === "sent") {
                setResolved(null);
                setView(value);
              }
            }}
            value={view}
          >
            <option value="open">Open ({openThreads.length})</option>
            <option value="all">All unsent ({session.threads.length})</option>
            <option value="resolved">Resolved ({resolvedThreads.length})</option>
            <option value="sent">Sent ({sentThreads.length})</option>
          </select>
        </label>
        {sentThreads.length > 0 && view !== "sent" ? (
          <button className="as-button as-comments__sent" onClick={showSent} type="button">
            Sent ({sentThreads.length})
          </button>
        ) : null}
        {agents === null && agentError === null ? (
          <span className="as-comments__checking" role="status">Checking agents…</span>
        ) : null}
        {!canDispatch || agents === null || hasDestination || agentError !== null ? null : (
          <Popover.Root>
            <Popover.Trigger className="as-comments__connect">
              <HugeiconsIcon aria-hidden="true" icon={Link01Icon} size={16} strokeWidth={1.6} />
              Connect agent
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner align="end" className="as-focus-options" sideOffset={6}>
                <Popover.Popup aria-label="Connect agent" className="as-agent-setup">
                  <Popover.Title>Connect an agent</Popover.Title>
                  <p>Set up an MCP client to receive comments on this version.</p>
                  <a href="/review/settings/mcp">Open connection settings</a>
                  {agents.length === 0 ? (
                    <SendToAgentControl
                      destination={destination}
                      feedback={dispatchUndo.feedback}
                      label={`Send all open (${openThreads.length})…`}
                      onRefresh={reloadDispatchSurface}
                      openCount={openThreads.length}
                      projectId={session.projectId}
                      resolveBundle={() => Promise.resolve(bundleOfThreads(openThreads))}
                    />
                  ) : null}
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
      {agents === null || agents.length === 0 ? null : (
        <div className="as-comments__agents">
          <span>{agentPresenceSummary(agents)}</span>
          <div aria-label="Agent presence" role="group">
            {agents.map((agent) => (
              <PresenceAvatar agent={agent} directory={destination.directory(agent)} key={agent.id} now={now} />
            ))}
          </div>
        </div>
      )}
      {canDispatch && !hasDestination && destination.disconnectedName !== null ? (
        <p className="as-comments__read-only" role="status">{destination.disconnectedName} disconnected — pick another</p>
      ) : null}
      {agentError === null ? null : (
        <p className="as-comments__error" role="alert">
          {agentError.message} <button onClick={() => void loadAgents()} type="button">Retry connection</button>
        </p>
      )}
      {canSend && hasDestination && (view === "open" || view === "all") ? (
        <div className="as-comments__send-all">
          <SendToAgentControl
            destination={destination}
            buttonSize="xs"
            buttonVariant="default"
            feedback={dispatchUndo.feedback}
            label={`Send all open (${openThreads.length})…`}
            onRefresh={reloadDispatchSurface}
            oneAgentLabel={(name) => `Send all open (${openThreads.length}) to ${name}`}
            openCount={openThreads.length}
            projectId={session.projectId}
            resolveBundle={() => Promise.resolve(bundleOfThreads(openThreads))}
          />
        </div>
      ) : null}
      {canComment ? null : (
        <p className="as-comments__read-only">
          Comments are read-only for this account or archived project.
        </p>
      )}
      {undoAvailable ? (
        <div className="as-resolution">
          <span role="status">Comment resolved</span>
          <button
            className="as-button"
            disabled={changing !== null}
            onClick={() => void changeState(resolved, true)}
            type="button"
          >
            {changing === resolved.id ? "Reopening…" : "Undo"}
          </button>
          <button
            aria-label="Dismiss resolution"
            className="as-icon-button"
            onClick={() => {
              setResolved(null);
              filter.current?.focus();
            }}
            type="button"
          >
            <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={14} strokeWidth={1.8} />
          </button>
        </div>
      ) : null}
      {session.error === null ? null : (
        <p className="as-comments__error" role="alert">
          {session.error.message} <button onClick={() => void session.reload()} type="button">Refresh comments</button>
        </p>
      )}
      {visibleError === null ? null : (
        <p className="as-comments__error" role="alert">
          {visibleThreads.length === 0 ? "Couldn’t load comments." : "Showing previously loaded comments."}
          {" "}{visibleError.message}{" "}
          <button
            disabled={loadingVisible}
            onClick={() => void (view === "sent" ? loadSent() : session.reload())}
            type="button"
          >
            {loadingVisible ? "Retrying…" : view === "sent" ? "Retry sent" : "Retry comments"}
          </button>
        </p>
      )}
      <div className="as-comments__conversation">
        {editor.notice === null ? null : <p className="as-inspector-empty" role="status">{editor.notice}</p>}
        {view === "sent" && sentThreads.length > 0 ? (
          <p className="as-comments__read-only">Sent comments stay out of Open while held for delivery.</p>
        ) : null}
        {view === "sent" && returned.length > 0 ? (
          <div className="as-comments__read-only">
            {returned.length === 1 ? "1 comment returned to Open." : `${returned.length} comments returned to Open.`}
            <button
              className="as-button"
              onClick={() => {
                setView("open");
                filter.current?.focus();
              }}
              type="button"
            >
              View open
            </button>
          </div>
        ) : null}
        {visibleError === null && loadingVisible && visibleThreads.length === 0 ? (
          <p className="as-inspector-empty">Loading comments…</p>
        ) : null}
        {visibleError === null && !loadingVisible && visibleThreads.length === 0 && (view !== "sent" || returned.length === 0) ? (
          <p className="as-inspector-empty">
            {view === "all"
              ? "No comments on this version yet."
              : view === "sent"
                ? "No sent comments on this version."
                : view === "open" && resolvedThreads.length > 0
                  ? "All comments on this version are resolved."
                  : `No ${view} comments on this version.`}
          </p>
        ) : null}
        <ol className="as-comment-list">
          {visibleThreads.map((thread) => {
            const receipt = receipts.get(thread.id);
            const sentDispatch = view === "sent" ? receipt : undefined;
            const recipient = receipt && agents?.find(({id}) => id === receipt.agentId);
            const showReceipt = receipt && (view === "sent" || receipt.state === "failed" || receipt.state === "canceled");
            const replies = visibleReplies.get(thread.id) ?? [];
            const parsed = reviewAnchorSchema.safeParse(thread.anchor);
            const target = parsed.success && thread.path !== null ? parsed.data : null;
            const lost = view !== "sent" && thread.state === "open" && target !== null
              && session.activePath === thread.path && unanchored.has(thread.id);
            const number = numbering.get(thread.id);
            const updated = new Date(thread.updatedAt);
            return (
              <li key={thread.id}>
                <article
                  aria-current={session.selectedThreadId === thread.id ? "true" : undefined}
                  className="as-comment-card"
                  data-thread={thread.id}
                  tabIndex={-1}
                  data-selected={session.selectedThreadId === thread.id}
                  ref={session.selectedThreadId === thread.id ? selectedCard : null}
                >
                  <header>
                    <span aria-hidden="true" className="as-comment-initials">
                      {thread.author.displayName.trim().split(/\s+/u).slice(0, 2).map((word) => word[0]).join("").toUpperCase()}
                    </span>
                    <strong title={thread.author.displayName}>{thread.author.displayName}</strong>
                    <time dateTime={thread.updatedAt} title={formatTimestamp(thread.updatedAt)}>
                      {updated.toLocaleTimeString(undefined, {hour: "numeric", minute: "2-digit"})}
                    </time>
                    <span className={thread.state === "open" ? "as-visually-hidden" : undefined} data-state={thread.state}>{thread.state}</span>
                  </header>
                  <div className="as-comment-card__body">
                    {target === null ? null : (
                      <button
                        className="as-comment-quote"
                        disabled={view === "sent" || thread.state !== "open" || lost}
                        onClick={() => {
                          if (thread.path !== null && thread.path !== session.activePath) session.openPath(thread.path);
                          session.selectThread(thread.id);
                        }}
                        type="button"
                      >
                        {number === undefined ? null : <span className="as-comment-pin">{number}</span>}
                        <span>{target.originalText || target.htmlAnchor?.text || target.htmlAnchor?.tagName || "Page selection"}</span>
                        {target.htmlAdditionalTargets?.length
                          ? <small>+{target.htmlAdditionalTargets.length}</small> : null}
                      </button>
                    )}
                    <p>{thread.body}</p>
                    <footer>
                      <div className="as-comment-card__meta">
                        <span className="as-visually-hidden">
                          Updated <time dateTime={thread.updatedAt}>
                            {formatTimestamp(thread.updatedAt)}
                          </time>
                        </span>
                        <span className={target !== null && !lost && session.activePath === thread.path ? "as-visually-hidden" : undefined}>
                          {thread.path === null ? "Whole version" : (
                            <>Page <code>{thread.path}</code></>
                          )}
                        </span>
                      </div>
                      {lost ? (
                        <small>Location unavailable in this version. The saved selection could not be found.</small>
                      ) : null}

                    </footer>
                  </div>
                  {showReceipt ? (
                    <DispatchReceipt
                      agent={recipient}
                      directory={recipient && destination.ambiguous(recipient) ? destination.directory(recipient) : null}
                      dispatch={receipt}
                      hasReplies={replies.length > 0}
                    />
                  ) : null}
                  {replies.length === 0 ? null : (
                    <section
                      aria-label={`${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
                      className="as-comment-card__conversation"
                    >
                      <p className="as-comment-card__conversation-label">
                        {replies.length} {replies.length === 1 ? "reply" : "replies"}
                      </p>
                      <ol className="as-comment-replies">
                        {replies.map((reply) => (
                          <ReviewReply
                            canDeleteAny={canDeleteAny}
                            canMutate={canComment}
                            key={reply.id}
                            onDelete={async (item) => {
                              const removed = await session.deleteReply(item);
                              if (removed && view === "sent") await loadSent();
                              return removed;
                            }}
                            onUpdate={async (item, body) => {
                              const updatedReply = await session.updateReply(item, body);
                              if (updatedReply && view === "sent") await loadSent();
                              return updatedReply;
                            }}
                            principalId={principalId}
                            reply={reply}
                          />
                        ))}
                      </ol>
                    </section>
                  )}
                  <div className="as-comment-card__actions">
                    {view !== "sent" && canComment && thread.state === "open"
                        && session.artifactId !== null ? (
                      <ReviewDraftComposer
                        context={{artifactId: session.artifactId, principalId, threadId: thread.id, versionId: null}}
                        submit={(body, key) => session.createReply(thread, body, key)}
                      />
                    ) : null}
                    {view === "sent" ? (
                      canDispatch && sentDispatch !== undefined && dispatchIsCancelable(sentDispatch.state) ? (
                        <button
                          className="as-button"
                          disabled={dispatchUndo.pending || destination.busy}
                          onClick={() => void dispatchUndo.cancel([sentDispatch])}
                          type="button"
                        >
                          {sentDispatch.threadIds.length > 1
                            ? `Cancel send (${sentDispatch.threadIds.length} comments)`
                            : "Cancel send"}
                        </button>
                      ) : null
                    ) : (
                      <>
                        {canSend && hasDestination && thread.state === "open" ? (
                          <SendToAgentControl
                            destination={destination}
                            buttonSize="xs"
                            buttonVariant="outline"
                            feedback={dispatchUndo.feedback}
                            label="Send…"
                            onRefresh={reloadDispatchSurface}
                            oneAgentLabel={(name) => `Send to ${name}`}
                            openCount={1}
                            projectId={session.projectId}
                            reasonDisplay="hidden"
                            resolveBundle={() => Promise.resolve(bundleOfThreads([thread]))}
                          />
                        ) : null}
                        {thread.path === null || (target !== null && !lost && thread.state === "open") ? null : (
                          <button
                            className="as-button"
                            onClick={() => {
                              if (thread.path !== null) session.openPath(thread.path);
                            }}
                            type="button"
                          >
                            Open file
                          </button>
                        )}
                        {canComment ? (
                          <button
                            className="as-button"
                            disabled={changing !== null}
                            onClick={() => void changeState(thread)}
                            type="button"
                          >
                            {changing === thread.id
                              ? thread.state === "open" ? "Resolving…" : "Reopening…"
                              : thread.state === "open" ? "Resolve" : "Reopen"}
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </article>
              </li>
            );
          })}
        </ol>
      </div>
      {canComment && editor.active !== null ? (
        <SelectionComposer
          draft={editor.active}
          editor={editor}
          key={editor.active.context.threadId}
          session={session}
        />
      ) : canComment && versionId !== null && session.artifactId !== null ? (
        <ReviewDraftComposer
          context={{artifactId: session.artifactId, principalId, threadId: null, versionId}}
          key={`${session.artifactId}-${versionId}`}
          submit={(body, key) => session.submit(body, null, null, key)}
        />
      ) : null}
    </div>
  );
});
