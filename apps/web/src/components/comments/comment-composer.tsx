import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * Bounded comment body editor.
 *
 * A retry of the same text reuses the original key. Changing the text
 * after a failure starts a new request, as required by the API.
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
  /** Only direct edits belong here. The draft store owns successful posts and discards. */
  readonly onBodyChange?: (body: string) => void;
  readonly onCancel: (() => void) | null;
  readonly onDiscardDraft?: () => void;
  readonly onSubmit: (body: string, idempotencyKey: string) => Promise<boolean>;
  readonly submitLabel: string;
}) {
  const [body, setBody] = useState(initialBody);
  const [pending, setPending] = useState(false);
  const attempt = useRef<{body: string; key: string} | null>(null);
  const trimmed = body.trim();
  const tooLong = trimmed.length > maximumCharacters;

  const submit = async () => {
    if (pending || trimmed === "" || tooLong) return;
    if (attempt.current?.body !== trimmed) {
      attempt.current = {body: trimmed, key: crypto.randomUUID()};
    }
    setPending(true);
    try {
      if (await onSubmit(trimmed, attempt.current.key)) {
        attempt.current = null;
        setBody("");
      }
    } finally {
      setPending(false);
    }
  };

  const discardDraft = () => {
    attempt.current = null;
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
