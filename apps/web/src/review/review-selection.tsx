import {useEffect, useRef, useState} from "react";
import {Cancel01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";

import {CommentComposer} from "@/components/comments/comment-composer";
import {
  clearDraft,
  readDraft,
  useCommentDraft,
  writeDraft,
  type DraftContext,
} from "@/components/comments/comment-drafts";
import {maximumCommentBodyCharacters} from "@/components/comments/comment-limits";

import type {ReviewAnchor} from "@/review-frame/protocol";
import type {ReviewCommentSession} from "./use-review-comments.ts";
import type {PageSelection} from "./review-document-frame.tsx";

interface SelectionDraft {
  readonly context: DraftContext;
  readonly selection: PageSelection;
}

export interface SelectionEditor {
  readonly active: SelectionDraft | null;
  readonly notice: string | null;
  readonly isPending: () => boolean;
  readonly begin: (draft: SelectionDraft) => void;
  readonly finish: (draft: SelectionDraft, posted: boolean) => void;
  readonly receive: (selection: PageSelection | null) => void;
  readonly close: (draft: SelectionDraft) => void;
}

// Re-selecting a heading a few pixels away should recover the same text. Never
// store selectors, quoted document content, or paths in localStorage keys.
async function targetIdentity({anchor, draftPositions, path}: PageSelection): Promise<string> {
  // Textless shapes can have the same description and no stable anchor.
  // Distinguish those drafts without using a weak selector for saved pins.
  const targets = [
    {anchor: anchor.htmlAnchor, text: anchor.originalText},
    ...(anchor.htmlAdditionalTargets ?? []),
  ].map((target, index) => [target.anchor?.selector ?? draftPositions?.[index], target.text]);
  const bytes = new TextEncoder().encode(JSON.stringify([path, targets]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "selection-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function useSelectionEditor(
  principalId: string,
  artifactId: string | null,
  versionId: string | null,
  path: string | null,
): SelectionEditor {
  const [active, setActive] = useState<SelectionDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const generation = useRef(0);
  const current = useRef<SelectionDraft | null>(null);
  const pending = useRef<SelectionDraft | null>(null);
  useEffect(() => {
    pending.current = null;
    current.current = null;
    setActive(null);
    setNotice(null);
    return () => { generation.current += 1; };
  }, [principalId, artifactId, versionId, path]);

  const update = (next: SelectionDraft | null): void => {
    const previous = current.current;
    let message = null;
    if (previous !== null && previous.context.threadId !== next?.context.threadId) {
      const body = readDraft(previous.context);
      if (body !== "") {
        if (next !== null && next.selection.serial === previous.selection.serial && readDraft(next.context) === "") {
          // Shift-click added or removed a target in this same composition.
          writeDraft(next.context, body);
          clearDraft(previous.context);
        } else {
          message = "Draft saved. Select the same target again to resume.";
        }
      }
    }
    current.current = next;
    setActive(next);
    setNotice(message);
  };

  const receive = async (selection: PageSelection | null): Promise<void> => {
    if (pending.current !== null) return;
    const request = ++generation.current;
    if (selection === null) {
      if (current.current !== null) update(null);
      return;
    }
    if (artifactId === null || versionId === null || path !== selection.path) return;
    const threadId = await targetIdentity(selection);
    if (generation.current !== request || pending.current !== null) return;
    update({context: {artifactId, principalId, threadId, versionId}, selection});
  };

  return {
    active: active?.selection.path === path && active.context.artifactId === artifactId
      && active.context.versionId === versionId && active.context.principalId === principalId ? active : null,
    isPending: () => pending.current !== null,
    begin: (draft) => {
      if (current.current === draft) pending.current = draft;
    },
    close: (draft) => {
      if (current.current !== draft || pending.current === draft) return;
      draft.selection.edit("clear");
      update(null);
    },
    finish: (draft, posted) => {
      if (pending.current !== draft) return;
      pending.current = null;
      if (posted && current.current === draft) {
        draft.selection.edit("clear");
        update(null);
      }
    },
    notice,
    receive: (selection) => void receive(selection),
  };
}

// For elements without text the viewer sends a description in brackets.
// A literal quote with a text fingerprint must remain exactly as authored.
export function selectionExcerpt(text: string, anchor: ReviewAnchor["htmlAnchor"] | undefined, label?: string): string {
  const description = !anchor?.text && /^\[element: (.+)\]$/u.exec(text)?.[1];
  if (description) return description === "container" ? "Selected area" : description;
  return text.trim() || label || anchor?.text || anchor?.tagName || "Page selection";
}

export function SelectionComposer({
  draft,
  editor,
  session,
}: {
  readonly draft: SelectionDraft;
  readonly editor: SelectionEditor;
  readonly session: ReviewCommentSession;
}) {
  const saved = useCommentDraft(draft.context);
  const {selection} = draft;
  const {anchor, keys, path} = selection;
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const targets = [
    {anchor: anchor.htmlAnchor, label: selection.label, text: anchor.originalText},
    ...(anchor.htmlAdditionalTargets ?? []),
  ];
  const close = (): void => editor.close(draft);

  return (
    <div className="as-selection" data-new-thread-composer data-expanded="true">
      <div className="as-selection__context">
        <span title={path}>{path}</span>
        {keys.length === 0 || keys.length >= 17 ? null : (
          <button
            aria-pressed={adding}
            className="as-button"
            disabled={pending}
            onClick={() => {
              selection.edit(adding ? "stop" : "pick", keys[0]);
              setAdding(!adding);
            }}
            title="You can also Shift-click on the page"
            type="button"
          >
            {adding ? "Stop adding" : "Add target"}
          </button>
        )}
      </div>
      {adding ? <p role="status">Choose another place on the page for this comment.</p> : null}
      <ul aria-label="Selected targets">
        {targets.map((target, index) => {
          const key = keys[index];
          const excerpt = selectionExcerpt(target.text, target.anchor, target.label);
          return (
            <li key={key ?? "text"}>
              {key === undefined
                ? <span title={excerpt}>{excerpt}</span>
                : (
                  <button
                    onClick={() => selection.edit("flash", key)}
                    title={excerpt}
                    type="button"
                  >
                    {excerpt}
                  </button>
                )}
              {key === undefined || targets.length < 2 ? null : (
                <button
                  aria-label={`Remove target ${index + 1}`}
                  disabled={pending}
                  onClick={() => selection.edit("remove", key)}
                  type="button"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={15} strokeWidth={1.8} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {failed ? <p role="status">Your draft is here. Post again to retry on this selection.</p> : null}
      <CommentComposer
        autoFocus
        cancelLabel="Cancel"
        draftRestored={saved.restored}
        initialBody={saved.initialBody}
        inputId={`review-selection-${selection.serial}`}
        label="Comment on selection"
        maximumCharacters={maximumCommentBodyCharacters}
        onBodyChange={saved.onBodyChange}
        onCancel={close}
        onDiscardDraft={() => {
          saved.onDiscard();
          close();
        }}
        onSubmit={async (body, key) => {
          editor.begin(draft);
          setPending(true);
          const posted = await saved.post(() => session.submit(body, anchor, path, key));
          editor.finish(draft, posted);
          setPending(false);
          setFailed(!posted);
          return posted;
        }}
        submitLabel={failed ? "Retry post" : "Post comment"}
      />
    </div>
  );
}
