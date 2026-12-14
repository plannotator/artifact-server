import {useCallback, useEffect, useRef, useState} from "react";

import type {AgentDispatch, CommentReply, CommentThread} from "@/api/client";
import {useCommentPoll} from "@/components/comments/comment-poll";
import {loadDispatchIndex} from "@/components/dispatch/dispatch-index";
import {dispatchIsCancelable} from "@/components/dispatch/dispatch-state";

import {loadAllThreads, loadConversations, type ReviewCommentSession} from "./use-review-comments.ts";

interface SentComments {
  readonly threads: readonly CommentThread[];
  readonly replies: ReadonlyMap<string, readonly CommentReply[]>;
  readonly receipts: ReadonlyMap<string, AgentDispatch>;
}

function emptySent(): SentComments {
  return {threads: [], replies: new Map(), receipts: new Map()};
}

/** Track a version’s held threads and remember how a send left this view.
 * Only look up sends for this version, including its just-released threads. */
export function useSentComments(
  {artifactId, projectId, reload}: ReviewCommentSession,
  versionId: string | null,
  visible: boolean,
) {
  const [sent, setSent] = useState(emptySent);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const request = useRef(0);
  const held = useRef<readonly string[]>([]);

  const load = useCallback(async (refreshOpen = false): Promise<void> => {
    if (artifactId === null || projectId === "" || versionId === null) return;
    const current = ++request.current;
    setLoading(true);
    try {
      const threads = await loadAllThreads(projectId, artifactId, versionId, null, "only");
      if (current !== request.current) return;
      const ids = threads.map((thread) => thread.id);
      const present = new Set(ids);
      const previous = new Set(held.current);
      const released = held.current.filter((id) => !present.has(id));
      const changed = released.length > 0 || ids.some((id) => !previous.has(id));
      const [conversations, receipts] = await Promise.all([
        loadConversations(projectId, artifactId, threads),
        loadDispatchIndex(projectId, [...ids, ...released]),
        refreshOpen && changed ? reload() : undefined,
      ]);
      if (current !== request.current) return;
      held.current = ids;
      setError(null);
      setSent((prior) => {
        const next = new Map(receipts);
        for (const [id, receipt] of prior.receipts) {
          if ((receipt.state === "canceled" || receipt.state === "failed") && !present.has(id) && !next.has(id)) {
            next.set(id, receipt);
          }
        }
        return {
          threads: conversations.map(({thread}) => thread),
          replies: new Map(conversations.map(({replies, thread}) => [thread.id, replies])),
          receipts: next,
        };
      });
    } catch (caught) {
      if (current === request.current) {
        setError(caught instanceof Error ? caught : new Error("Sent comments could not be refreshed."));
      }
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [artifactId, projectId, reload, versionId]);

  useEffect(() => {
    held.current = [];
    setError(null);
    setSent(emptySent());
    setLoading(false);
    void load();
    return () => { request.current += 1; };
  }, [load]);

  // A canceled or failed send can return to Open even while Sent is closed.
  const pending = sent.threads.some(({id}) => {
    const receipt = sent.receipts.get(id);
    return receipt !== undefined && dispatchIsCancelable(receipt.state);
  });
  useCommentPoll(() => load(true), !loading && (visible || pending) && artifactId !== null && versionId !== null);

  return {...sent, error, loading, load};
}
