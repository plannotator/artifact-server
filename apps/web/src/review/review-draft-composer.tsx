import {CommentAdd01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useContext, useRef, useState} from "react";

import {CommentComposer} from "@/components/comments/comment-composer";
import {useCommentDraft, type DraftContext} from "@/components/comments/comment-drafts";
import {maximumCommentBodyCharacters} from "@/components/comments/comment-limits";

import {SingleKeyShortcuts} from "./review-shortcuts.tsx";

/** Whole-version notes and replies share recovery behavior, never storage keys. */
export function ReviewDraftComposer({
  context,
  submit,
}: {
  readonly context: DraftContext;
  readonly submit: (value: string, key: string) => Promise<boolean>;
}) {
  const draft = useCommentDraft(context);
  const [body, setBody] = useState(draft.initialBody);
  const [state, setState] = useState<"closed" | "editing" | "restored">(draft.restored ? "restored" : "closed");
  const trigger = useRef<HTMLButtonElement>(null);
  const reply = context.threadId !== null;
  const shortcut = useContext(SingleKeyShortcuts) && !reply;
  const label = reply ? "Reply" : "Add a comment";
  const resume = reply ? "Resume reply" : "Resume draft";
  const collapse = () => {
    setState("closed");
    window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) trigger.current?.focus({preventScroll: true});
    });
  };

  return (
    <div
      className={reply ? "as-comment-reply-composer" : undefined}
      data-expanded={state !== "closed"}
      data-new-thread-composer={reply ? undefined : true}
    >
      {state === "closed" ? (
        <button
          aria-keyshortcuts={shortcut ? "C" : undefined}
          className={reply ? "as-button as-comment-reply-trigger" : "as-comments__start"}
          onClick={() => setState("editing")}
          ref={trigger}
          type="button"
        >
          {reply ? null : <HugeiconsIcon aria-hidden="true" icon={CommentAdd01Icon} size={18} strokeWidth={1.6} />}
          {body.trim() === "" ? label : resume}
          {shortcut ? <kbd aria-hidden="true">C</kbd> : null}
        </button>
      ) : (
        <CommentComposer
          autoFocus={state === "editing"}
          cancelLabel={reply ? "Cancel" : "Minimize"}
          draftRestored={draft.restored}
          initialBody={body}
          inputId={reply ? `review-reply-${context.threadId}` : `review-new-thread-${context.versionId}`}
          label={label}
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
            const posted = await draft.post(() => submit(value, key));
            if (posted) {
              setBody("");
              collapse();
            }
            return posted;
          }}
          submitLabel={reply ? "Post reply" : "Post comment"}
        />
      )}
    </div>
  );
}
