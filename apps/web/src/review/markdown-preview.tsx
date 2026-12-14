import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { api, type ArtifactVersion } from "@/api/client";
import {formatBytes} from "@/lib/presentation";
import { isOpenableUrl, type ReviewLink } from "@/review-frame/protocol";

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

/** Markdown previews are rendered only up to this many source bytes. */
const markdownPreviewByteLimit = 1_048_576;

type RenderState =
  | {readonly status: "loading"}
  | {readonly status: "ready"; readonly previewDocument: PreviewDocument}
  | {readonly status: "error"; readonly error: Error};

/**
 * A declared `text/markdown` entry: a formatted Preview, rendered in the
 * browser into the same isolated review frame as HTML, and the original
 * Source. The renderer, highlighter, and diagram code load only here.
 */
export function MarkdownPreview({
  actions,
  artifactId,
  bindings,
  entry,
  onSelectPath,
  onSourceViewChange,
  projectId,
  sourceView,
  version,
}: {
  readonly actions: PreviewActions;
  readonly artifactId: string;
  readonly bindings: ReviewFrameBindings;
  readonly entry: PreviewEntry;
  readonly onSelectPath: (path: string) => void;
  readonly onSourceViewChange: (sourceView: boolean) => void;
  readonly projectId: string;
  readonly sourceView: boolean;
  readonly version: ArtifactVersion;
}) {
  const oversized = entry.size > markdownPreviewByteLimit;
  const [source, setSource] = useState<{readonly text: string} | {readonly error: Error} | null>(null);
  const [render, setRender] = useState<RenderState>({status: "loading"});
  const [attempt, setAttempt] = useState(0);
  const [sourceVisited, setSourceVisited] = useState(sourceView);
  const sourceTextRef = useRef<string | null>(null);
  // The first paint uses the current theme; later switches restyle the
  // rendered document in place, so the theme is not a render input.
  const isLightRef = useRef(bindings.isLight);
  const manifestPathsRef = useRef(version.manifest.entries.map((candidate) => candidate.path));
  const ids = useId();
  if (sourceView && !sourceVisited) setSourceVisited(true);

  useEffect(() => {
    isLightRef.current = bindings.isLight;
  }, [bindings.isLight]);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    if (oversized) {
      setRender({
        error: new Error("Markdown preview supports files up to 1 MiB. Download this file to read it."),
        status: "error",
      });
      return () => controller.abort();
    }
    setRender({status: "loading"});
    // Start loading the renderer while the source and lease are in flight.
    const renderer = import("./markdown-renderer.ts");
    // A failed chunk load is reported through the render below, not as unhandled.
    void renderer.catch(() => undefined);
    void (async () => {
      try {
        const cached = sourceTextRef.current;
        const [text, baseHref] = await Promise.all([
          cached === null
            ? api.versionFile(projectId, artifactId, version.version.id, entry.path).then(
              (loaded) => {
                // Source stays readable even if the preview lease or renderer fails.
                sourceTextRef.current = loaded;
                if (!signal.aborted) setSource({text: loaded});
                return loaded;
              },
              (cause: unknown) => {
                if (!signal.aborted) {
                  setSource({error: cause instanceof Error ? cause : new Error("The source could not be read.")});
                }
                throw cause;
              },
            )
            : Promise.resolve(cached),
          versionLeaseBase(projectId, artifactId, version.version.id),
        ]);
        const {renderMarkdownDocument} = await renderer;
        const html = await renderMarkdownDocument(text, {
          baseHref,
          entryPath: entry.path,
          isLight: isLightRef.current,
          manifestPaths: manifestPathsRef.current,
          signal,
        });
        if (signal.aborted) return;
        setRender({
          previewDocument: {baseHref: null, entryPath: entry.path, html},
          status: "ready",
        });
      } catch (cause) {
        if (signal.aborted) return;
        setRender({
          error: cause instanceof Error ? cause : new Error("Markdown rendering failed."),
          status: "error",
        });
      }
    })();
    return () => controller.abort();
  }, [artifactId, attempt, entry.path, oversized, projectId, version.version.id]);

  const openLink = useCallback((link: ReviewLink): void => {
    if (link.kind === "path") {
      if (manifestPathsRef.current.includes(link.path)) onSelectPath(link.path);
      return;
    }
    if (isOpenableUrl(link.href)) window.open(link.href, "_blank", "noopener,noreferrer");
  }, [onSelectPath]);

  // The review frame loads while the document renders, and is revealed once
  // initialised; the loading state sits over it until then.
  const preview = render.status === "error" ? (
    <TerminalPreviewState
      actions={actions}
      description={render.error.message}
      mediaType={entry.mediaType}
      onRetry={oversized ? undefined : () => setAttempt((value) => value + 1)}
      path={entry.path}
      size={entry.size}
      title="Preview unavailable"
    />
  ) : (
    <>
      <ReviewDocumentFrame
        bindings={bindings}
        linkRelay
        onOpenLink={openLink}
        previewDocument={render.status === "ready" ? render.previewDocument : null}
        suspended={sourceView}
        title={`${version.version.artifactId} version ${version.version.number}`}
      />
      {render.status === "loading" ? (
        <PreviewState
          description={`Rendering ${entry.path} from the selected version.`}
          title="Loading preview"
        />
      ) : null}
    </>
  );
  const sourcePanel = oversized ? (
    <PreviewState
      description="Source is shown for Markdown files up to 1 MiB. Download this file to read it."
      title="Source unavailable"
    />
  ) : source === null ? (
    <PreviewState description={`Reading ${entry.path} from the selected version.`} title="Loading source" />
  ) : "error" in source ? (
    <TerminalPreviewState
      actions={actions}
      description={source.error.message}
      mediaType={entry.mediaType}
      path={entry.path}
      size={entry.size}
      title="Source unavailable"
    />
  ) : (
    <MarkdownSource text={source.text} />
  );

  return (
    <MarkdownViews
      ids={ids}
      meta={`${entry.path} · ${formatBytes(entry.size)}`}
      onViewChange={onSourceViewChange}
      preview={preview}
      source={sourceVisited ? sourcePanel : null}
      sourceView={sourceView}
    />
  );
}

