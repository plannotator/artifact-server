import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * Bounded comment body editor.
 *
 * One mounted composer is one compose attempt: its idempotency key is minted
 * on the first submission and reused for every retry until the server accepts
 * the text, so a retried create can never duplicate a comment.
 */
export function CommentComposer({
  autoFocus = false,
  cancelLabel,
  draftRestored = false,
  initialBody,
  inputId,
  label,
  maximumCharacters,
  onBodyChange,
  onCancel,
  onDiscardDraft,
  onSubmit,
  submitLabel,
}: {
  readonly autoFocus?: boolean;
  readonly cancelLabel: string | null;
  /** True when `initialBody` came out of the draft store, not the caller. */
  readonly draftRestored?: boolean;
  readonly initialBody: string;
  readonly inputId: string;
  readonly label: string;
  readonly maximumCharacters: number;
  /** Draft wiring: hears every edit, including the clearing submit/discard. */
  readonly onBodyChange?: (body: string) => void;
  readonly onCancel: (() => void) | null;
  readonly onDiscardDraft?: () => void;
  readonly onSubmit: (body: string, idempotencyKey: string) => Promise<boolean>;
  readonly submitLabel: string;
}) {
  const [body, setBody] = useState(initialBody);
  const [pending, setPending] = useState(false);
  const attemptKey = useRef<string | null>(null);
  const trimmed = body.trim();
  const tooLong = trimmed.length > maximumCharacters;

  const submit = async () => {
    if (pending || trimmed === "" || tooLong) return;
    attemptKey.current ??= crypto.randomUUID();
    setPending(true);
    const accepted = await onSubmit(trimmed, attemptKey.current);
    setPending(false);
    if (!accepted) return;
    attemptKey.current = null;
    setBody("");
    onBodyChange?.("");
  };

  const discardDraft = () => {
    attemptKey.current = null;
    setBody("");
    onDiscardDraft?.();
  };

  return (
    <div className="as-comment-composer grid gap-2">
      <div className="as-comment-composer__header flex items-baseline justify-between gap-2">
        <Label className="as-comment-composer__label" htmlFor={inputId}>
          {label}
        </Label>
        {(draftRestored || onDiscardDraft !== undefined) && trimmed !== "" ? (
          <span className="flex items-baseline gap-2">
            <span className="text-xs text-muted-foreground" data-draft-marker>
              Draft
            </span>
            {onDiscardDraft === undefined ? null : (
              <button
                className="text-xs text-muted-foreground underline"
                disabled={pending}
                onClick={discardDraft}
                type="button"
              >
                Discard
              </button>
            )}
          </span>
        ) : null}
      </div>
      <Textarea
        aria-describedby={tooLong ? `${inputId}-limit` : undefined}
        aria-invalid={tooLong}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        autoFocus={autoFocus}
        className="as-comment-composer__input"
        disabled={pending}
        id={inputId}
        onChange={(event) => {
          setBody(event.currentTarget.value);
          onBodyChange?.(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || pending) return;
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void submit();
          }
          if (event.key === "Escape" && onCancel !== null) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        placeholder="Describe what should change and why."
        value={body}
      />
      {tooLong
        ? (
          <p className="text-xs text-destructive" id={`${inputId}-limit`} role="alert">
            {`A comment holds at most ${maximumCharacters} characters. Remove ${
              trimmed.length - maximumCharacters
            }.`}
          </p>
        )
        : null}
      <div className="as-comment-composer__actions flex flex-wrap gap-2">
        <Button
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={pending || trimmed === "" || tooLong}
          title="Post with Control or Command + Enter"
          onClick={() => void submit()}
          size="xs"
          type="button"
        >
          {pending ? "Saving…" : submitLabel}
        </Button>
        {onCancel === null || cancelLabel === null
          ? null
          : (
            <Button
              disabled={pending}
              onClick={onCancel}
              size="xs"
              type="button"
              variant="ghost"
            >
              {cancelLabel}
            </Button>
          )}
      </div>
    </div>
  );
}
