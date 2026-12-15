import {Dialog} from "@base-ui/react/dialog";
import {useEffect, useRef, useState, type ReactNode} from "react";

import type {ArtifactDetails, ArtifactVersion, Principal} from "@/api/client";
import {formatTimestamp, sourceDriftDescription, sourceFreshnessLabel} from "@/lib/presentation";
import {CopyField} from "./copy-field.tsx";
import {InspectorSection} from "./inspector-section.tsx";
import {ArtifactOwner} from "./review-owner.tsx";

export function DetailsInspector({
  canManage,
  details,
  linkedArtifacts,
  onCapture,
  onOpenLive,
  onTagsChange,
  onTombstone,
  onTransferOwner,
  version,
  viewer,
}: {
  readonly canManage: boolean;
  readonly details: ArtifactDetails;
  readonly linkedArtifacts: boolean;
  readonly onCapture: () => Promise<void>;
  readonly onOpenLive: () => Promise<void>;
  readonly onTagsChange: (tags: readonly string[]) => Promise<void>;
  readonly onTombstone: () => Promise<boolean>;
  readonly onTransferOwner: (ownerPrincipalId: string) => Promise<void>;
  readonly version: ArtifactVersion;
  readonly viewer: Principal;
}) {
  const linkedDriftDescription = details.sourceBinding === undefined
    ? null
    : sourceDriftDescription(details.sourceBinding.status, "captured");
  return (
    <div className="as-inspector-stack">
      <InspectorSection title={`Viewing v${version.version.number}`}>
        <InspectorRow label="Status" value={details.current.version.id === version.version.id
          ? "Current release" : `Past version · current is v${details.current.version.number}`} />
        <InspectorRow label="Saved" value={formatTimestamp(version.version.createdAt)} />
        <InspectorRow label="Entry file" mono value={version.manifest.entryPath} />
        <InspectorRow label="Routing" value={version.version.routingMode} />
      </InspectorSection>
      <InspectorSection title="Artifact">
        <InspectorRow label="Name" value={details.artifact.name} />
        <InspectorRow
          label="Owner"
          value={(
            <ArtifactOwner
              artifact={details.artifact}
              key={details.artifact.id}
              onTransfer={onTransferOwner}
              viewer={viewer}
            />
          )}
        />
        <InspectorRow label="Created" value={formatTimestamp(details.artifact.createdAt)} />
        <InspectorRow label="Release access" value={<AccessPill access={details.artifact.accessSetting} />} />
        <InspectorRow label="Default mode" value={details.artifact.reviewMode === "interact" ? "Interact" : "Annotate"} />
      </InspectorSection>
      <TagsInspector
        artifact={details.artifact}
        canManage={canManage}
        key={details.artifact.id}
        onChange={onTagsChange}
      />
      {details.sourceBinding === undefined ? null : (
        <InspectorSection title="Linked source">
          <InspectorRow label="state" value={sourceFreshnessLabel(details.sourceBinding.status)} />
          <InspectorRow label="path" mono value={details.sourceBinding.path} />
          {linkedDriftDescription === null ? null : (
            <p className="as-inspector-empty">{linkedDriftDescription}</p>
          )}
          <div className="as-inspector-actions">
            {canManage && details.sourceBinding.status !== "in-sync" ? (
              <button className="as-button as-button--primary" onClick={() => void onCapture()} type="button">
                Capture current file
              </button>
            ) : null}
            {linkedArtifacts && details.links.live !== undefined ? (
              <button className="as-button" onClick={() => void onOpenLive()} type="button">
                Open live file
              </button>
            ) : null}
          </div>
        </InspectorSection>
      )}
      <InspectorSection title="Identifiers">
        <div className="as-detail-ids">
          <div>
            <span>Version ID · v{version.version.number}</span>
            <CopyField label="version ID" value={version.version.id} />
          </div>
          <div>
            <span>Artifact ID</span>
            <CopyField label="artifact ID" value={details.artifact.id} />
          </div>
          <div>
            <span>Project ID</span>
            <CopyField label="project ID" value={details.artifact.projectId} />
          </div>
        </div>
      </InspectorSection>
      {canManage ? (
        <InspectorSection title="Danger zone">
          <TombstoneArtifactControl artifact={details.artifact} onConfirm={onTombstone} />
        </InspectorSection>
      ) : null}
    </div>
  );
}