/** Lines per independently laid-out block of the Source view. */
const sourceChunkLines = 200;

/**
 * The original text, split on line boundaries into blocks the browser lays out
 * only near the viewport. A 1 MiB file opens without a long layout pause, and
 * the concatenated text is byte-for-byte the decoded source.
 */
function MarkdownSource({text}: {readonly text: string}) {
  const [chunks] = useState(() => {
    const blocks: {readonly lines: number; readonly start: number; readonly text: string}[] = [];
    let start = 0;
    while (start < text.length) {
      let end = start;
      let lines = 0;
      while (end < text.length && lines < sourceChunkLines) {
        const newline = text.indexOf("\n", end);
        end = newline === -1 ? text.length : newline + 1;
        lines += 1;
      }
      blocks.push({lines, start, text: text.slice(start, end)});
      start = end;
    }
    return blocks;
  });
  return (
    <pre className="as-markdown-source">
      <code>
        {chunks.map((chunk) => (
          <span
            className="as-markdown-source__chunk"
            key={chunk.start}
            style={{containIntrinsicBlockSize: `auto calc(${chunk.lines} * 1lh)`}}
          >
            {chunk.text}
          </span>
        ))}
      </code>
    </pre>
  );
}

function MarkdownViews({
  ids,
  meta,
  onViewChange,
  preview,
  source,
  sourceView,
}: {
  readonly ids: string;
  readonly meta: string;
  readonly onViewChange: (sourceView: boolean) => void;
  readonly preview: ReactNode;
  readonly source: ReactNode;
  readonly sourceView: boolean;
}) {
  const sourceTabRef = useRef<HTMLButtonElement | null>(null);
  const previewTabRef = useRef<HTMLButtonElement | null>(null);
  const previewTabId = `${ids}-preview-tab`;
  const sourceTabId = `${ids}-source-tab`;
  const previewPanelId = `${ids}-preview-panel`;
  const sourcePanelId = `${ids}-source-panel`;
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const showSource = event.key === "Home" ? false : event.key === "End" ? true : !sourceView;
    onViewChange(showSource);
    (showSource ? sourceTabRef : previewTabRef).current?.focus();
  };
  return (
    <div className="as-markdown-preview" data-view={sourceView ? "source" : "preview"}>
      <div className="as-markdown-preview__toolbar">
        <div
          aria-label="Markdown views"
          className="as-tabs as-markdown-preview__tabs"
          onKeyDown={onTabKeyDown}
          role="tablist"
        >
          <button
            aria-controls={previewPanelId}
            aria-selected={!sourceView}
            className="as-tab"
            data-active={!sourceView}
            id={previewTabId}
            onClick={() => onViewChange(false)}
            ref={previewTabRef}
            role="tab"
            tabIndex={sourceView ? -1 : 0}
            type="button"
          >
            Preview
          </button>
          <button
            aria-controls={sourcePanelId}
            aria-selected={sourceView}
            className="as-tab"
            data-active={sourceView}
            id={sourceTabId}
            onClick={() => onViewChange(true)}
            ref={sourceTabRef}
            role="tab"
            tabIndex={sourceView ? 0 : -1}
            type="button"
          >
            Source
          </button>
        </div>
        <span className="as-markdown-preview__meta" title={meta}>{meta}</span>
      </div>
      <div className="as-markdown-preview__panels">
        <div
          aria-labelledby={previewTabId}
          className="as-markdown-preview__panel"
          data-active={!sourceView}
          id={previewPanelId}
          inert={sourceView}
          role="tabpanel"
        >
          {preview}
        </div>
        {source === null ? null : (
          <div
            aria-labelledby={sourceTabId}
            className="as-markdown-preview__panel as-markdown-preview__panel--source"
            data-active={sourceView}
            id={sourcePanelId}
            inert={!sourceView}
            role="tabpanel"
            tabIndex={sourceView ? 0 : -1}
          >
            {source}
          </div>
        )}
      </div>
    </div>
  );
}
