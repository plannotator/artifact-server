import { useEffect, useRef, useState, type ComponentProps } from "react";

import {
  api, ApiError,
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
  onViewFiles,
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
  readonly onViewFiles: () => void;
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
    entryPath: version.manifest.entryPath,
    onOpenRawArtifact,
    onViewFiles,
    opening,
  };
  if (entry === undefined) {
    return (
      <TerminalPreviewState
        actions={commonActions}
        description={`This path isn’t in v${version.version.number}. Choose another file in this version.`}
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
  if (mediaType.startsWith("image/") || mediaType.startsWith("video/")) {
    return (
      <NativeMediaPreview
        actions={commonActions}
        artifactName={artifactName}
        entry={entry}
        key={identity}
        kind={mediaType.startsWith("image/") ? "image" : "video"}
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
      description="This type of file has no preview. Download it to open it in a suitable app."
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
  const [attempt, setAttempt] = useState(0);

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
  }, [artifactId, attempt, entry.path, projectId, version.version.id]);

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
        description={error?.message ?? "The HTML document could not be loaded."}
        onRetry={canRetryPreview(error) ? () => {
          setError(null);
          setLoading(true);
          setAttempt((value) => value + 1);
        } : undefined}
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
      onDownload={(href) => downloadLinkedFile(href, previewDocument.baseHref, version)}
      previewDocument={previewDocument}
      title={`${version.version.artifactId} version ${version.version.number}`}
    />
  );
}

/** Resolve against the original lease base, never an artifact-controlled base or API URL. */
function downloadLinkedFile(href: string, baseHref: string | null, version: ArtifactVersion): void {
  const value = href.trim();
  if (baseHref === null || !value || /^(?:[?#]|\/\/|[a-z][a-z\d+.-]*:)/iu.test(value)) return;
  if (value.includes("\\") || /%2f|%5c/iu.test(value)) return;
  let path: string;
  try {
    const base = new URL(baseHref);
    // A virtual directory keeps traversal above the version root detectable.
    const root = "/version/";
    base.pathname = root + (value.startsWith("/") ? "" : base.pathname.slice(1));
    const url = new URL(value.startsWith("/") ? `.${value}` : value, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(root)) return;
    path = decodeURIComponent(url.pathname.slice(root.length));
  } catch {
    return;
  }
  const file = version.manifest.entries.find((candidate) => candidate.path === path);
  if (!file) return;
  const {projectId, artifactId, id} = version.version;
  const anchor = document.createElement("a");
  anchor.download = "";
  anchor.href = api.versionFileUrl(projectId, artifactId, id, file.path);
  anchor.click();
}

function documentBaseUrl(versionBaseUrl: string, entryPath: string): string {
  const entryUrl = new URL(
    entryPath.split("/").map(encodeURIComponent).join("/"),
    versionBaseUrl,
  );
  return new URL(".", entryUrl).toString();
}

function canRetryPreview(error: Error | null): boolean {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429;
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
  const [actualSize, setActualSize] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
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
      } catch (caught) {
        if (mountedRef.current) {
          setFailure(caught instanceof Error ? caught : new Error("The file could not be loaded."));
        }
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
        description={failure === null
          ? `The browser couldn’t display this ${kind}. Try again or download the original file.`
          : `The server couldn’t deliver this ${kind}. ${failure.message}`}
        mediaType={entry.mediaType}
        onRetry={canRetryPreview(failure) ? () => {
          setRetry((current) => current + 1);
          setFailure(null);
          setStatus("loading");
        } : undefined}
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
        <>
          <div
            aria-label="Image preview"
            className="as-image-viewport"
            data-actual={actualSize}
            role="region"
            tabIndex={actualSize ? 0 : -1}
          >
            <img
              alt={accessibleName}
              key={retry}
              onError={handleMediaError}
              onLoad={() => setStatus("ready")}
              src={mediaSource}
            />
          </div>
          {status === "ready" ? (
            <div aria-label="Image size" className="as-image-sizing" role="group">
              <button aria-pressed={!actualSize} onClick={() => setActualSize(false)} type="button">Fit</button>
              <button aria-pressed={actualSize} onClick={() => setActualSize(true)} type="button">Actual size</button>
            </div>
          ) : null}
        </>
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