function TagsInspector({
  artifact,
  canManage,
  onChange,
}: {
  readonly artifact: ArtifactDetails["artifact"];
  readonly canManage: boolean;
  readonly onChange: (tags: readonly string[]) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  const [value, setValue] = useState(artifact.tags.join(", "));

  useEffect(() => {
    if (!editing) setValue(artifact.tags.join(", "));
  }, [artifact.tags, editing]);

  const trigger = useRef<HTMLButtonElement>(null);
  const parsed = value.split(",").map((tag) => tag.trim()).filter((tag) => tag !== "");
  const unchanged = parsed.length === artifact.tags.length
    && parsed.every((tag, index) => artifact.tags[index] === tag);
  const finish = (): void => {
    setEditing(false);
    window.requestAnimationFrame(() => trigger.current?.focus({preventScroll: true}));
  };
  const cancel = (): void => {
    finish();
    setError(null);
    setValue(artifact.tags.join(", "));
  };
  const save = async (): Promise<void> => {
    if (pending || unchanged || !canManage) return;
    setPending(true);
    setError(null);
    try {
      await onChange(parsed);
      finish();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Tag update failed."));
    } finally {
      setPending(false);
    }
  };

  return (
    <InspectorSection
      action={editing || !canManage ? null : (
        <button
          className="as-inspector-section__action"
          onClick={() => setEditing(true)}
          ref={trigger}
          type="button"
        >
          Edit tags
        </button>
      )}
      count={artifact.tags.length}
      title="Tags"
    >
      {editing && canManage ? (
        <form
          className="as-tag-editor"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="as-visually-hidden" htmlFor={`review-tags-${artifact.id}`}>
            Tags
          </label>
          <input
            autoFocus
            disabled={pending}
            id={`review-tags-${artifact.id}`}
            onChange={(event) => setValue(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.stopPropagation();
              event.preventDefault();
              cancel();
            }}
            placeholder="draft, fieldwork"
            value={value}
          />
          <p>Separate tags with commas. Changes apply to the entire artifact.</p>
          {error === null ? null : (
            <p className="as-tag-editor__error" role="alert">{error.message}</p>
          )}
          <div className="as-tag-editor__actions">
            <button className="as-button as-button--primary" disabled={pending || unchanged} type="submit">
              {pending ? "Saving…" : "Save tags"}
            </button>
            <button className="as-button" disabled={pending} onClick={cancel} type="button">
              Cancel
            </button>
          </div>
        </form>
      ) : artifact.tags.length === 0 ? (
        <p className="as-inspector-empty">No tags on this artifact.</p>
      ) : artifact.tags.map((tag) => (
        <span className="as-tag" key={tag}>{tag}</span>
      ))}
    </InspectorSection>
  );
}

function TombstoneArtifactControl({
  artifact,
  onConfirm,
}: {
  readonly artifact: ArtifactDetails["artifact"];
  readonly onConfirm: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const confirm = async (): Promise<void> => {
    if (pending || value !== artifact.name) return;
    setPending(true);
    const removed = await onConfirm();
    setPending(false);
    if (removed) setOpen(false);
  };
  return (
    <Dialog.Root onOpenChange={(nextOpen) => {
      if (pending) return;
      setOpen(nextOpen);
      if (!nextOpen) setValue("");
    }} open={open}>
      <Dialog.Trigger className="as-button as-button--danger">Delete artifact</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>Delete {artifact.name}?</Dialog.Title>
          <Dialog.Description>
            This removes the artifact from normal use but retains its immutable version records. Type the artifact name to confirm.
          </Dialog.Description>
          <label>
            <span className="as-visually-hidden">Artifact name</span>
            <input autoFocus disabled={pending} onChange={(event) => setValue(event.currentTarget.value)} value={value} />
          </label>
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button" disabled={pending}>Cancel</Dialog.Close>
            <button className="as-button as-button--danger" disabled={pending || value !== artifact.name} onClick={() => void confirm()} type="button">
              {pending ? "Deleting…" : "Delete artifact"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function InspectorRow({
  label,
  mono = false,
  value,
}: {
  readonly label: string;
  readonly mono?: boolean;
  readonly value: ReactNode;
}) {
  return (
    <dl className="as-inspector-row">
      <dt>{label}</dt>
      <dd className={mono ? "as-mono" : undefined}>{value}</dd>
    </dl>
  );
}

function AccessPill({access}: {readonly access: ArtifactDetails["artifact"]["accessSetting"]}) {
  return (
    <span className="as-pill" data-access={access}>
      {access === "public_link" ? "public" : access === "restricted" ? "restricted" : "members"}
    </span>
  );
}
