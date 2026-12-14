import { useEffect, useRef, useState, type ComponentProps } from "react";

import {
  api,
  type ArtifactVersion,
} from "@/api/client";

import {
  PreviewState,
  ReviewDocumentFrame,
  TerminalPreviewState,
  versionLeaseBase,
  type PreviewActions,
  type PreviewDocument,
  type PreviewEntry,
  type ReviewFrameBindings,
} from "./review-document-frame.tsx";

import type { MarkdownPreview as MarkdownPreviewComponent } from "./markdown-preview.tsx";

/** Render one exact immutable manifest entry in the Artifact Server preview surface. */
export function ReviewPreview({
  annotateModeActive,
  annotations,
  artifactId,
  artifactName,
  isLight,
  markdownSourceView,
  onAnnotateModeChange,
  onMarkdownSourceViewChange,
  onOpenRawArtifact,
  onSelectAnnotation,
  onSelectPath,
  onSelectionChange,
  selectionRequest,
  onUnanchoredChange,
  opening,
  projectId,
  readOnly,
  selectedThreadId,
  selectedPath,
  version,
}: ReviewFrameBindings & {
  readonly artifactId: string;
  readonly artifactName: string;
  readonly markdownSourceView: boolean;
  readonly onMarkdownSourceViewChange: (sourceView: boolean) => void;
  readonly onOpenRawArtifact: () => void;
  readonly onSelectPath: (path: string) => void;
  readonly opening: boolean;
  readonly projectId: string;
  readonly selectedPath: string | null;
  readonly version: ArtifactVersion | null;
}) {
  if (version === null) {
    return (
      <PreviewState
        description="Reading the selected immutable version."
        title="Loading preview"
      />
    );
  }
  const path = selectedPath ?? version.manifest.entryPath;
  const entry = version.manifest.entries.find(
    (candidate) => candidate.path === path,
  );
  const commonActions: PreviewActions = {
    downloadUrl: entry === undefined
      ? null
      : api.versionFileUrl(projectId, artifactId, version.version.id, entry.path),
    onOpenRawArtifact,
    opening,
  };
  if (entry === undefined) {
    return (
      <TerminalPreviewState
        actions={commonActions}
        description="This path is not part of the selected immutable version."
        mediaType="unknown"
        path={path}
        size={null}
        title="File not found"
      />
    );
  }
  const mediaType = mediaTypeEssence(entry.mediaType);
  const identity = `${version.version.id}:${entry.path}`;
  const bindings: ReviewFrameBindings = {
    annotateModeActive,
    annotations,
    isLight,
    onAnnotateModeChange,
    onSelectAnnotation,
    onSelectionChange,
    selectionRequest,
    onUnanchoredChange,
    readOnly,
    selectedThreadId,
  };
  if (mediaType === "text/html") {
    return (
      <HtmlPreview
        actions={commonActions}
        artifactId={artifactId}
        bindings={bindings}
        entry={entry}
        key={identity}
        projectId={projectId}
        version={version}
      />
    );
  }
  if (mediaType === "text/markdown") {
    return (
      <LazyMarkdownPreview
        actions={commonActions}
        artifactId={artifactId}
        bindings={bindings}
        entry={entry}
        key={identity}
        onSelectPath={onSelectPath}
        onSourceViewChange={onMarkdownSourceViewChange}
        projectId={projectId}
        sourceView={markdownSourceView}
        version={version}
      />
    );
  }
  if (mediaType.startsWith("image/")) {
    return (
      <NativeMediaPreview
        actions={commonActions}
        artifactName={artifactName}
        entry={entry}
        key={identity}
        kind="image"
        onProbe={() => api.probeVersionMedia(
          projectId,
          artifactId,
          version.version.id,
          entry.path,
        )}
        source={api.versionMediaUrl(
          projectId,
          artifactId,
          version.version.id,
          entry.path,
        )}
      />
    );
  }
  if (mediaType.startsWith("video/")) {
    return (
      <NativeMediaPreview
        actions={commonActions}
        artifactName={artifactName}
        entry={entry}
        key={identity}
        kind="video"
        onProbe={() => api.probeVersionMedia(
          projectId,
          artifactId,
          version.version.id,
          entry.path,
        )}
        source={api.versionMediaUrl(
          projectId,
          artifactId,
          version.version.id,
          entry.path,
        )}
      />
    );
  }
  return (
    <TerminalPreviewState
      actions={commonActions}
      description="Artifact Server does not preview this declared media type."
      mediaType={entry.mediaType}
      path={entry.path}
      size={entry.size}
      title="Preview not supported"
    />
  );
}

function HtmlPreview({
  actions,
  artifactId,
  bindings,
  entry,
  projectId,
  version,
}: {
  readonly actions: PreviewActions;
  readonly artifactId: string;
  readonly bindings: ReviewFrameBindings;
  readonly entry: PreviewEntry;
  readonly projectId: string;
  readonly version: ArtifactVersion;
}) {
  const [previewDocument, setPreviewDocument] = useState<PreviewDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const [html, resolvedBase] = await Promise.all([
          api.versionFile(
            projectId,
            artifactId,
            version.version.id,
            entry.path,
          ),
          versionLeaseBase(projectId, artifactId, version.version.id),
        ]);
        if (current) {
          setPreviewDocument({
            baseHref: documentBaseUrl(resolvedBase, entry.path),
            entryPath: entry.path,
            html,
          });
        }
      } catch (cause) {
        if (!current) return;
        setError(
          cause instanceof Error ? cause : new Error("Artifact preview failed."),
        );
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [artifactId, entry.path, projectId, version.version.id]);

  if (loading) {
    return (
      <PreviewState
        description={`Reading ${entry.path} from the selected version.`}
        title="Loading preview"
      />
    );
  }
  if (error !== null || previewDocument === null) {
    return (
      <TerminalPreviewState
        actions={actions}
        description={error?.message ?? "Artifact preview failed."}
        mediaType={entry.mediaType}
        path={entry.path}
        size={entry.size}
        title="Preview unavailable"
      />
    );
  }
  return (
    <ReviewDocumentFrame
      bindings={bindings}
      previewDocument={previewDocument}
      title={`${version.version.artifactId} version ${version.version.number}`}
    />
  );
}

