import {Dialog} from "@base-ui/react/dialog";
import {Menu} from "@base-ui/react/menu";
import {MoreHorizontalIcon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useId, useRef, useState} from "react";

import type {CommentReply} from "@/api/client";
import {CommentComposer} from "@/components/comments/comment-composer";
import {maximumCommentBodyCharacters} from "@/components/comments/comment-limits";
import {formatTimestamp} from "@/lib/presentation";

export function ReviewReply({
  canDeleteAny,
  canMutate,
  onDelete,
  onUpdate,
  principalId,
  reply,
}: {
  readonly canDeleteAny: boolean;
  readonly canMutate: boolean;
  readonly onDelete: (reply: CommentReply) => Promise<boolean>;
  readonly onUpdate: (reply: CommentReply, body: string) => Promise<boolean>;
  readonly principalId: string;
  readonly reply: CommentReply;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const editorId = useId();
  const ownReply = reply.author.principalId === principalId;
  const canEdit = canMutate && ownReply;
  const canDelete = canMutate && (ownReply || canDeleteAny);
  const author = reply.author.displayName;
  const updated = new Date(reply.updatedAt);
  const finishEdit = () => {
    setEditing(false);
    window.requestAnimationFrame(() => {
      // A save can finish while the reviewer is already typing in another reply.
      if (document.activeElement === document.body) trigger.current?.focus({preventScroll: true});
    });
  };
  const remove = async (): Promise<void> => {
    if (deleting || !canDelete) return;
    const card = trigger.current?.closest("article");
    setDeleting(true);
    setFailed(false);
    const removed = await onDelete(reply);
    setDeleting(false);
    if (!removed) {
      setFailed(true);
      return;
    }
    setConfirming(false);
    // A successful delete removes this menu and its trigger.
    window.requestAnimationFrame(() => {
      if (card?.isConnected) card.focus({preventScroll: true});
    });
  };

  return (
    <li>
      <header>
        <strong title={author}>{author}</strong>
        <time dateTime={reply.updatedAt} title={formatTimestamp(reply.updatedAt)}>
          {updated.toLocaleTimeString(undefined, {hour: "numeric", minute: "2-digit"})}
        </time>
        {canDelete && !editing ? (
          <Menu.Root>
            <Menu.Trigger aria-label={`Actions for reply by ${author}`} className="as-icon-button" ref={trigger}>
              <HugeiconsIcon aria-hidden="true" icon={MoreHorizontalIcon} size={16} strokeWidth={1.8} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner align="end" className="as-reply-actions" sideOffset={4}>
                <Menu.Popup finalFocus={confirming ? false : trigger}>
                  {canEdit ? (
                    <Menu.Item onClick={() => setEditing(true)}>Edit reply</Menu.Item>
                  ) : null}
                  <Menu.Item className="as-reply-actions__delete" onClick={() => {
                    setFailed(false);
                    setConfirming(true);
                  }}>
                    Delete reply
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        ) : null}
      </header>
      {canEdit && editing ? (
        <CommentComposer
          autoFocus
          cancelLabel="Cancel"
          initialBody={reply.body}
          inputId={editorId}
          label="Edit reply"
          maximumCharacters={maximumCommentBodyCharacters}
          onCancel={finishEdit}
          onSubmit={async (body) => {
            const changed = await onUpdate(reply, body);
            if (changed) finishEdit();
            return changed;
          }}
          submitLabel="Save reply"
        />
      ) : <p>{reply.body}</p>}
      {canDelete ? (
        <Dialog.Root open={confirming} onOpenChange={(next) => {
          if (!deleting) setConfirming(next);
        }}>
          <Dialog.Portal>
            <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
            <Dialog.Popup className="as-confirm-dialog" finalFocus={trigger}>
              <Dialog.Title>{ownReply ? "Delete your reply?" : "Delete this reply?"}</Dialog.Title>
              <Dialog.Description>
                This permanently removes the reply by <strong>{author}</strong> from the conversation.
              </Dialog.Description>
              <blockquote className="as-reply-excerpt">{reply.body}</blockquote>
              {failed ? <p role="alert">Couldn’t delete this reply. Try again.</p> : null}
              <div className="as-confirm-dialog__actions">
                <Dialog.Close className="as-button" disabled={deleting}>Cancel</Dialog.Close>
                <button
                  className="as-button as-button--danger"
                  disabled={deleting}
                  onClick={() => void remove()}
                  type="button"
                >
                  {deleting ? "Deleting…" : "Delete reply"}
                </button>
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </li>
  );
}
