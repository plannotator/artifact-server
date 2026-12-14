import {Dialog} from "@base-ui/react/dialog";
import {Tick02Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useCallback, useEffect, useState} from "react";

import {api, type ArtifactAction, type Session, type Version} from "@/api/client";
import {actionLabel, formatTimestamp} from "@/lib/presentation";
import {InspectorSection} from "./inspector-section.tsx";
import type {ReviewCommentSession} from "./use-review-comments.ts";

export interface VersionListItem {
  readonly version: Version;
  readonly links: {readonly review: string; readonly version: string};
}

export function VersionsInspector({
  canManage,
  current,
  onMakeCurrent,
  onSelect,
  selectedVersionId,
  versions,
}: {
  readonly canManage: boolean;
  readonly current: Version;
  readonly onMakeCurrent: (
    versionId: string,
    expectedCurrentVersionId: string,
  ) => Promise<boolean>;
  readonly onSelect: (versionId: string) => void;
  readonly selectedVersionId: string | null;
  readonly versions: readonly VersionListItem[];
}) {
  return (
    <InspectorSection count={versions.length} title="Saved versions">
      <ol className="as-version-list">
        {versions.map(({version}) => (
          <li key={version.id}>
            <div className="as-version-list__row">
              <button
                aria-current={selectedVersionId === version.id ? "true" : undefined}
                className="as-version-list__select"
                data-selected={selectedVersionId === version.id}
                onClick={() => onSelect(version.id)}
                type="button"
              >
                <span>
                  <strong>Version {version.number}</strong>
                  <time dateTime={version.createdAt}>{formatTimestamp(version.createdAt)}</time>
                </span>
                <span className="as-version-list__state">
                  {selectedVersionId === version.id ? (
                    <span className="as-viewing">
                      <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} size={14} strokeWidth={2} />
                      Viewing
                    </span>
                  ) : null}
                  {version.id === current.id ? <span>current</span> : null}
                </span>
              </button>
              {!canManage || version.id === current.id ? null : (
                <MakeCurrentControl
                  current={current}
                  onConfirm={onMakeCurrent}
                  version={version}
                />
              )}
            </div>
          </li>
        ))}
      </ol>
    </InspectorSection>
  );
}

export function ActivityInspector({
  artifactId,
  projectId,
  principal,
  comments,
  versions,
}: {
  readonly artifactId: string;
  readonly projectId: string;
  readonly principal: Session["principal"];
  readonly comments: ReviewCommentSession;
  readonly versions: readonly VersionListItem[];
}) {
  const byId = new Map(versions.map(({version}) => [version.id, version.number]));
  // The activity API supplies IDs, not biographies. Only name authors this
  // reviewer already knows from the signed-in account or visible discussion.
  const names = new Map<string, string>();
  for (const thread of comments.threads) names.set(thread.author.principalId, thread.author.displayName);
  for (const replies of comments.repliesByThread.values()) {
    for (const reply of replies) names.set(reply.author.principalId, reply.author.displayName);
  }
  names.set("local-api-token", "Local API token");
  names.set(principal.id, "You");
  const [actions, setActions] = useState<readonly ArtifactAction[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(async (cursor: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.actions(projectId, artifactId, cursor);
      setActions((current) => cursor === null ? page.actions : [...current, ...page.actions]);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Activity loading failed."));
    } finally {
      setLoading(false);
    }
  }, [artifactId, projectId]);
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="as-inspector-stack">
      <InspectorSection count={actions.length} title="Artifact activity">
        {actions.length === 0 && loading ? <p className="as-inspector-empty">Loading activity…</p> : null}
        {actions.length === 0 && !loading && error === null ? <p className="as-inspector-empty">No activity recorded.</p> : null}
        <ol className="as-activity-list">
          {actions.map((action) => {
            const number = byId.get(action.versionId);
            const id = action.principalId;
            const name = names.get(id);
            const actor = id === principal.id || id === "local-api-token"
              ? name : `${name ?? "Account"} · …${id.slice(-8)}`;
            return (
              <li key={action.id}>
                <details>
                  <summary>
                    <strong>{actionLabel(action.action)}</strong>
                    <span>{number === undefined ? "Version details" : `v${number}`}</span>
                    <span className="as-activity-byline">
                      {actor}
                      <time dateTime={action.createdAt}>{formatTimestamp(action.createdAt)}</time>
                    </span>
                  </summary>
                  <dl>
                    <dt>Account ID</dt><dd>{action.principalId}</dd>
                    {action.authorizedByPrincipalId === null ? null : (
                      <>
                        <dt>Authorized by</dt>
                        <dd>{action.authorizedByPrincipalId}</dd>
                      </>
                    )}
                    <dt>Version ID</dt><dd>{action.versionId}</dd>
                    <dt>Timestamp</dt><dd>{action.createdAt}</dd>
                  </dl>
                </details>
              </li>
            );
          })}
        </ol>
        <span className="as-visually-hidden" role="status">
          {loading ? "Loading activity…" : `${actions.length} events loaded`}
        </span>
        {error === null ? null : <p className="as-inspector-error" role="alert">{error.message}</p>}
        {nextCursor === null && error === null ? null : (
          <button className="as-button" disabled={loading} onClick={() => void load(nextCursor)} type="button">
            {loading ? "Loading…" : error === null ? "Load more" : "Retry activity"}
          </button>
        )}
      </InspectorSection>
    </div>
  );
}

function MakeCurrentControl({
  current,
  onConfirm,
  version,
}: {
  readonly current: Version;
  readonly onConfirm: (
    versionId: string,
    expectedCurrentVersionId: string,
  ) => Promise<boolean>;
  readonly version: Version;
}) {
  const [from, setFrom] = useState<Version | null>(null);
  const [pending, setPending] = useState(false);
  const confirm = async (): Promise<void> => {
    if (pending || from === null) return;
    setPending(true);
    await onConfirm(version.id, from.id);
    setPending(false);
    setFrom(null);
  };
  return (
    <Dialog.Root
      onOpenChange={(next) => {
        if (!pending) setFrom(next ? current : null);
      }}
      open={from !== null}
    >
      <Dialog.Trigger className="as-version-list__make-current">
        Make current
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>Make Version {version.number} current?</Dialog.Title>
          <Dialog.Description>
            The current release will move from Version {from?.number ?? current.number} to Version {version.number}.
            If the release is public, its Latest link will show Version {version.number}.
            Exact links and discussions stay on their original versions. No saved version is changed or duplicated.
          </Dialog.Description>
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button" disabled={pending}>Cancel</Dialog.Close>
            <button
              className="as-button as-button--primary"
              disabled={pending}
              onClick={() => void confirm()}
              type="button"
            >
              {pending ? "Making current…" : "Make current"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