function documentBaseUrl(versionBaseUrl: string, entryPath: string): string {
  const entryUrl = new URL(
    entryPath.split("/").map(encodeURIComponent).join("/"),
    versionBaseUrl,
  );
  return new URL(".", entryUrl).toString();
}

function NativeMediaPreview({
  actions,
  artifactName,
  entry,
  kind,
  onProbe,
  source,
}: {
  readonly actions: PreviewActions;
  readonly artifactName: string;
  readonly entry: PreviewEntry;
  readonly kind: "image" | "video";
  readonly onProbe: () => Promise<void>;
  readonly source: string;
}) {
  const [status, setStatus] = useState<"error" | "loading" | "ready">("loading");
  const [retry, setRetry] = useState(0);
  const mountedRef = useRef(true);
  const probeInFlightRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const accessibleName = `${artifactName} — ${entry.path}`;

  useEffect(() => () => {
    mountedRef.current = false;
    const video = videoRef.current;
    if (video !== null) {
      video.removeAttribute("src");
      video.load();
    }
  }, []);

  const handleMediaError = (): void => {
    if (probeInFlightRef.current) return;
    probeInFlightRef.current = true;
    void (async () => {
      try {
        await onProbe();
      } catch {
        // The API boundary separately broadcasts an expired session. Every
        // other probe failure uses the same honest terminal media fallback.
      } finally {
        if (mountedRef.current) setStatus("error");
        probeInFlightRef.current = false;
      }
    })();
  };

  if (status === "error") {
    return (
      <TerminalPreviewState
        actions={actions}
        description={`This browser could not decode or deliver the declared ${entry.mediaType} file.`}
        mediaType={entry.mediaType}
        onRetry={() => {
          setRetry((current) => current + 1);
          setStatus("loading");
        }}
        path={entry.path}
        size={entry.size}
        title={`${kind === "image" ? "Image" : "Video"} preview unavailable`}
      />
    );
  }
  const mediaSource = `${source}#preview-${retry}`;
  return (
    <div className="as-media-preview" data-kind={kind} data-status={status}>
      {kind === "image" ? (
        <img
          alt={accessibleName}
          key={retry}
          onError={handleMediaError}
          onLoad={() => setStatus("ready")}
          src={mediaSource}
        />
      ) : (
        <video
          aria-label={accessibleName}
          controls
          key={retry}
          onError={handleMediaError}
          onLoadedMetadata={() => setStatus("ready")}
          playsInline
          preload="metadata"
          ref={videoRef}
          src={mediaSource}
        />
      )}
      {status === "loading" ? (
        <div className="as-media-preview__loading" role="status">
          <span aria-hidden="true" className="as-preview-state__mark" />
          <strong>Loading preview</strong>
          <small>{entry.path}</small>
        </div>
      ) : null}
    </div>
  );
}

function mediaTypeEssence(mediaType: string): string {
  return mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

type MarkdownPreviewProps = ComponentProps<typeof MarkdownPreviewComponent>;

let markdownPreviewModule: Promise<typeof MarkdownPreviewComponent> | undefined;
let loadedMarkdownPreview: typeof MarkdownPreviewComponent | null = null;

/**
 * Markdown views, their renderer, highlighter, and diagram support live in a
 * chunk loaded only when a Markdown entry is shown, so other previews never
 * pay for them. The chunk is loaded by hand rather than through Suspense,
 * whose fallback throttling would hold a ready document back for 300 ms.
 */
function LazyMarkdownPreview(props: MarkdownPreviewProps) {
  const [Preview, setPreview] = useState(() => loadedMarkdownPreview);
  const [failure, setFailure] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (Preview !== null) return undefined;
    let current = true;
    markdownPreviewModule ??= import("./markdown-preview.tsx").then((module) => {
      loadedMarkdownPreview = module.MarkdownPreview;
      return module.MarkdownPreview;
    });
    void markdownPreviewModule.then(
      (component) => {
        if (current) setPreview(() => component);
        return undefined;
      },
      (cause: unknown) => {
        markdownPreviewModule = undefined;
        if (current) setFailure(cause instanceof Error ? cause : new Error("Markdown preview could not load."));
        return undefined;
      },
    );
    return () => {
      current = false;
    };
  }, [Preview, attempt]);

  if (Preview !== null) return <Preview {...props} />;
  if (failure !== null) {
    return (
      <TerminalPreviewState
        actions={props.actions}
        description={failure.message}
        mediaType={props.entry.mediaType}
        onRetry={() => {
          setFailure(null);
          setAttempt((value) => value + 1);
        }}
        path={props.entry.path}
        size={props.entry.size}
        title="Preview unavailable"
      />
    );
  }
  return (
    <PreviewState
      description={`Reading ${props.entry.path} from the selected version.`}
      title="Loading preview"
    />
  );
}
