import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {z} from "zod";
import {SingleKeyShortcuts} from "./review-shortcuts.tsx";
import {Popover} from "@base-ui/react/popover";
import {CommentAdd01Icon, FilterIcon, Link01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";

import {
  api,
  type AgentDispatch,
  type AgentPresence,
  type CommentAnchor,
  type CommentReply,
  type CommentThread,
  type CommentThreadDetails,
  type CommentThreadQuery,
} from "@/api/client";
import {CommentComposer} from "@/components/comments/comment-composer";
import {useCommentDraft} from "@/components/comments/comment-drafts";
import {maximumCommentBodyCharacters} from "@/components/comments/comment-limits";
import {
  mergeThreads,
  threadWatermark,
  useCommentListOwnership,
  useCommentPoll,
} from "@/components/comments/comment-poll";
import {formatTimestamp} from "@/lib/presentation";
import {bundleOfThreads} from "@/components/dispatch/dispatch-bundle";
import {loadDispatchIndex} from "@/components/dispatch/dispatch-index";
import {
  dispatchIsCancelable,
  DispatchStateChip,
} from "@/components/dispatch/dispatch-state";
import {useDispatchUndo} from "@/components/dispatch/dispatch-toast";
import {PresenceAvatar} from "@/components/dispatch/presence-avatar";
import {SendToAgentControl} from "@/components/dispatch/send-to-agent-dialog";
import {
  reviewAnchorSchema,
  type ReviewAnchor,
  type ReviewAnnotation,
} from "@/review-frame/protocol";

import {SelectionComposer, type SelectionEditor} from "./review-selection.tsx";

const threadPageSize = 100;
const conversationLoadConcurrency = 6;

function agentPresenceSummary(agents: readonly AgentPresence[] | null): string {
  if (agents === null) return "Checking presence…";
  const connectedCount = agents.filter((agent) => agent.connected).length;
  const offlineCount = agents.length - connectedCount;
  if (offlineCount === 0) {
    return connectedCount === 0 ? "No agents connected" : `${connectedCount} connected`;
  }
  return `${connectedCount} connected · ${offlineCount} offline`;
}

function threadQuery(
  versionId: string,
  since: string | null,
  cursor: string | null,
  dispatched: "exclude" | "include" | "only" | null = null,
): CommentThreadQuery {
  return {
    cursor,
    dispatched,
    limit: threadPageSize,
    since,
    state: null,
    versionId,
  };
}

async function loadAllThreads(
  projectId: string,
  artifactId: string,
  versionId: string,
  since: string | null,
  dispatched: "exclude" | "include" | "only" | null = null,
  cursor: string | null = null,
  collected: readonly CommentThread[] = [],
): Promise<readonly CommentThread[]> {
  const page = await api.comments(
    projectId,
    artifactId,
    threadQuery(versionId, since, cursor, dispatched),
  );
  const next = [...collected, ...page.items];
  return page.nextCursor === null
    ? next
    : loadAllThreads(
      projectId,
      artifactId,
      versionId,
      since,
      dispatched,
      page.nextCursor,
      next,
    );
}

function toAnnotation(thread: CommentThread, activePath: string | null): ReviewAnnotation {
  const parsed = reviewAnchorSchema.safeParse(thread.anchor);
  return {
    anchor: parsed.success && thread.state === "open" && thread.path !== null && thread.path === activePath
      ? parsed.data : null,
    body: thread.body,
    state: thread.state,
    threadId: thread.id,
  };
}

async function loadConversations(
  projectId: string,
  artifactId: string,
  threads: readonly CommentThread[],
): Promise<readonly CommentThreadDetails[]> {
  const conversations = new Map<string, CommentThreadDetails>();
  const worker = async (index: number): Promise<void> => {
    const thread = threads[index];
    if (thread === undefined) return;
    const details = await api.comment(projectId, artifactId, thread.id);
    conversations.set(thread.id, details);
    await worker(index + conversationLoadConcurrency);
  };
  await Promise.all(
    Array.from(
      {length: Math.min(conversationLoadConcurrency, threads.length)},
      (_, index) => worker(index),
    ),
  );
  return threads.flatMap((thread) => {
    const details = conversations.get(thread.id);
    return details === undefined ? [] : [details];
  });
}

export interface ReviewCommentSession {
  readonly artifactId: string | null;
  readonly activePath: string | null;
  readonly openPath: (path: string) => void;
  readonly annotations: readonly ReviewAnnotation[];
  readonly changeState: (thread: CommentThread) => Promise<void>;
  readonly createReply: (
    thread: CommentThread,
    body: string,
    idempotencyKey: string,
  ) => Promise<boolean>;
  readonly deleteReply: (reply: CommentReply) => Promise<void>;
  readonly error: Error | null;
  readonly loading: boolean;
  readonly projectId: string;
  readonly reload: () => Promise<void>;
  readonly repliesByThread: ReadonlyMap<string, readonly CommentReply[]>;
  readonly selectedThreadId: string | null;
  readonly selectionRequest: number;
  readonly selectThread: (threadId: string | null) => void;
  readonly submit: (
    body: string,
    anchor: ReviewAnchor | null,
    path: string | null,
    idempotencyKey?: string,
  ) => Promise<boolean>;
  readonly threads: readonly CommentThread[];
  readonly unanchoredIds: readonly string[];
  readonly updateUnanchored: (threadIds: readonly string[]) => void;
  readonly updateReply: (reply: CommentReply, body: string) => Promise<boolean>;
}

/** Keep one Review version's saved threads and Plannotator projections in sync. */
export function useReviewComments({
  activePath,
  artifactId,
  openPath,
  onCreated,
  onVersionChanged,
  projectId,
  versionId,
}: {
  readonly artifactId: string | null;
  readonly activePath: string | null;
  readonly openPath: (path: string) => void;
  readonly onCreated: (artifactId: string) => void;
  readonly onVersionChanged: (versionId: string) => void;
  readonly projectId: string;
  readonly versionId: string | null;
}): ReviewCommentSession {
  const [threads, setThreads] = useState<readonly CommentThread[]>([]);
  const [repliesByThread, setRepliesByThread] = useState<ReadonlyMap<
    string,
    readonly CommentReply[]
  >>(new Map());
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [selectionRequest, setSelectionRequest] = useState(0);
  const [unanchoredIds, setUnanchoredIds] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const watermarkRef = useRef<string | null>(null);
  const reloadGenerationRef = useRef(0);
  // A post can finish after navigation. It still owns its original draft,
  // but must never refresh or select a thread in the new discussion.
  const visibleVersion = useRef(versionId);
  const isCurrent = useCallback(() => visibleVersion.current === versionId, [versionId]);
  const threadUpdatedAtRef = useRef<ReadonlyMap<string, string>>(new Map());
  const ownership = useCommentListOwnership();
  const active = artifactId !== null && projectId !== "" && versionId !== null;

  const reload = useCallback(async (): Promise<void> => {
    if (!isCurrent()) return;
    const generation = reloadGenerationRef.current + 1;
    reloadGenerationRef.current = generation;
    if (artifactId === null || projectId === "" || versionId === null) {
      setThreads([]);
      setRepliesByThread(new Map());
      setSelectedThreadId(null);
      setUnanchoredIds([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await ownership.own(async () => {
        const listedThreads = await loadAllThreads(
          projectId,
          artifactId,
          versionId,
          null,
        );
        const conversations = await loadConversations(
          projectId,
          artifactId,
          listedThreads,
        );
        if (reloadGenerationRef.current !== generation) return;
        setThreads(conversations.map(({thread}) => thread));
        setRepliesByThread(new Map(
          conversations.map(({replies, thread}) => [thread.id, replies]),
        ));
      });
    } catch (caught) {
      if (reloadGenerationRef.current !== generation) return;
      setError(
        caught instanceof Error ? caught : new Error("Comment loading failed."),
      );
    } finally {
      if (reloadGenerationRef.current === generation) setLoading(false);
    }
  }, [artifactId, isCurrent, ownership, projectId, versionId]);

  useEffect(() => {
    visibleVersion.current = versionId;
    setThreads([]);
    setRepliesByThread(new Map());
    setSelectedThreadId(null);
    setUnanchoredIds([]);
    void reload();
    return () => {
      visibleVersion.current = null;
      reloadGenerationRef.current += 1;
    };
  }, [reload, versionId]);

  useEffect(() => {
    watermarkRef.current = threadWatermark(threads);
    threadUpdatedAtRef.current = new Map(
      threads.map((thread) => [thread.id, thread.updatedAt]),
    );
    if (
      selectedThreadId !== null
      && !threads.some((thread) => thread.id === selectedThreadId)
    ) {
      setSelectedThreadId(null);
    }
  }, [selectedThreadId, threads]);

  const poll = useCallback(async (): Promise<void> => {
    if (artifactId === null || projectId === "" || versionId === null) return;
    const token = ownership.open();
    if (token < 0) return;
    try {
      const listedThreads = await loadAllThreads(
        projectId,
        artifactId,
        versionId,
        watermarkRef.current,
      );
      if (listedThreads.length === 0 || !ownership.settled(token)) return;
      const changedThreads = listedThreads.filter((thread) =>
        threadUpdatedAtRef.current.get(thread.id) !== thread.updatedAt
      );
      if (changedThreads.length === 0) return;
      const conversations = await loadConversations(
        projectId,
        artifactId,
        changedThreads,
      );
      if (!ownership.settled(token)) return;
      setThreads((current) => mergeThreads(
        current,
        conversations.map(({thread}) => thread),
      ));
      setRepliesByThread((current) => {
        const nextReplies = new Map(current);
        for (const conversation of conversations) {
          nextReplies.set(conversation.thread.id, conversation.replies);
        }
        return nextReplies;
      });
    } catch {
      // A failed background refresh leaves the last readable thread set intact.
    }
  }, [artifactId, ownership, projectId, versionId]);

  useCommentPoll(poll, active);

  const submit = useCallback(async (
    body: string,
    anchor: ReviewAnchor | null,
    path: string | null,
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "" || versionId === null) return false;
    setError(null);
    try {
      const storedAnchor: CommentAnchor = z.json().parse(anchor);
      const created = await ownership.own(() =>
        api.createComment(
          projectId,
          artifactId,
          versionId,
          {anchor: storedAnchor, body, path},
          idempotencyKey,
        )
      );
      if (!created.replayed) onCreated(artifactId);
      if (!isCurrent()) return true;
      if (created.thread.versionId !== versionId) {
        onVersionChanged(created.thread.versionId);
      } else {
        await reload();
        if (isCurrent()) setSelectedThreadId(created.thread.id);
      }
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Comment creation failed."));
      return false;
    }
  }, [artifactId, isCurrent, onCreated, onVersionChanged, ownership, projectId, reload, versionId]);

  const changeState = useCallback(async (thread: CommentThread): Promise<void> => {
    if (artifactId === null || projectId === "") return;
    setError(null);
    try {
      await ownership.own(() =>
        api.updateComment(projectId, artifactId, thread.id, {
          state: thread.state === "open" ? "resolved" : "open",
        })
      );
      await reload();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught : new Error("Comment state change failed."),
      );
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const createReply = useCallback(async (
    thread: CommentThread,
    body: string,
    idempotencyKey: string,
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "" || thread.state !== "open") return false;
    setError(null);
    try {
      await ownership.own(() => api.createCommentReply(
        projectId,
        artifactId,
        thread.id,
        body,
        idempotencyKey,
      ));
      await reload();
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply creation failed."));
      return false;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const updateReply = useCallback(async (
    reply: CommentReply,
    body: string,
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "") return false;
    setError(null);
    try {
      await ownership.own(() => api.updateCommentReply(
        projectId,
        artifactId,
        reply.threadId,
        reply.id,
        body,
      ));
      await reload();
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply edit failed."));
      return false;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const deleteReply = useCallback(async (reply: CommentReply): Promise<void> => {
    if (artifactId === null || projectId === "") return;
    setError(null);
    try {
      await ownership.own(() => api.deleteCommentReply(
        projectId,
        artifactId,
        reply.threadId,
        reply.id,
      ));
      await reload();
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply deletion failed."));
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  // The isolated viewer numbers by array position. Reserve a slot for every
  // thread, even when its target is on a different file or has been resolved.
  const annotations = useMemo(
    () => threads.filter((thread) => thread.versionId === versionId)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((thread) => toAnnotation(thread, activePath)),
    [activePath, threads, versionId],
  );
  useEffect(() => setUnanchoredIds([]), [activePath]);

  return {
    activePath,
    annotations,
    openPath,
    artifactId,
    changeState,
    createReply,
    deleteReply,
    error,
    loading,
    projectId,
    reload,
    repliesByThread,
    selectedThreadId,
    selectionRequest,
    selectThread: (threadId) => {
      setSelectedThreadId(threadId);
      setSelectionRequest((current) => current + 1);
    },
    submit,
    threads,
    unanchoredIds,
    updateUnanchored: setUnanchoredIds,
    updateReply,
  };
}

/** The new-thread composer, drafted per artifact and version. */
function NewThreadComposer({
  artifactId,
  principalId,
  session,
  versionId,
}: {
  readonly artifactId: string;
  readonly principalId: string;
  readonly session: ReviewCommentSession;
  readonly versionId: string;
}) {
  const shortcuts = useContext(SingleKeyShortcuts);
  const draft = useCommentDraft({
    artifactId,
    principalId,
    threadId: null,
    versionId,
  });
  const [expanded, setExpanded] = useState(draft.restored);
  const [body, setBody] = useState(draft.initialBody);
  const trigger = useRef<HTMLButtonElement>(null);
  const collapse = (): void => {
    setExpanded(false);
    window.requestAnimationFrame(() => trigger.current?.focus({preventScroll: true}));
  };
  return (
    <div data-new-thread-composer data-expanded={expanded}>
      {!expanded ? (
        <button
          aria-keyshortcuts={shortcuts ? "C" : undefined}
          className="as-comments__start"
          onClick={() => setExpanded(true)}
          ref={trigger}
          type="button"
        >
          <HugeiconsIcon aria-hidden="true" icon={CommentAdd01Icon} size={18} strokeWidth={1.6} />
          {body.trim() === "" ? "Add a comment" : "Resume draft"}
          {shortcuts ? <kbd aria-hidden="true">C</kbd> : null}
        </button>
      ) : (
        <CommentComposer
          autoFocus={!draft.restored}
          cancelLabel="Minimize"
          draftRestored={draft.restored}
          initialBody={body}
          inputId={`review-new-thread-${versionId}`}
          label="Add a comment"
          maximumCharacters={maximumCommentBodyCharacters}
          onBodyChange={(value) => {
            setBody(value);
            draft.onBodyChange(value);
          }}
          onCancel={collapse}
          onDiscardDraft={() => {
            setBody("");
            draft.onDiscard();
            collapse();
          }}
          onSubmit={async (value, key) => {
            const saved = await session.submit(value, null, null, key);
            if (saved) {
              draft.onPosted();
              collapse();
            }
            return saved;
          }}
          submitLabel="Post comment"
        />
      )}
    </div>
  );
}

/** One thread's reply composer, drafted per thread. */
function ReplyComposer({
  artifactId,
  principalId,
  session,
  thread,
}: {
  readonly artifactId: string;
  readonly principalId: string;
  readonly session: ReviewCommentSession;
  readonly thread: CommentThread;
}) {
  const draft = useCommentDraft({
    artifactId,
    principalId,
    threadId: thread.id,
    versionId: null,
  });
  const [expanded, setExpanded] = useState(draft.restored);
  const [replyBody, setReplyBody] = useState(draft.initialBody);

  if (!expanded) {
    return (
      <div className="as-comment-reply-composer" data-expanded="false">
        <button
          className="as-button as-comment-reply-trigger"
          onClick={() => setExpanded(true)}
          type="button"
        >
          {replyBody.trim() === "" ? "Reply" : "Resume reply"}
        </button>
      </div>
    );
  }

  return (
    <div className="as-comment-reply-composer" data-expanded="true">
      <CommentComposer
        autoFocus={!draft.restored}
        cancelLabel="Cancel"
        draftRestored={draft.restored}
        initialBody={replyBody}
        inputId={`review-reply-${thread.id}`}
        label="Reply"
        maximumCharacters={maximumCommentBodyCharacters}
        onBodyChange={(body) => {
          setReplyBody(body);
          draft.onBodyChange(body);
        }}
        onCancel={() => setExpanded(false)}
        onDiscardDraft={() => {
          setReplyBody("");
          draft.onDiscard();
        }}
        onSubmit={async (body, idempotencyKey) => {
          const saved = await session.createReply(thread, body, idempotencyKey);
          if (saved) {
            setReplyBody("");
            draft.onPosted();
            setExpanded(false);
          }
          return saved;
        }}
        submitLabel="Post reply"
      />
    </div>
  );
}

type CommentView = "all" | "open" | "resolved" | "sent";

export interface ReviewCommentsInspectorHandle {
  readonly reload: () => Promise<void>;
  readonly compose: () => void;
}

/** Review-native thread list kept beside, never over, the artifact. */
export const ReviewCommentsInspector = forwardRef<ReviewCommentsInspectorHandle, {
  readonly canDeleteAny: boolean;
  readonly editor: SelectionEditor;
  readonly canComment: boolean;
  readonly principalId: string;
  readonly session: ReviewCommentSession;
  readonly versionId: string | null;
}>(function ReviewCommentsInspector({
  canDeleteAny,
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
  const [view, setView] = useState<CommentView>("open");
  const [sentThreads, setSentThreads] = useState<readonly CommentThread[]>([]);
  const [sentReplies, setSentReplies] = useState<ReadonlyMap<
    string,
    readonly CommentReply[]
  >>(new Map());
  const [dispatchByThread, setDispatchByThread] = useState<ReadonlyMap<
    string,
    AgentDispatch
  >>(new Map());
  const [sentLoading, setSentLoading] = useState(false);
  const [sentError, setSentError] = useState<Error | null>(null);
  const sentRequest = useRef(0);
  const selectedCard = useRef<HTMLElement>(null);
  const commentsRoot = useRef<HTMLDivElement>(null);

  const loadAgents = useCallback(async (): Promise<void> => {
    try {
      setAgents(await api.agentPresence());
      setAgentError(null);
    } catch (caught) {
      setAgentError(caught instanceof Error ? caught : new Error("Agent presence failed."));
    }
  }, []);

  const loadSent = useCallback(async (): Promise<void> => {
    const request = ++sentRequest.current;
    if (session.artifactId === null || session.projectId === "" || versionId === null) {
      setSentThreads([]);
      setSentReplies(new Map());
      setDispatchByThread(new Map());
      return;
    }
    setSentLoading(true);
    setSentError(null);
    try {
      const listed = await loadAllThreads(
        session.projectId,
        session.artifactId,
        versionId,
        null,
        "only",
      );
      const [conversations, index] = await Promise.all([
        loadConversations(session.projectId, session.artifactId, listed),
        loadDispatchIndex(session.projectId, listed.map((thread) => thread.id)),
      ]);
      if (sentRequest.current !== request) return;
      setSentThreads(conversations.map(({thread}) => thread));
      setSentReplies(new Map(
        conversations.map(({replies, thread}) => [thread.id, replies]),
      ));
      setDispatchByThread(index);
    } catch (caught) {
      if (sentRequest.current !== request) return;
      setSentError(caught instanceof Error ? caught : new Error("Sent comments failed."));
    } finally {
      if (sentRequest.current === request) setSentLoading(false);
    }
  }, [session.artifactId, session.projectId, versionId]);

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
  const dispatchUndo = useDispatchUndo(session.projectId, reloadDispatchSurface);

  useEffect(() => {
    setSentThreads([]);
    setSentReplies(new Map());
    setDispatchByThread(new Map());
    void Promise.all([loadAgents(), loadSent()]);
  }, [loadAgents, loadSent]);
  useCommentPoll(loadAgents, session.projectId !== "");
  useCommentPoll(
    loadSent,
    view === "sent" && session.artifactId !== null && versionId !== null,
  );

  const openThreads = session.threads.filter((thread) => thread.state === "open");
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
  const now = Date.now();
  const hasDestination = agents?.some((agent) => agent.connected) === true;

  useEffect(() => {
    if (session.selectedThreadId === null) return undefined;
    setView((previous) => previous === "all" ? previous : "open");
    const frame = window.requestAnimationFrame(() => {
      selectedCard.current?.scrollIntoView({block: "nearest"});
    });
    return () => window.cancelAnimationFrame(frame);
  }, [session.selectedThreadId, session.selectionRequest]);

  const cancelDispatch = async (dispatch: AgentDispatch): Promise<void> => {
    setSentError(null);
    try {
      await api.cancelAgentDispatch(session.projectId, dispatch.id);
      await reloadDispatchSurface();
    } catch (caught) {
      setSentError(caught instanceof Error ? caught : new Error("Cancel failed."));
    }
  };

  const onSent = async (): Promise<void> => {
    await reloadDispatchSurface();
  };

  return (
    <div className="as-comments" ref={commentsRoot}>
      {dispatchUndo.element}
      <div className="as-comments__tools">
        <label className="as-comment-filter">
          <HugeiconsIcon aria-hidden="true" icon={FilterIcon} size={16} strokeWidth={1.6} />
          <select
            aria-label="Comment filter"
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "open" || value === "all" || value === "resolved" || value === "sent") {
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
          <button className="as-button as-comments__sent" onClick={() => setView("sent")} type="button">
            Sent ({sentThreads.length})
          </button>
        ) : null}
        {agents === null && agentError === null ? (
          <span className="as-comments__checking" role="status">Checking agents…</span>
        ) : null}
        {!canComment || agents === null || hasDestination ? null : (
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
                      agents={agents}
                      feedback={dispatchUndo.feedback}
                      label={`Send all open (${openThreads.length})…`}
                      onSent={onSent}
                      openCount={openThreads.length}
                      principalId={principalId}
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
              <PresenceAvatar agent={agent} key={agent.id} now={now} />
            ))}
          </div>
        </div>
      )}
      {agentError === null ? null : (
        <p className="as-comments__error" role="alert">
          {agentError.message} <button onClick={() => void loadAgents()} type="button">Retry connection</button>
        </p>
      )}
      {canComment && agents !== null && agents.length > 0 ? (
        <div className="as-comments__send-all">
          <SendToAgentControl
            agents={agents}
            buttonSize="xs"
            buttonVariant="default"
            feedback={dispatchUndo.feedback}
            label={`Send all open (${openThreads.length})…`}
            onSent={onSent}
            oneAgentLabel={(name) => `Send all open (${openThreads.length}) to ${name}`}
            openCount={openThreads.length}
            principalId={principalId}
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
      <div className="as-comments__conversation">
      {editor.notice === null ? null : <p className="as-inspector-empty" role="status">{editor.notice}</p>}
      {session.error === null ? null : (
        <p className="as-comments__error" role="alert">
          {session.error.message} <button onClick={() => void session.reload()} type="button">Reload comments</button>
        </p>
      )}
      {sentError === null ? null : (
        <p className="as-comments__error" role="alert">
          {sentError.message} <button onClick={() => void loadSent()} type="button">Reload sent</button>
        </p>
      )}
      {view === "sent" && sentThreads.length > 0 ? (
        <p className="as-comments__read-only">Sent comments stay out of Open while held for delivery.</p>
      ) : null}
      {loadingVisible && visibleThreads.length === 0 ? (
        <p className="as-inspector-empty">Loading comments…</p>
      ) : null}
      {!loadingVisible && visibleThreads.length === 0 ? (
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
          const sentDispatch = view === "sent" ? dispatchByThread.get(thread.id) : undefined;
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
                  {sentDispatch === undefined
                    ? <span className={thread.state === "open" ? "as-visually-hidden" : undefined} data-state={thread.state}>{thread.state}</span>
                    : <DispatchStateChip state={sentDispatch.state} />}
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
                          onDelete={session.deleteReply}
                          onUpdate={session.updateReply}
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
                  <ReplyComposer
                    artifactId={session.artifactId}
                    principalId={principalId}
                    session={session}
                    thread={thread}
                  />
                ) : null}
                {view === "sent" ? (
                  sentDispatch !== undefined && dispatchIsCancelable(sentDispatch.state) ? (
                    <button className="as-button" onClick={() => void cancelDispatch(sentDispatch)} type="button">
                      Cancel send
                    </button>
                  ) : null
                ) : (
                  <>
                    {canComment && hasDestination && thread.state === "open" ? (
                      <SendToAgentControl
                        agents={agents}
                        buttonSize="xs"
                        buttonVariant="outline"
                        feedback={dispatchUndo.feedback}
                        label="Send…"
                        onSent={onSent}
                        oneAgentLabel={(name) => `Send to ${name}`}
                        openCount={1}
                        principalId={principalId}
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
                      <button className="as-button" onClick={() => void session.changeState(thread)} type="button">
                        {thread.state === "open" ? "Resolve" : "Reopen"}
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
        <NewThreadComposer
          artifactId={session.artifactId}
          key={`${session.artifactId}-${versionId}`}
          principalId={principalId}
          session={session}
          versionId={versionId}
        />
      ) : null}
    </div>
  );
});

function ReviewReply({
  canDeleteAny,
  canMutate,
  onDelete,
  onUpdate,
  principalId,
  reply,
}: {
  readonly canDeleteAny: boolean;
  readonly canMutate: boolean;
  readonly onDelete: (reply: CommentReply) => Promise<void>;
  readonly onUpdate: (reply: CommentReply, body: string) => Promise<boolean>;
  readonly principalId: string;
  readonly reply: CommentReply;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const editorId = useId();
  const ownReply = reply.author.principalId === principalId;
  const remove = async (): Promise<void> => {
    setDeleting(true);
    await onDelete(reply);
    setDeleting(false);
  };
  return (
    <li>
      <header>
        <strong>{reply.author.displayName}</strong>
        <time dateTime={reply.updatedAt}>{formatTimestamp(reply.updatedAt)}</time>
      </header>
      {editing ? (
        <CommentComposer
          cancelLabel="Cancel"
          initialBody={reply.body}
          inputId={editorId}
          label="Edit reply"
          maximumCharacters={maximumCommentBodyCharacters}
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            const changed = await onUpdate(reply, body);
            if (changed) setEditing(false);
            return changed;
          }}
          submitLabel="Save reply"
        />
      ) : <p>{reply.body}</p>}
      {!canMutate || editing || (!ownReply && !canDeleteAny) ? null : (
        <div className="as-comment-reply__actions">
          {ownReply ? (
            <button className="as-button" onClick={() => setEditing(true)} type="button">
              Edit
            </button>
          ) : null}
          <button
            className="as-button"
            disabled={deleting}
            onClick={() => void remove()}
            type="button"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      )}
    </li>
  );
}
