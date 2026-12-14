import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Globe02Icon,
  SecurityLockIcon,
  Share01Icon,
} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {Popover} from "@base-ui/react/popover";
import {useEffect, useRef, useState} from "react";

import type {ArtifactDetails, ArtifactVersion, Principal, ReviewMode} from "@/api/client";
import {CopyField} from "./copy-field.tsx";
import {ShareAccess} from "./review-share-access.tsx";
import {AgentReview} from "./review-share-agent.tsx";

type ShareScreen = "access" | "agents" | "overview";

interface ReviewShareControlProps {
  readonly canManageAccess: boolean;
  readonly details: ArtifactDetails | null;
  readonly initialMode: ReviewMode | null;
  readonly onArtifactChanged: (artifact: ArtifactDetails["artifact"]) => void;
  readonly onRefresh: () => Promise<void>;
  readonly principal: Principal;
  readonly selectedPath: string | null;
  readonly selectedVersion: ArtifactVersion | null;
  readonly supportsMode: boolean;
  readonly triggerClassName: string;
}

/** Both headers offer the same pinned Review, latest release and raw entry URLs. */
export function ReviewShareControl({
  canManageAccess, details, initialMode, onArtifactChanged, onRefresh, principal, selectedPath,
  selectedVersion, supportsMode, triggerClassName,
}: ReviewShareControlProps) {
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<ShareScreen>("overview");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState(initialMode);
  const heading = useRef<HTMLHeadingElement>(null);
  const backTo = useRef<"agents" | "access" | null>(null);
  const manage = useRef<HTMLButtonElement>(null);
  const agents = useRef<HTMLButtonElement>(null);

  const updateOpen = (next: boolean): void => {
    if (busy && !next) return;
    if (next) {
      backTo.current = null;
      setScreen("overview");
      setNotice(null);
      setMode(supportsMode ? initialMode : null);
    }
    setOpen(next);
  };

  useEffect(() => {
    if (screen === "overview") {
      if (backTo.current === "access") manage.current?.focus();
      if (backTo.current === "agents") agents.current?.focus();
      return;
    }
    heading.current?.focus();
  }, [screen]);

  const release = details?.current;
  const path = selectedPath !== null && selectedVersion?.manifest.entries.some((entry) => entry.path === selectedPath)
    ? selectedPath
    : null;
  const reviewLink = selectedVersion === null ? "" : exactReviewLink(selectedVersion, path, mode);
  const isPublic = details?.artifact.accessSetting === "public_link";
  const restricted = details?.artifact.accessSetting === "restricted";
  const isCurrent = selectedVersion?.version.id === release?.version.id;
  const overview = screen === "overview";
  const showOverview = (): void => setScreen("overview");
  const openScreen = (next: "access" | "agents"): void => {
    setNotice(null);
    backTo.current = next;
    setScreen(next);
  };

  return (
    <Popover.Root modal open={open} onOpenChange={updateOpen}>
      <Popover.Trigger
        render={(
          <button
            aria-label="Share"
            className={triggerClassName}
            disabled={details === null || selectedVersion === null}
            type="button"
          />
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={Share01Icon} strokeWidth={1.8} />
        <span className="as-button__label">Share</span>
      </Popover.Trigger>
      {details === null || selectedVersion === null || release === undefined ? null : (
        <Popover.Portal>
          <Popover.Backdrop className="as-share-backdrop" />
          <Popover.Positioner align="end" className="as-share-positioner" sideOffset={8}>
            <Popover.Popup
              aria-label="Share artifact"
              className="as-share-popover"
              initialFocus={heading}
            >
              <header className="as-share-popover__header">
                {overview ? null : (
                  <button
                    aria-label="Back to Share"
                    className="as-icon-button"
                    disabled={busy}
                    onClick={showOverview}
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowLeft01Icon} strokeWidth={1.8} />
                  </button>
                )}
                <div>
                  <h2 ref={heading} tabIndex={-1}>
                    {overview ? details.artifact.name : screen === "access" ? "Artifact access" : "Review with an agent"}
                  </h2>
                  {overview ? null : <p>{details.artifact.name}</p>}
                </div>
                <button
                  aria-label="Close Share"
                  className="as-icon-button"
                  disabled={busy}
                  onClick={() => updateOpen(false)}
                  type="button"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={1.8} />
                </button>
              </header>

              {overview ? (
                <div className="as-share-overview">
                  <section className="as-share-review">
                    <h3>Review version {selectedVersion.version.number}</h3>
                    <p className="as-share-path">{path ?? selectedVersion.manifest.entryPath}</p>
                    <p>{restricted
                      ? "Only the owner and installation administrators can open this discussion."
                      : "Opens the discussion for people with server access."}</p>
                    {supportsMode ? (
                      <label className="as-share-mode">
                        Open in
                        <select
                          value={mode ?? ""}
                          onChange={(event) => {
                            const next = event.currentTarget.value;
                            setMode(next === "interact" || next === "annotate" ? next : null);
                          }}
                        >
                          <option value="">Default ({details.artifact.reviewMode === "interact" ? "Interact" : "Annotate"})</option>
                          <option value="interact">Interact</option>
                          <option value="annotate">Annotate</option>
                        </select>
                      </label>
                    ) : null}
                    <CopyField action="Copy Review link" label="Review link" primary value={reviewLink} />
                  </section>
                  <section className="as-share-files">
                    <header>
                      <h3>Without comments</h3>
                      {canManageAccess ? (
                        <button className="as-button" onClick={() => openScreen("access")} ref={manage} type="button">
                          Manage access
                        </button>
                      ) : null}
                    </header>
                    <p className="as-share-audience">
                      <HugeiconsIcon aria-hidden="true" icon={isPublic ? Globe02Icon : SecurityLockIcon} size={15} />
                      {isPublic
                        ? "Anyone with the link can open the current release on this server."
                        : restricted
                          ? "Restricted files. Only the owner and installation administrators have access."
                          : "Signed-in members can open these files from Review."}
                    </p>
                    {notice === null ? null : (
                      <p className="as-share-message" data-tone="notice" role="status">{notice}</p>
                    )}
                    <div>
                      <h4>Latest release</h4>
                      <p>Follows the current release, now v{release.version.number} · {release.manifest.entryPath}</p>
                      {isPublic ? null : <p>This link works only while the release is public.</p>}
                      <CopyField label="latest link" value={details.links.artifact} />
                    </div>
                    <div>
                      <h4>Raw version {selectedVersion.version.number}</h4>
                      <p>
                        {isCurrent && isPublic ? "Public while current" : restricted ? "Restricted" : "Private"} · {selectedVersion.manifest.entryPath}
                      </p>
                      {isPublic && isCurrent ? null : <p>Open raw from Review first to authorize this browser.</p>}
                      <CopyField label="raw link" value={selectedVersion.links.version} />
                    </div>
                  </section>
                  <button
                    className="as-share-agents"
                    onClick={() => openScreen("agents")}
                    ref={agents}
                    type="button"
                  >
                    Review with an agent
                    <HugeiconsIcon aria-hidden="true" icon={ArrowRight01Icon} size={17} />
                  </button>
                </div>
              ) : screen === "agents" ? (
                <AgentReview
                  details={details}
                  path={path ?? selectedVersion.manifest.entryPath}
                  reviewLink={reviewLink}
                  selectedVersion={selectedVersion}
                />
              ) : (
                <ShareAccess
                  busy={busy}
                  details={details}
                  onCancel={showOverview}
                  onRefresh={onRefresh}
                  principal={principal}
                  onSaved={(artifact, message) => {
                    onArtifactChanged(artifact);
                    setNotice(message);
                    showOverview();
                  }}
                  setBusy={setBusy}
                  viewing={selectedVersion.version.number}
                />
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

function exactReviewLink(
  selectedVersion: ArtifactVersion,
  selectedPath: string | null,
  mode: ReviewMode | null,
): string {
  const reviewUrl = new URL(selectedVersion.links.review);
  reviewUrl.searchParams.set("view", "focus");
  if (selectedPath === null) reviewUrl.searchParams.delete("path");
  else reviewUrl.searchParams.set("path", selectedPath);
  if (mode === null) reviewUrl.searchParams.delete("mode");
  else reviewUrl.searchParams.set("mode", mode);
  return reviewUrl.toString();
}
