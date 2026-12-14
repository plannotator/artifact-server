import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowShrinkIcon,
  BookOpen01Icon,
  Cancel01Icon,
  Comment01Icon,
  Cursor01Icon,
  Download04Icon,
  Edit02Icon,
  ExternalLinkIcon,
  File01Icon,
  FilterIcon,
  FullScreenIcon,
  MoreHorizontalIcon,
  GithubIcon,
  Globe02Icon,
  Home01Icon,
  InformationCircleIcon,
  KeyboardIcon,
  LayoutLeftIcon,
  Link01Icon,
  Moon02Icon,
  PanelRightIcon,
  RefreshIcon,
  Search01Icon,
  SecurityLockIcon,
  Settings02Icon,
  Sun03Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {Dialog} from "@base-ui/react/dialog";
import {Popover} from "@base-ui/react/popover";
import {Tooltip} from "@base-ui/react/tooltip";
import {motion} from "motion/react";

import {setDraftPrincipal} from "@/components/comments/comment-drafts";
import {useCommentPoll} from "@/components/comments/comment-poll";
import {
  api,
  ApiError,
  type AccessContext,
  type ArtifactAction,
  type ArtifactDetails,
  type ArtifactPage,
  type ArtifactVersion,
  type Project,
  type ReviewMode,
  type Session,
  type Version,
} from "@/api/client";
import {
  actionLabel,
  formatBytes,
  formatTimestamp,
  sourceDriftDescription,
  sourceFreshnessLabel,
} from "@/lib/presentation";
import artifactServerAnimationUrl from "./assets/artifact-server.svg";
import {ArtifactMark} from "./artifact-mark.tsx";
import {
  useReviewComments,
  ReviewCommentsInspector,
  type ReviewCommentsInspectorHandle,
} from "./review-comments.tsx";
import {CompareVersions, useVersionComparison} from "./review-comparison.tsx";
import { ReviewPreview } from "./review-preview.tsx";
import {ReviewProjectPicker} from "./review-project-picker.tsx";
import {isSettingsPath} from "./review-routes.ts";
import {ReviewSettings} from "./review-settings.tsx";
import {ReviewPanelEdge} from "./review-panel-edge.tsx";
import {ReviewShareControl} from "./review-share.tsx";
import {AgentLogos} from "./review-share-agent.tsx";
import {useSelectionEditor} from "./review-selection.tsx";
import {useReviewResizablePanel} from "./use-review-resizable-panel.ts";
import {useWebmcp, type WebmcpBindings} from "./webmcp.tsx";

type ReviewTheme = "dawn" | "moon";
type InspectorTab = "comments" | "details" | "files" | "history";
type ArtifactListLoadResult = "failed" | "loaded" | "skipped";
type CatalogCommentFilter = "all" | "with" | "without";
type CatalogRefreshState = "complete" | "idle" | "loading";
type CatalogSort = "comments" | "newest";
const wideScreen = window.matchMedia("(min-width: 1360px)");
const phoneScreen = window.matchMedia("(max-width: 720px)");

function subscribeToWidth(update: () => void): () => void {
  wideScreen.addEventListener("change", update);
  return () => wideScreen.removeEventListener("change", update);
}

const catalogDate = new Intl.DateTimeFormat(undefined, {day: "numeric", month: "short"});
const catalogMinimumWidth = 240;
const catalogMaximumWidth = 520;
const inspectorMinimumWidth = 240;
const inspectorMaximumWidth = 480;
const catalogRefreshConfirmationMilliseconds = 1_600;
const markdownSourceAnnotationLabel = "Comments are paused while Source is shown. Switch to Preview to comment.";

function reviewShortcutBlocked(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented
    || event.isComposing
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
  ) {
    return true;
  }

  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest([
    "input",
    "textarea",
    "select",
    "[contenteditable]:not([contenteditable='false'])",
    "[role='dialog']",
    "[role='listbox']",
    "[role='menu']",
    "[role='radiogroup']",
    "[role='slider']",
    "[role='tablist']",
  ].join(", "))) {
    return true;
  }

  return document.querySelector([
    ".as-catalog-filter-popover[data-open]",
    "[data-slot='popover-content'][data-open]",
    "[role='dialog'][data-open]",
    "[role='listbox'][data-open]",
    "[role='menu'][data-open]",
  ].join(", ")) !== null;
}

interface VersionListItem {
  readonly links: {readonly review: string; readonly version: string};
  readonly version: Version;
}

interface ReviewDownload {
  readonly href: string;
  readonly title: string;
}

interface ReviewLocation {
  readonly artifactId: string | null;
  readonly mode: ReviewMode | null;
  readonly path: string | null;
  readonly projectId: string | null;
  readonly versionId: string | null;
  readonly view: "focus" | null;
}

function CatalogFilters({
  commentFilter,
  knownTags,
  onCommentFilterChange,
  onTagFiltersChange,
  tagFilters,
}: {
  readonly commentFilter: CatalogCommentFilter;
  readonly knownTags: readonly string[];
  readonly onCommentFilterChange: (filter: CatalogCommentFilter) => void;
  readonly onTagFiltersChange: (tags: readonly string[]) => void;
  readonly tagFilters: readonly string[];
}) {
  const activeFilterCount = Number(commentFilter !== "all") + tagFilters.length;
  let triggerLabel = "All artifacts";
  if (commentFilter === "all" && tagFilters.length === 1) {
    triggerLabel = tagFilters[0] ?? "1 tag";
  } else if (commentFilter === "all" && tagFilters.length > 1) {
    triggerLabel = `${tagFilters.length} tags`;
  } else if (commentFilter === "with" && tagFilters.length === 0) {
    triggerLabel = "With comments";
  } else if (commentFilter === "without" && tagFilters.length === 0) {
    triggerLabel = "No comments";
  } else if (activeFilterCount > 0) {
    triggerLabel = `${activeFilterCount} filters`;
  }
  const tags = [...new Set([...knownTags, ...tagFilters])].toSorted();
  const toggleTag = (tag: string): void => {
    onTagFiltersChange(
      tagFilters.includes(tag)
        ? tagFilters.filter((selected) => selected !== tag)
        : [...tagFilters, tag].toSorted(),
    );
  };

  return (
    <Popover.Root>
      <Popover.Trigger
        render={(
          <button
            aria-label={`Filter artifacts. ${activeFilterCount === 0 ? "No filters applied" : `${activeFilterCount} applied`}.`}
            className="as-catalog-filter-trigger"
            title={triggerLabel}
            type="button"
          />
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={FilterIcon} strokeWidth={1.8} />
        <span>Filters</span>
        {activeFilterCount === 0 ? null : (
          <span aria-hidden="true" className="as-catalog-filter-trigger__count">
            {activeFilterCount}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="start"
          className="as-catalog-filter-positioner"
          sideOffset={6}
        >
          <Popover.Popup aria-label="Filter artifacts" className="as-catalog-filter-popover">
            {activeFilterCount === 0 ? null : (
              <div className="as-catalog-filter-popover__actions">
                <button
                  className="as-catalog-filter-popover__clear"
                  onClick={() => {
                    onCommentFilterChange("all");
                    onTagFiltersChange([]);
                  }}
                  type="button"
                >
                  Clear filters
                </button>
              </div>
            )}
            <fieldset>
              <legend>Comments</legend>
              {([
                ["all", "All artifacts"],
                ["with", "With comments"],
                ["without", "No comments"],
              ] as const).map(([value, label]) => (
                <label className="as-catalog-filter-option" data-selected={commentFilter === value} key={value}>
                  <input
                    checked={commentFilter === value}
                    name="catalog-comment-filter"
                    onChange={() => onCommentFilterChange(value)}
                    type="radio"
                    value={value}
                  />
                  <span>{label}</span>
                  {commentFilter === value ? (
                    <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                  ) : null}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>Tags</legend>
              <button
                aria-pressed={tagFilters.length === 0}
                className="as-catalog-filter-option"
                data-selected={tagFilters.length === 0}
                onClick={() => onTagFiltersChange([])}
                type="button"
              >
                <span>Any tag</span>
                {tagFilters.length === 0 ? (
                  <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                ) : null}
              </button>
              {tags.length === 0 ? (
                <p className="as-catalog-filter-popover__empty">No tags in the loaded catalog.</p>
              ) : tags.map((tag) => (
                <label className="as-catalog-filter-option" data-selected={tagFilters.includes(tag)} key={tag}>
                  <input
                    checked={tagFilters.includes(tag)}
                    name="catalog-tag-filter"
                    onChange={() => toggleTag(tag)}
                    type="checkbox"
                    value={tag}
                  />
                  <span>{tag}</span>
                  {tagFilters.includes(tag) ? (
                    <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} strokeWidth={2} />
                  ) : null}
                </label>
              ))}
            </fieldset>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ReviewKeyboardShortcuts() {
  return (
    <Popover.Root>
      <Popover.Trigger
        render={(
          <button
            aria-label="Keyboard shortcuts"
            className="as-keyboard-shortcuts__trigger"
            title="Keyboard shortcuts"
            type="button"
          />
        )}
      >
        <HugeiconsIcon aria-hidden="true" icon={KeyboardIcon} strokeWidth={1.8} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="end"
          className="as-keyboard-shortcuts__positioner"
          side="top"
          sideOffset={8}
        >
          <Popover.Popup className="as-keyboard-shortcuts">
            <Popover.Title className="as-keyboard-shortcuts__title">
              Keyboard shortcuts
            </Popover.Title>
            <section aria-labelledby="review-shortcuts-navigation">
              <h3 id="review-shortcuts-navigation">Navigate</h3>
              <dl>
                <div>
                  <dt>Previous artifact</dt>
                  <dd><kbd>K</kbd><span>or</span><kbd>↑</kbd></dd>
                </div>
                <div>
                  <dt>Next artifact</dt>
                  <dd><kbd>J</kbd><span>or</span><kbd>↓</kbd></dd>
                </div>
              </dl>
            </section>
            <section aria-labelledby="review-shortcuts-layout">
              <h3 id="review-shortcuts-layout">Layout</h3>
              <dl>
                <div>
                  <dt>Artifact catalog</dt>
                  <dd><kbd>[</kbd></dd>
                </div>
                <div>
                  <dt>Inspector or comments</dt>
                  <dd><kbd>]</kbd></dd>
                </div>
                <div>
                  <dt>Add a comment</dt>
                  <dd><kbd>C</kbd></dd>
                </div>
                <div>
                  <dt>Full screen</dt>
                  <dd><kbd>F</kbd></dd>
                </div>
                <div>
                  <dt>Back or close current layer</dt>
                  <dd><kbd>Esc</kbd></dd>
                </div>
                <div>
                  <dt>Reveal hidden viewer controls</dt>
                  <dd><kbd>⌘ / Ctrl</kbd><span>+</span><kbd>\</kbd></dd>
                </div>
              </dl>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Start the artifact-first Artifact Server review application. */
export function ReviewApp() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    setDraftPrincipal(session?.principal.id ?? null);
  }, [session]);
  const accessContextRef = useRef<AccessContext | null>(null);
  const bootstrapInFlightRef = useRef(false);
  const [projects, setProjects] = useState<readonly Project[]>([]);
  const [sessionState, setSessionState] = useState<
    "loading" | "ready" | "unauthenticated"
  >("loading");
  const [error, setError] = useState<Error | null>(null);
  const [theme, setTheme] = useState<ReviewTheme>(readInitialTheme);

  const bootstrap = useCallback(async (): Promise<void> => {
    if (bootstrapInFlightRef.current) return;
    bootstrapInFlightRef.current = true;
    setSessionState("loading");
    setError(null);
    try {
      const [loadedAccessContext, initialSession] = await Promise.all([
        api.accessContext(),
        api.session().then(
          (value) => ({kind: "authenticated" as const, value}),
          (cause: unknown) => ({cause, kind: "failed" as const}),
        ),
      ]);
      accessContextRef.current = loadedAccessContext;
      let loadedSession: Session;
      if (initialSession.kind === "authenticated") {
        loadedSession = initialSession.value;
      } else if (
        loadedAccessContext.accessMode === "local_owner"
        && initialSession.cause instanceof ApiError
        && initialSession.cause.status === 401
      ) {
        await api.localOwnerSession();
        loadedSession = await api.session();
      } else {
        throw initialSession.cause;
      }
      const loadedProjects = await api.projects();
      setSession(loadedSession);
      setProjects(loadedProjects);
      setSessionState("ready");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        setSession(null);
        setSessionState("unauthenticated");
      } else {
        setError(
          caught instanceof Error
            ? caught
            : new Error("Artifact Server could not start."),
        );
        setSessionState("ready");
      }
    } finally {
      bootstrapInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    void bootstrap();
    const expire = (): void => {
      if (accessContextRef.current?.accessMode === "local_owner") {
        void bootstrap();
        return;
      }
      setSession(null);
      setSessionState("unauthenticated");
    };
    window.addEventListener("artifact-session-expired", expire);
    return () => window.removeEventListener("artifact-session-expired", expire);
  }, [bootstrap]);

  useEffect(() => {
    document.documentElement.dataset["reviewTheme"] = theme;
    document.documentElement.classList.toggle("dark", theme === "moon");
    window.localStorage.setItem("artifact-review-theme", theme);
  }, [theme]);

  const createProject = useCallback(async (name: string): Promise<Project> => {
    const created = await api.createProject(name);
    setProjects((current) => [
      ...current.filter((project) => project.id !== created.id),
      created,
    ]);
    return created;
  }, []);
  const loadProjects = useCallback(async (): Promise<readonly Project[]> => {
    const loaded = await api.projects();
    setProjects(loaded);
    return loaded;
  }, []);

  if (sessionState === "loading") {
    return <ReviewGate description="Opening the local artifact catalog." title="Loading Artifact Server" />;
  }
  if (sessionState === "unauthenticated") {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    return (
      <ReviewGate
        action={(
          <a className="as-button as-button--primary" href={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
            Sign in
          </a>
        )}
        description="This installation requires an authenticated browser session."
        title="Sign in required"
      />
    );
  }
  if (error !== null) {
    return (
      <ReviewGate
        action={<button className="as-button" onClick={() => void bootstrap()} type="button">Try again</button>}
        description={error.message}
        title="Artifact Server unavailable"
      />
    );
  }
  if (session === null) return null;

  if (isSettingsPath(window.location.pathname)) {
    return (
      <ReviewSettings
        onProjectsChanged={loadProjects}
        onThemeChange={() => setTheme((current) => current === "moon" ? "dawn" : "moon")}
        projects={projects}
        session={session}
        theme={theme}
      />
    );
  }

  return (
    <ArtifactReview
      onCreateProject={createProject}
      onThemeChange={() => setTheme((current) => current === "moon" ? "dawn" : "moon")}
      projects={projects}
      session={session}
      theme={theme}
    />
  );
}

function ArtifactReview({
  onCreateProject,
  onThemeChange,
  projects,
  session,
  theme,
}: {
  readonly onCreateProject: (name: string) => Promise<Project>;
  readonly onThemeChange: () => void;
  readonly projects: readonly Project[];
  readonly session: Session;
  readonly theme: ReviewTheme;
}) {
  const initialLocation = useMemo(readReviewLocation, []);
  const initialProjectId = initialLocation.projectId
    ?? projects.find((project) => project.archivedAt === null)?.id
    ?? projects[0]?.id
    ?? "";
  const [projectId, setProjectId] = useState(initialProjectId);
  const [items, setItems] = useState<ArtifactPage["artifacts"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    initialLocation.artifactId,
  );
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(
    initialLocation.versionId,
  );
  const [selectedPath, setSelectedPath] = useState<string | null>(
    initialLocation.path,
  );
  const [modeOverride, setModeOverride] = useState(initialLocation.mode);
  const [reviewModeRestoration, setReviewModeRestoration] = useState(0);
  const [query, setQuery] = useState("");
  const searchQuery = useDeferredValue(query.trim());
  const [catalogCommentFilter, setCatalogCommentFilter] = useState<CatalogCommentFilter>("all");
  const [catalogTagFilters, setCatalogTagFilters] = useState<readonly string[]>([]);
  const [catalogKnownTags, setCatalogKnownTags] = useState<readonly string[]>([]);
  const [catalogSort, setCatalogSort] = useState<CatalogSort>("newest");
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<Error | null>(null);
  const [catalogRefreshState, setCatalogRefreshState] = useState<CatalogRefreshState>(
    "idle",
  );
  const [details, setDetails] = useState<ArtifactDetails | null>(null);
  const [versions, setVersions] = useState<readonly VersionListItem[]>([]);
  const comparison = useVersionComparison(
    projectId, selectedArtifactId, versions, details?.artifact.currentVersionId,
  );
  const [historyView, setHistoryView] = useState<"versions" | "activity">("versions");
  const [selectedVersion, setSelectedVersion] = useState<ArtifactVersion | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<Error | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("comments");
  const [catalogOpen, setCatalogOpen] = useState(
    initialLocation.artifactId === null || !phoneScreen.matches,
  );
  const [inspectorOpen, setInspectorOpen] = useState(readInitialInspectorOpen);
  const [opening, setOpening] = useState(false);
  const [focusMode, setFocusMode] = useState(initialLocation.view === "focus");
  const [focusCommentsOpen, setFocusCommentsOpen] = useState(false);
  const [focusControlsCollapsed, setFocusControlsCollapsed] = useState(false);
  const [focusControlsHoverArmed, setFocusControlsHoverArmed] = useState(true);
  const [focusOptionsOpen, setFocusOptionsOpen] = useState(false);
  const [focusControlsInstant, setFocusControlsInstant] = useState(false);
  // Markdown Preview or Source; kept while moving between versions and files.
  const [markdownSourceView, setMarkdownSourceView] = useState(false);
  const [htmlAnnotateModeActive, setHtmlAnnotateModeActive] = useState(
    initialLocation.mode !== "interact",
  );
  // History restores the URL's mode; refreshing details preserves manual choices.
  const reviewModeContext = `${projectId}:${selectedArtifactId}:${modeOverride}:${reviewModeRestoration}`;
  const reviewModeInitializationRef = useRef({
    context: reviewModeContext,
    initialized: initialLocation.mode !== null,
  });
  const changeHtmlAnnotateMode = useCallback((
    active: boolean | ((current: boolean) => boolean),
  ): void => {
    reviewModeInitializationRef.current.initialized = true;
    setHtmlAnnotateModeActive(active);
  }, []);
  useEffect(() => {
    const initialization = reviewModeInitializationRef.current;
    if (initialization.context !== reviewModeContext) {
      initialization.context = reviewModeContext;
      initialization.initialized = modeOverride !== null;
      setHtmlAnnotateModeActive(modeOverride !== "interact");
    }
    if (
      !initialization.initialized
      && details?.artifact.id === selectedArtifactId
      && details.artifact.projectId === projectId
    ) {
      initialization.initialized = true;
      setHtmlAnnotateModeActive(details.artifact.reviewMode !== "interact");
    }
  }, [details, modeOverride, projectId, reviewModeContext, selectedArtifactId]);
  const [homeOpen, setHomeOpen] = useState(false);
  const openedForSelection = useRef(false);
  const focusCommentsButtonRef = useRef<HTMLButtonElement>(null);
  const focusControlsRestoreRef = useRef<HTMLButtonElement>(null);
  const previewPanelRef = useRef<HTMLElement>(null);
  const commentsInspectorRef = useRef<ReviewCommentsInspectorHandle>(null);
  const catalogRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catalogRequestGenerationRef = useRef(0);
  const wide = useSyncExternalStore(subscribeToWidth, () => wideScreen.matches);
  const catalogResize = useReviewResizablePanel({
    defaultWidth: wide ? 260 : 248,
    maxWidth: catalogMaximumWidth,
    minWidth: catalogMinimumWidth,
    onClick: () => setCatalogOpen(false),
    onSnapClose: () => setCatalogOpen(false),
    onSnapOpen: () => setCatalogOpen(true),
    side: "left",
    storageKey: "artifact-review-catalog-width",
  });
  const inspectorResize = useReviewResizablePanel({
    defaultWidth: wide ? 352 : 340,
    maxWidth: inspectorMaximumWidth,
    minWidth: inspectorMinimumWidth,
    onClick: () => setInspectorOpen(false),
    onSnapClose: () => setInspectorOpen(false),
    onSnapOpen: () => setInspectorOpen(true),
    side: "right",
    storageKey: "artifact-review-inspector-width",
  });
  const followCommentVersion = useCallback((versionId: string): void => {
    setDetailError(null);
    setSelectedVersionId(versionId);
    setSelectedPath(null);
  }, []);
  const incrementCommentTotal = useCallback((artifactId: string) => {
    setItems((current) => current.map((item) => item.artifact.id === artifactId
      ? {...item, commentCount: item.commentCount + 1}
      : item));
  }, []);
  const activePath = selectedPath ?? selectedVersion?.manifest.entryPath ?? null;
  const editor = useSelectionEditor(
    session.principal.id, selectedArtifactId, selectedVersionId, activePath,
  );
  const comments = useReviewComments({
    onCreated: incrementCommentTotal,
    activePath,
    artifactId: selectedArtifactId,
    openPath: (path) => selectManifestPath(path),
    onVersionChanged: followCommentVersion,
    projectId,
    versionId: selectedVersionId,
  });
  useEffect(() => {
    if (details === null || details.artifact.tags.length === 0) return;
    setCatalogKnownTags((current) => [
      ...new Set([...current, ...details.artifact.tags]),
    ].toSorted());
  }, [details]);
  const openCommentCount = comments.threads.filter(
    (thread) => thread.state === "open",
  ).length;

  // Browser agent tools (WebMCP): the ref hands the adapter live view state
  // each render; registration itself lives entirely in webmcp.tsx.
  const webmcpRef = useRef<WebmcpBindings>({
    getSnapshot: () => webmcpSnapshot(),
    openArtifact: () => undefined,
    reloadComments: () => Promise.resolve(),
  });
  const webmcpSnapshot = (): ReturnType<WebmcpBindings["getSnapshot"]> => ({
    artifact: details === null ? null : {
      currentVersionId: details.artifact.currentVersionId,
      id: details.artifact.id,
      name: details.artifact.name,
    },
    loading: detailLoading || comments.loading
      || (selectedArtifactId !== null && selectedVersion === null),
    projectId,
    projectName: projects.find((project) => project.id === projectId)?.name ?? null,
    replies: comments.repliesByThread,
    threads: comments.threads,
    version: selectedVersion === null ? null : {
      createdAt: selectedVersion.version.createdAt,
      id: selectedVersion.version.id,
    },
  });
  webmcpRef.current = {
    getSnapshot: webmcpSnapshot,
    openArtifact: (artifactId, versionId) => {
      setDetailError(null);
      setSelectedArtifactId(artifactId);
      setSelectedVersionId(versionId);
      setSelectedPath(null);
    },
    reloadComments: comments.reload,
  };
  useWebmcp(webmcpRef);

  const selectedProject = projects.find((project) => project.id === projectId) ?? null;
  const catalogItems = useMemo(() => {
    if (
      details === null
      || searchQuery !== ""
      || catalogCommentFilter !== "all"
      || catalogTagFilters.length > 0
      || items.some(({artifact}) => artifact.id === details.artifact.id)
    ) return items;
    return [{
      artifact: details.artifact,
      commentCount: null,
      links: details.links,
      versionCount: versions.length,
    }, ...items];
  }, [
    catalogCommentFilter,
    catalogTagFilters.length,
    details,
    items,
    searchQuery,
    versions.length,
  ]);
  const selectedIndex = catalogItems.findIndex(
    ({artifact}) => artifact.id === selectedArtifactId,
  );
  const selectedItem = selectedIndex < 0 ? null : catalogItems[selectedIndex] ?? null;
  const loadArtifacts = useCallback(async (
    cursor: string | null,
    replace: boolean,
  ): Promise<ArtifactListLoadResult> => {
    if (projectId === "") return "skipped";
    const requestGeneration = ++catalogRequestGenerationRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const page = await api.artifacts(projectId, cursor, catalogTagFilters, searchQuery, {
        comments: catalogCommentFilter,
        sort: catalogSort,
      });
      if (requestGeneration !== catalogRequestGenerationRef.current) return "skipped";
      setCatalogKnownTags((current) => {
        const next = new Set(current);
        for (const {artifact} of page.artifacts) {
          for (const tag of artifact.tags) next.add(tag);
        }
        return [...next].toSorted();
      });
      setItems((current) => replace ? page.artifacts : [...current, ...page.artifacts]);
      setNextCursor(page.nextCursor);
      if (replace) {
        setSelectedArtifactId((current) => {
          return current ?? page.artifacts[0]?.artifact.id ?? null;
        });
      }
      return "loaded";
    } catch (caught) {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        setListError(
          caught instanceof Error ? caught : new Error("Artifact list failed."),
        );
      }
      return "failed";
    } finally {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        setListLoading(false);
      }
    }
  }, [catalogCommentFilter, catalogSort, catalogTagFilters, projectId, searchQuery]);

  const refreshArtifacts = useCallback(async (): Promise<void> => {
    if (listLoading) return;
    if (catalogRefreshTimerRef.current !== null) {
      clearTimeout(catalogRefreshTimerRef.current);
      catalogRefreshTimerRef.current = null;
    }
    setCatalogRefreshState("loading");
    const result = await loadArtifacts(null, true);
    if (result !== "loaded") {
      setCatalogRefreshState("idle");
      return;
    }
    setCatalogRefreshState("complete");
    catalogRefreshTimerRef.current = setTimeout(() => {
      catalogRefreshTimerRef.current = null;
      setCatalogRefreshState("idle");
    }, catalogRefreshConfirmationMilliseconds);
  }, [listLoading, loadArtifacts]);

  useEffect(() => () => {
    if (catalogRefreshTimerRef.current !== null) {
      clearTimeout(catalogRefreshTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (catalogRefreshTimerRef.current !== null) {
      clearTimeout(catalogRefreshTimerRef.current);
      catalogRefreshTimerRef.current = null;
    }
    setCatalogRefreshState("idle");
    setItems([]);
    void loadArtifacts(null, true);
  }, [loadArtifacts]);

  useEffect(() => {
    if (selectedArtifactId === null || projectId === "") {
      setDetails(null);
      setVersions([]);

      setSelectedVersion(null);
      return undefined;
    }
    let current = true;
    setHistoryView("versions");

    setDetailLoading(true);
    setDetailError(null);
    void (async () => {
      try {
        const [loadedDetails, loadedVersions] = await Promise.all([
          api.artifact(projectId, selectedArtifactId),
          api.versions(projectId, selectedArtifactId),
        ]);
        if (!current) return;
        setDetails(loadedDetails);
        setVersions(loadedVersions);
        setSelectedVersionId((selected) => {
          return selected ?? loadedDetails.current.version.id;
        });
      } catch (caught) {
        if (!current) return;
        setDetails(null);
        setVersions([]);
        setSelectedVersion(null);
        setDetailError(
          caught instanceof Error ? caught : new Error("Artifact details failed."),
        );
      } finally {
        if (current) setDetailLoading(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [projectId, selectedArtifactId]);

  const activeArtifact = useRef(selectedArtifactId);
  useEffect(() => {
    activeArtifact.current = selectedArtifactId;
    return () => { activeArtifact.current = null; };
  }, [selectedArtifactId]);

  const refreshLinkedDetails = useCallback(async (): Promise<void> => {
    if (selectedArtifactId === null || projectId === "") return;
    try {
      const latest = await api.artifact(projectId, selectedArtifactId);
      if (activeArtifact.current === selectedArtifactId) setDetails(latest);
    } catch {
      // Ambient freshness never replaces the last readable artifact state.
    }
  }, [projectId, selectedArtifactId]);

  useCommentPoll(
    refreshLinkedDetails,
    session.capabilities.linkedArtifacts && details?.sourceBinding !== undefined,
  );

  useEffect(() => {
    if (
      details === null
      || details.artifact.id !== selectedArtifactId
      || selectedArtifactId === null
      || selectedVersionId === null
    ) {
      setSelectedVersion(null);
      return undefined;
    }
    if (selectedVersionId === details.current.version.id) {
      setSelectedVersion(details.current);
      return undefined;
    }
    // Metadata changes never invalidate immutable bytes, focus or scroll.
    if (selectedVersion?.version.id === selectedVersionId) return undefined;
    let current = true;
    setSelectedVersion(null);
    void (async () => {
      try {
        const loaded = await api.version(
          projectId,
          selectedArtifactId,
          selectedVersionId,
        );
        if (current) setSelectedVersion(loaded);
      } catch (caught) {
        if (!current) return;
        setDetailError(
          caught instanceof Error ? caught : new Error("Version loading failed."),
        );
      }
    })();
    return () => {
      current = false;
    };
  }, [details, projectId, selectedArtifactId, selectedVersionId, selectedVersion?.version.id]);

  useEffect(() => {
    const href = reviewHref({
      artifactId: selectedArtifactId,
      mode: modeOverride,
      path: selectedPath,
      projectId,
      versionId: selectedVersionId,
      view: focusMode ? "focus" : null,
    });
    window.history.replaceState(null, "", href);
    window.sessionStorage.setItem("artifact-review-return-url", href);
  }, [focusMode, modeOverride, projectId, selectedArtifactId, selectedPath, selectedVersionId]);

  useEffect(() => {
    const restoreLocation = (): void => {
      const restored = readReviewLocation();
      if (restored.projectId !== null) {
        setCatalogKnownTags([]);
        setCatalogTagFilters([]);
        setProjectId(restored.projectId);
      }
      setSelectedArtifactId(restored.artifactId);
      setModeOverride(restored.mode);
      setReviewModeRestoration((restoration) => restoration + 1);
      setSelectedVersionId(restored.versionId);
      setSelectedPath(restored.path);
      setFocusMode(restored.view === "focus");
    };
    window.addEventListener("popstate", restoreLocation);
    return () => window.removeEventListener("popstate", restoreLocation);
  }, []);

  const openRawArtifact = async (): Promise<void> => {
    if (selectedArtifactId === null || selectedVersionId === null) return;
    const popup = window.open("about:blank", "_blank");
    setOpening(true);
    setDetailError(null);
    try {
      const issued = await api.contentSession(
        projectId,
        selectedArtifactId,
        selectedVersionId,
      );
      if (popup === null) {
        window.location.assign(issued.bootstrapUrl);
      } else {
        popup.opener = null;
        popup.location.replace(issued.bootstrapUrl);
      }
    } catch (caught) {
      popup?.close();
      setDetailError(
        caught instanceof Error ? caught : new Error("Artifact opening failed."),
      );
    } finally {
      setOpening(false);
    }
  };

  const canComment = selectedProject?.archivedAt === null
    && (
      (
        session.principal.kind === "human"
        && session.principal.authorizedByPrincipalId === null
      )
      || session.principal.capabilities.includes("comment:write")
    );
  const canManageProjects = (
    session.principal.kind === "human"
    && session.principal.authorizedByPrincipalId === null
  ) || session.principal.capabilities.includes("project:manage");
  const canManageAccess = (
    (
      session.principal.kind === "human"
      && session.principal.authorizedByPrincipalId === null
    )
    || session.principal.capabilities.includes("artifact:manage:any")
  );
  const canManageArtifacts = selectedProject?.archivedAt === null && canManageAccess;
  const canDeleteAnyComment = (
    session.principal.kind === "human"
    && session.principal.authorizedByPrincipalId === null
    && session.principal.membershipRole === "administrator"
  ) || session.principal.capabilities.includes("artifact:manage:any");
  const previewKind = reviewPreviewKind(selectedVersion, selectedPath);
  // Markdown Source shows the original text, which has no annotation surface.
  const annotationPaused = previewKind === "markdown" && markdownSourceView;
  const canToggleMode = (previewKind === "html" || previewKind === "markdown") && canComment;
  const download = reviewDownload(
    projectId,
    selectedArtifactId,
    selectedVersion,
  );
  const selectArtifact = useCallback((artifactId: string, versionId?: string): void => {
    if (phoneScreen.matches) setCatalogOpen(false);
    setDetailError(null);
    setSelectedArtifactId(artifactId);
    setSelectedVersionId(versionId ?? null);
    setSelectedPath(null);
  }, []);
  const selectProject = (nextProjectId: string): void => {
    if (nextProjectId !== projectId) {
      setCatalogKnownTags([]);
      setCatalogTagFilters([]);
      setSelectedArtifactId(null);
      setSelectedVersionId(null);
      setSelectedPath(null);
    }
    setProjectId(nextProjectId);
  };
  const selectManifestPath = (path: string): void => {
    window.history.pushState(null, "", reviewHref({
      artifactId: selectedArtifactId,
      mode: modeOverride,
      path,
      projectId,
      versionId: selectedVersionId,
      view: focusMode ? "focus" : null,
    }));
    setSelectedPath(path);
  };
  const changeTags = async (tags: readonly string[]): Promise<void> => {
    if (details === null) return;
    const changed = await api.changeTags(
      details.artifact.projectId,
      details.artifact.id,
      details.artifact.currentVersionId,
      tags,
      crypto.randomUUID(),
    );
    updateArtifact(changed.artifact);
  };
  const updateArtifact = (artifact: ArtifactDetails["artifact"]): void => {
    setCatalogKnownTags((current) => [...new Set([...current, ...artifact.tags])].toSorted());
    setDetails((current) => current?.artifact.id === artifact.id
      ? {...current, artifact}
      : current);
    setItems((current) => current.map((item) => item.artifact.id === artifact.id
      ? {...item, artifact}
      : item));
  };
  const refreshRelease = async (): Promise<void> => {
    if (selectedArtifactId === null) return;
    const [latest, history] = await Promise.all([
      api.artifact(projectId, selectedArtifactId),
      api.versions(projectId, selectedArtifactId),
    ]);
    if (activeArtifact.current !== selectedArtifactId) return;
    setDetails(latest);
    setVersions(history);
    updateArtifact(latest.artifact);
  };
  const share = {
    canManageAccess,
    details: details?.artifact.id === selectedArtifactId ? details : null,
    initialMode: modeOverride,
    onArtifactChanged: updateArtifact,
    onRefresh: refreshRelease,
    selectedPath,
    selectedVersion: selectedVersion?.version.id === selectedVersionId ? selectedVersion : null,
    supportsMode: previewKind === "html" || previewKind === "markdown",
  };
  const makeVersionCurrent = async (
    versionId: string,
    expectedCurrentVersionId: string,
  ): Promise<boolean> => {
    if (details === null) return false;
    setDetailError(null);
    try {
      const restored = await api.restore(
        details.artifact.projectId,
        details.artifact.id,
        expectedCurrentVersionId,
        versionId,
        crypto.randomUUID(),
      );
      updateArtifact(restored.artifact);
      await refreshRelease();
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        try {
          await refreshRelease();
        } catch {
          // Keep the original conflict visible when refreshing pointer state fails.
        }
        setDetailError(new Error(
          "The current version changed before this action completed. Nothing was changed; the latest version state has been reloaded.",
        ));
        return false;
      }
      setDetailError(
        caught instanceof Error ? caught : new Error("The version could not be made current."),
      );
      return false;
    }
  };
  const openHistoryFile = (versionId: string, path: string): void => {
    window.history.pushState(null, "", reviewHref({
      artifactId: selectedArtifactId,
      mode: modeOverride,
      path,
      projectId,
      versionId,
      view: null,
    }));
    setDetailError(null);
    setSelectedVersionId(versionId);
    setSelectedPath(path);
    if (window.matchMedia("(max-width: 1180px)").matches) setInspectorOpen(false);
  };
  const captureLinkedArtifact = async (): Promise<void> => {
    if (details === null) return;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const captured = await api.captureArtifact(
        details.artifact.projectId,
        details.artifact.id,
        details.artifact.currentVersionId,
        crypto.randomUUID(),
      );
      const [loadedDetails, loadedVersions] = await Promise.all([
        api.artifact(details.artifact.projectId, details.artifact.id),
        api.versions(details.artifact.projectId, details.artifact.id),
      ]);
      setDetails(loadedDetails);
      setVersions(loadedVersions);
      setSelectedVersionId(captured.version.id);
      updateArtifact(loadedDetails.artifact);
    } catch (caught) {
      setDetailError(caught instanceof Error ? caught : new Error("Linked artifact capture failed."));
    } finally {
      setDetailLoading(false);
    }
  };
  const openLinkedArtifact = async (): Promise<void> => {
    if (details === null) return;
    const popup = window.open("about:blank", "_blank");
    setDetailError(null);
    try {
      const issued = await api.liveSession(details.artifact.projectId, details.artifact.id);
      if (popup === null) window.location.assign(issued.bootstrapUrl);
      else {
        popup.opener = null;
        popup.location.replace(issued.bootstrapUrl);
      }
    } catch (caught) {
      popup?.close();
      setDetailError(caught instanceof Error ? caught : new Error("Live artifact opening failed."));
    }
  };
  const tombstoneArtifact = async (): Promise<boolean> => {
    if (details === null) return false;
    setDetailError(null);
    try {
      await api.deleteArtifact(
        details.artifact.projectId,
        details.artifact.id,
        details.artifact.currentVersionId,
        crypto.randomUUID(),
      );
      setItems((current) => current.filter(({artifact}) => artifact.id !== details.artifact.id));
      setSelectedArtifactId(null);
      setSelectedVersionId(null);
      setSelectedPath(null);
      setDetails(null);
      setVersions([]);
      void loadArtifacts(null, true);
      return true;
    } catch (caught) {
      setDetailError(caught instanceof Error ? caught : new Error("Artifact deletion failed."));
      return false;
    }
  };
  const enterFocusMode = useCallback((): void => {
    window.history.pushState(null, "", reviewHref({
      artifactId: selectedArtifactId,
      mode: modeOverride,
      path: selectedPath,
      projectId,
      versionId: selectedVersionId,
      view: "focus",
    }));
    setFocusCommentsOpen(false);
    setFocusControlsCollapsed(false);
    setFocusMode(true);
  }, [modeOverride, projectId, selectedArtifactId, selectedPath, selectedVersionId]);
  const exitFocusMode = useCallback((): void => {
    if (phoneScreen.matches) setCatalogOpen(false);
    window.history.pushState(null, "", reviewHref({
      artifactId: selectedArtifactId,
      mode: modeOverride,
      path: selectedPath,
      projectId,
      versionId: selectedVersionId,
      view: null,
    }));
    setFocusCommentsOpen(false);
    setFocusControlsCollapsed(false);
    setFocusMode(false);
  }, [modeOverride, projectId, selectedArtifactId, selectedPath, selectedVersionId]);
  useEffect(() => {
    const handleReviewShortcut = (event: KeyboardEvent): void => {
      if (homeOpen || reviewShortcutBlocked(event)) return;

      const key = event.key.toLowerCase();
      if (key === "escape") {
        if (focusCommentsOpen) {
          event.preventDefault();
          setFocusCommentsOpen(false);
        } else if (htmlAnnotateModeActive) {
          event.preventDefault();
          changeHtmlAnnotateMode(false);
        } else if (focusMode) {
          event.preventDefault();
          exitFocusMode();
        }
        return;
      }

      if (key === "c" && canComment && selectedVersionId !== null) {
        event.preventDefault();
        setInspectorTab("comments");
        if (focusMode) setFocusCommentsOpen(true);
        else {
          if (phoneScreen.matches) setCatalogOpen(false);
          setInspectorOpen(true);
        }
        window.requestAnimationFrame(() => commentsInspectorRef.current?.compose());
        return;
      }

      if (key === "f" && selectedVersionId !== null) {
        event.preventDefault();
        if (focusMode) exitFocusMode();
        else enterFocusMode();
        return;
      }

      if (key === "]") {
        event.preventDefault();
        if (focusMode) setFocusCommentsOpen((current) => !current);
        else {
          if (phoneScreen.matches) setCatalogOpen(false);
          setInspectorOpen((current) => !current);
        }
        return;
      }

      if (key === "[" && !focusMode) {
        event.preventDefault();
        if (phoneScreen.matches) setInspectorOpen(false);
        setCatalogOpen((current) => !current);
        return;
      }

      const direction = key === "j" || key === "arrowdown"
        ? 1
        : key === "k" || key === "arrowup"
          ? -1
          : 0;
      if (direction === 0) return;

      event.preventDefault();
      const next = catalogItems[selectedIndex + direction];
      if (next !== undefined) {
        selectArtifact(next.artifact.id, next.artifact.currentVersionId);
      }
    };

    window.addEventListener("keydown", handleReviewShortcut);
    return () => window.removeEventListener("keydown", handleReviewShortcut);
  }, [
    canComment,
    catalogItems,
    changeHtmlAnnotateMode,
    enterFocusMode,
    exitFocusMode,
    focusCommentsOpen,
    focusMode,
    homeOpen,
    htmlAnnotateModeActive,
    selectArtifact,
    selectedIndex,
    selectedVersionId,
  ]);
  const closeFocusComments = useCallback((): void => {
    openedForSelection.current = false;
    setFocusCommentsOpen(false);
    const trigger = focusControlsCollapsed ? focusControlsRestoreRef : focusCommentsButtonRef;
    trigger.current?.focus({preventScroll: true});
  }, [focusControlsCollapsed]);
  const hideFocusControls = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    previewPanelRef.current?.focus({preventScroll: true});
    setFocusOptionsOpen(false);
    setFocusControlsHoverArmed(event.detail === 0);
    setFocusControlsCollapsed(true);
    if (event.detail === 0) {
      window.requestAnimationFrame(() => {
        focusControlsRestoreRef.current?.focus({preventScroll: true});
      });
    }
  };
  const showFocusControls = (): void => {
    setFocusControlsHoverArmed(true);
    setFocusControlsCollapsed(false);
    window.requestAnimationFrame(() => focusCommentsButtonRef.current?.focus({preventScroll: true}));
  };
  useEffect(() => {
    if (!focusMode) return undefined;
    const revealFocusControls = (event: KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const isShortcut = (event.metaKey || event.ctrlKey)
        && !event.altKey
        && !event.shiftKey
        && (event.code === "Backslash" || event.key === "\\");
      if (
        !isShortcut
        || event.defaultPrevented
        || event.isComposing
        || target?.closest('[role="dialog"], [data-slot="popover-content"]')
      ) {
        return;
      }
      event.preventDefault();
      setFocusControlsInstant(true);
      setFocusControlsCollapsed(false);
      window.requestAnimationFrame(() => {
        focusCommentsButtonRef.current?.focus({preventScroll: true});
        window.requestAnimationFrame(() => setFocusControlsInstant(false));
      });
    };
    window.addEventListener("keydown", revealFocusControls);
    return () => window.removeEventListener("keydown", revealFocusControls);
  }, [focusMode]);
  const returnHome = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
    if (
      event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
    ) {
      return;
    }
    event.preventDefault();
    setHomeOpen(true);
  };

  return (
    <Tooltip.Provider delay={480} timeout={420}>
    <div
      className="as-app"
      data-catalog-open={catalogOpen}
      data-focus-mode={focusMode}
      data-html-annotate-mode={htmlAnnotateModeActive}
      data-inspector-open={inspectorOpen}
      data-panel-resizing={catalogResize.isDragging || inspectorResize.isDragging}
    >
      <a className="as-skip-link" href="#review-preview">Skip to artifact preview</a>

      <Dialog.Root onOpenChange={setHomeOpen} open={homeOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="as-home-overlay__backdrop" />
          <Dialog.Popup className="as-home-overlay">
            <Dialog.Title className="as-visually-hidden">Artifact Server home</Dialog.Title>
            <Dialog.Close
              aria-label="Close Artifact Server home"
              className="as-icon-button as-home-overlay__close"
              title="Close Artifact Server home"
            >
              <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={1.8} />
            </Dialog.Close>
            <div className="as-home-overlay__content">
            <img
              alt=""
              aria-hidden="true"
                className="as-home-overlay__animation"
              src={artifactServerAnimationUrl}
            />
              <nav aria-label="Artifact Server resources" className="as-home-resources">
                <a
                  className="as-home-resources__link"
                  href="https://github.com/plannotator/artifact-server"
                  rel="noreferrer"
                  target="_blank"
                >
                  <span className="as-home-resources__icon">
                    <HugeiconsIcon aria-hidden="true" icon={GithubIcon} strokeWidth={1.8} />
                  </span>
                  <span className="as-home-resources__identity">
                    <strong>GitHub</strong>
                    <span>Source and releases</span>
                  </span>
                  <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
                </a>
                <a
                  className="as-home-resources__link"
                  href="https://artifactserver.com/"
                  rel="noreferrer"
                  target="_blank"
                >
                  <span className="as-home-resources__icon">
                    <HugeiconsIcon aria-hidden="true" icon={Home01Icon} strokeWidth={1.8} />
                  </span>
                  <span className="as-home-resources__identity">
                    <strong>Homepage</strong>
                    <span>Product overview</span>
                  </span>
                  <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
                </a>
                <a
                  className="as-home-resources__link"
                  href="https://artifactserver.com/docs/"
                  rel="noreferrer"
                  target="_blank"
                >
                  <span className="as-home-resources__icon">
                    <HugeiconsIcon aria-hidden="true" icon={BookOpen01Icon} strokeWidth={1.8} />
                  </span>
                  <span className="as-home-resources__identity">
                    <strong>Docs</strong>
                    <span>Install and deploy</span>
                  </span>
                  <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
                </a>
                {/* TODO(open-source-launch): publish the dedicated agent-connection guide at this canonical route. */}
                <a
                  className="as-home-resources__link"
                  href="https://artifactserver.com/docs/connect-agents/"
                  rel="noreferrer"
                  target="_blank"
                >
                  <span
                    aria-hidden="true"
                    className="as-home-resources__icon as-home-resources__icon--agents"
                  >
                    <AgentLogos />
                  </span>
                  <span className="as-home-resources__identity">
                    <strong>Connect agents</strong>
                    <span>MCP and client setup</span>
                  </span>
                  <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
                </a>
              </nav>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {!focusMode && catalogOpen ? (
        <div className="as-panel-assembly" data-side="left">
          <div
            className="as-panel-clip as-catalog-clip"
            data-side="left"
          >
            <motion.aside
              aria-label="Artifact catalog"
              className="as-catalog"
              style={{width: catalogResize.liveWidth}}
            >
        <header className="as-pane-header as-catalog__header">
          <div className="as-catalog__context">
            <a
              aria-label="Artifact Server"
              className="as-catalog__brand"
              href="/review"
              onClick={returnHome}
              title="Artifact Server"
            >
              <ArtifactMark className="as-catalog__brand-mark" />
            </a>
            <ReviewProjectPicker
              canCreate={canManageProjects}
              onCreate={onCreateProject}
              onSelect={selectProject}
              projects={projects}
              selectedProjectId={projectId}
            />
          </div>
          <div className="as-catalog__header-actions">
            <IconButton
              keyShortcuts="["
              label="Collapse artifact catalog"
              onClick={() => setCatalogOpen(false)}
              title="Collapse artifact catalog ([)"
            >
              <HugeiconsIcon icon={LayoutLeftIcon} strokeWidth={1.8} />
            </IconButton>
          </div>
        </header>

        <div className="as-catalog__tools">
          <div className="as-search-group">
            <label className="as-search">
              <span className="as-visually-hidden">Search artifacts</span>
              <HugeiconsIcon aria-hidden="true" icon={Search01Icon} strokeWidth={1.8} />
              <input
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="Search artifacts…"
                type="search"
                value={query}
              />
              {query === "" ? null : (
                <button aria-label="Clear search" onClick={() => setQuery("")} type="button">
                  <HugeiconsIcon icon={Cancel01Icon} strokeWidth={1.8} />
                </button>
              )}
            </label>
            <div className="as-catalog-query-controls">
              <CatalogFilters
                commentFilter={catalogCommentFilter}
                knownTags={catalogKnownTags}
                onCommentFilterChange={setCatalogCommentFilter}
                onTagFiltersChange={setCatalogTagFilters}
                tagFilters={catalogTagFilters}
              />
              <label>
                <span className="as-visually-hidden">Sort artifacts</span>
                <select
                  aria-label="Sort artifacts"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === "comments" || value === "newest") setCatalogSort(value);
                  }}
                  value={catalogSort}
                >
                  <option value="newest">Newest first</option>
                  <option value="comments">Most comments</option>
                </select>
              </label>
            </div>
          </div>
        </div>

        <div className="as-catalog__list">
          {listError === null ? null : (
            <InlineState description={listError.message} title="Catalog unavailable" tone="error" />
          )}
          {listLoading && items.length === 0 ? (
            <InlineState description="Reading this project." title="Loading artifacts" />
          ) : null}
          {!listLoading && listError === null && catalogItems.length === 0 ? (
            <InlineState
              description={
                query !== "" || catalogCommentFilter !== "all" || catalogTagFilters.length > 0
                  ? "Try clearing a filter or using a wider search."
                  : "Publish from the CLI to populate this project."
              }
              title={
                query !== "" || catalogCommentFilter !== "all" || catalogTagFilters.length > 0
                  ? "No matching artifacts"
                  : "No artifacts yet"
              }
            />
          ) : null}
          {catalogItems.map(({artifact, commentCount, versionCount}) => {
            const isPublic = artifact.accessSetting === "public_link";
            const access = isPublic ? "Public link" : "Private";
            const versionLabel = `${versionCount} version${versionCount === 1 ? "" : "s"}`;
            const discussionLabel = commentCount === null
              ? "Comment total unavailable"
              : `${commentCount} comment${commentCount === 1 ? "" : "s"} across versions`;
            return (
              <button
                aria-current={artifact.id === selectedArtifactId ? "true" : undefined}
                aria-label={`${artifact.name} · ${access} · ${versionLabel} · ${discussionLabel}`}
                className="as-artifact-card"
                data-selected={artifact.id === selectedArtifactId}
                key={artifact.id}
                onClick={() => selectArtifact(artifact.id, artifact.currentVersionId)}
                title={artifact.name}
                type="button"
              >
                <span className="as-artifact-card__title-row">
                  <strong>{artifact.name}</strong>
                  <span title={access}>
                    <HugeiconsIcon aria-hidden="true" icon={isPublic ? Globe02Icon : SecurityLockIcon} size={15} strokeWidth={1.8} />
                  </span>
                </span>
                <span className="as-artifact-card__meta">
                  <span className="as-artifact-card__history">
                    <time dateTime={artifact.createdAt} title={formatTimestamp(artifact.createdAt)}>
                      {catalogDate.format(new Date(artifact.createdAt))}
                    </time>
                    <span aria-hidden="true">·</span>
                    <span>{versionLabel}</span>
                  </span>
                  {commentCount === 0 ? null : (
                    <span className="as-artifact-card__counts" title={discussionLabel}>
                      <HugeiconsIcon aria-hidden="true" icon={Comment01Icon} size={14} strokeWidth={1.8} />
                      {commentCount ?? "–"}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          {nextCursor === null ? null : (
            <button
              className="as-button as-catalog__more"
              disabled={listLoading}
              onClick={() => void loadArtifacts(nextCursor, false)}
              type="button"
            >
              {listLoading ? "Loading…" : "Load more"}
            </button>
          )}
        </div>

        <footer className="as-app-footer as-catalog__footer">
          <button
            aria-busy={catalogRefreshState === "loading"}
            aria-label="Refresh artifacts published by agents, the CLI, or other sessions"
            className="as-catalog-refresh"
            data-state={catalogRefreshState}
            disabled={listLoading}
            onClick={() => void refreshArtifacts()}
            title="Refresh artifacts published by agents, the CLI, or other sessions"
            type="button"
          >
            <HugeiconsIcon
              aria-hidden="true"
              className="as-catalog-refresh__icon"
              icon={catalogRefreshState === "complete" ? Tick02Icon : RefreshIcon}
              strokeWidth={1.8}
            />
            <span>
              {catalogRefreshState === "loading"
                ? "Refreshing…"
                : catalogRefreshState === "complete"
                  ? "Refreshed"
                  : "Refresh"}
            </span>
          </button>
          <span aria-live="polite" className="as-visually-hidden">
            {catalogRefreshState === "loading"
              ? "Refreshing artifact catalog."
              : catalogRefreshState === "complete"
                ? "Artifact catalog refreshed."
                : ""}
          </span>
          <div className="as-catalog__footer-actions">
            <IconButton
              label={theme === "moon" ? "Use light theme" : "Use dark theme"}
              onClick={onThemeChange}
            >
              <HugeiconsIcon icon={theme === "moon" ? Sun03Icon : Moon02Icon} strokeWidth={1.8} />
            </IconButton>
            <ReviewKeyboardShortcuts />
            <a
              aria-label="Open settings"
              className="as-icon-button"
              href={selectedProject === null
                ? "/review/settings/projects"
                : `/review/settings/projects/${encodeURIComponent(selectedProject.id)}`}
              title="Open settings"
            >
              <HugeiconsIcon icon={Settings02Icon} strokeWidth={1.8} />
            </a>
          </div>
        </footer>
            </motion.aside>
          </div>
            <ReviewPanelEdge
              label="Artifact catalog width"
              onCollapse={() => setCatalogOpen(false)}
              resize={catalogResize}
              side="left"
            />
        </div>
      ) : null}

      <main className="as-workspace">
        <section
          className="as-preview-panel"
          id="review-preview"
          ref={previewPanelRef}
          tabIndex={-1}
        >
          {focusMode ? (
            <>
              <div
                className="as-focus-controls-dock"
                data-collapsed={focusControlsCollapsed}
                data-comments-open={focusCommentsOpen}
                data-hover-armed={focusControlsHoverArmed}
                data-instant={focusControlsInstant}
                onPointerLeave={() => setFocusControlsHoverArmed(true)}
              >
                <span aria-hidden="true" className="as-focus-controls__hover-zone" />
                <div
                  aria-hidden={focusControlsCollapsed}
                  aria-label="Artifact viewer controls"
                  className="as-focus-controls"
                  inert={focusControlsCollapsed}
                  role="toolbar"
                >
                  {canToggleMode ? (
                    <button
                      aria-label={htmlAnnotateModeActive ? "Annotate mode" : "Interact mode"}
                      aria-pressed={htmlAnnotateModeActive && !annotationPaused}
                      className="as-button as-focus-controls__button as-focus-controls__mode"
                      data-active={htmlAnnotateModeActive && !annotationPaused}
                      disabled={annotationPaused}
                      onClick={() => changeHtmlAnnotateMode((active) => !active)}
                      title={annotationPaused
                        ? markdownSourceAnnotationLabel
                        : htmlAnnotateModeActive
                        ? "Annotate mode: click an element or select text to comment. Press Escape to interact."
                        : "Interact mode: links and controls work normally. Select text or turn annotation mode back on to comment."}
                      type="button"
                    >
                      <HugeiconsIcon aria-hidden="true" icon={Edit02Icon} strokeWidth={1.8} />
                      <span>{htmlAnnotateModeActive ? "Annotate" : "Interact"}<span className="as-focus-controls__wide"> mode</span></span>
                    </button>
                  ) : null}
                  <button
                    aria-controls="review-focus-comments"
                    aria-label={`Comments ${openCommentCount} open`}
                    aria-expanded={focusCommentsOpen}
                    aria-keyshortcuts="]"
                    className="as-button as-focus-controls__button as-focus-controls__comments"
                    data-active={focusCommentsOpen}
                    onClick={() => setFocusCommentsOpen((current) => !current)}
                    ref={focusCommentsButtonRef}
                    title="Toggle comments (])"
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Comment01Icon} strokeWidth={1.8} />
                    Comments
                    <span className="as-focus-controls__count">{openCommentCount}</span>
                  </button>
                  <ReviewShareControl
                    {...share}
                    key={`focus-share-${selectedVersionId}-${selectedPath}`}
                    triggerClassName="as-button as-focus-controls__button as-focus-controls__share"
                  />
                  <ReviewDownloadControl
                    className="as-button as-focus-controls__button as-focus-controls__wide"
                    download={download}
                  />
                  <Popover.Root open={focusOptionsOpen} onOpenChange={setFocusOptionsOpen}>
                    <Popover.Trigger aria-label="More" className="as-button as-focus-controls__more">
                      <HugeiconsIcon aria-hidden="true" icon={MoreHorizontalIcon} strokeWidth={1.8} />
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Positioner align="end" className="as-focus-options" side="top" sideOffset={10}>
                        <Popover.Popup aria-label="Viewer options" className="as-focus-options__menu">
                          {canToggleMode && !annotationPaused ? (
                            <button
                              onClick={() => {
                                changeHtmlAnnotateMode((active) => !active);
                                setFocusOptionsOpen(false);
                              }}
                              type="button"
                            >
                              Switch to {htmlAnnotateModeActive ? "Interact" : "Annotate"}
                            </button>
                          ) : null}
                          <ReviewDownloadControl className="as-focus-options__download" download={download} />
                          <button
                            onClick={() => {
                              setFocusOptionsOpen(false);
                              exitFocusMode();
                              setCatalogOpen(false);
                              setInspectorOpen(true);
                              setHistoryView("versions");
                              setInspectorTab("history");
                            }}
                            type="button"
                          >
                            Version history
                          </button>
                          <button onClick={hideFocusControls} type="button">Hide viewer controls</button>
                        </Popover.Popup>
                      </Popover.Positioner>
                    </Popover.Portal>
                  </Popover.Root>
                  <button
                    aria-keyshortcuts="F"
                    aria-label="Exit full screen"
                    className="as-button as-focus-controls__button as-focus-controls__exit"
                    onClick={exitFocusMode}
                    title="Exit full screen (F)"
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowShrinkIcon} strokeWidth={1.8} />
                    <span className="as-focus-controls__wide">Exit full screen</span>
                  </button>
                  <button
                    aria-label="Hide viewer controls"
                    className="as-icon-button as-focus-controls__collapse"
                    onClick={hideFocusControls}
                    title="Hide viewer controls"
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowRight01Icon} strokeWidth={1.8} />
                  </button>
                </div>
                {focusControlsCollapsed ? (
                  <button
                    aria-keyshortcuts="F"
                    aria-label="Exit full screen"
                    className="as-icon-button as-focus-controls__exit-edge"
                    onClick={exitFocusMode}
                    title="Exit full screen (F)"
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowShrinkIcon} strokeWidth={1.8} />
                  </button>
                ) : null}
                <button
                  aria-hidden={!focusControlsCollapsed}
                  aria-keyshortcuts="Meta+\\ Control+\\"
                  aria-label="Show viewer controls"
                  className="as-focus-controls__restore"
                  onClick={showFocusControls}
                  ref={focusControlsRestoreRef}
                  tabIndex={focusControlsCollapsed ? 0 : -1}
                  title="Show viewer controls (Command/Control + \\)"
                  type="button"
                >
                  <HugeiconsIcon aria-hidden="true" icon={ArrowLeft01Icon} strokeWidth={1.8} />
                </button>
              </div>
              <aside
                aria-hidden={!focusCommentsOpen}
                aria-labelledby="review-focus-comments-title"
                className="as-focus-comments"
                data-open={focusCommentsOpen}
                id="review-focus-comments"
                inert={!focusCommentsOpen}
              >
                <header className="as-focus-comments__header">
                  <div>
                    <HugeiconsIcon aria-hidden="true" icon={Comment01Icon} strokeWidth={1.8} />
                    <h2 id="review-focus-comments-title">Comments</h2>
                    <span>{openCommentCount}</span>
                  </div>
                  <IconButton
                    keyShortcuts="] Escape"
                    label="Close comments"
                    onClick={closeFocusComments}
                    title="Close comments (] or Esc)"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} strokeWidth={1.8} />
                  </IconButton>
                </header>
                <div className="as-focus-comments__body">
                  <ReviewCommentsInspector
                    editor={editor}
                    canComment={canComment}
                    canDeleteAny={canDeleteAnyComment}
                    principalId={session.principal.id}
                    ref={commentsInspectorRef}
                    session={comments}
                    versionId={selectedVersionId}
                  />
                </div>
              </aside>
            </>
          ) : null}
          <header className="as-pane-header as-preview-header">
            <div className="as-preview-header__identity">
              {!catalogOpen ? (
                <IconButton
                  keyShortcuts="["
                  label="Open artifact catalog"
                  onClick={() => {
                    if (phoneScreen.matches) setInspectorOpen(false);
                    setCatalogOpen(true);
                  }}
                  title="Open artifact catalog ([)"
                >
                  <HugeiconsIcon icon={LayoutLeftIcon} strokeWidth={1.8} />
                </IconButton>
              ) : null}
              <h1 title={details?.artifact.name}>{details?.artifact.name ?? selectedItem?.artifact.name ?? "Artifact Server"}</h1>
              {selectedVersion !== null && details !== null ? (
                <>
                  <button
                    aria-label={`View history for v${selectedVersion.version.number}, ${selectedVersionId === details.artifact.currentVersionId ? "current" : "past version"}`}
                    className="as-version-switch"
                    data-past={selectedVersionId !== details.artifact.currentVersionId}
                    onClick={() => {
                      if (phoneScreen.matches) setCatalogOpen(false);
                      setHistoryView("versions");
                      setInspectorTab("history");
                      setInspectorOpen(true);
                    }}
                    type="button"
                  >
                    v{selectedVersion.version.number}
                    {selectedVersionId === details.artifact.currentVersionId ? null : <span>Past</span>}
                    <HugeiconsIcon aria-hidden="true" icon={ArrowDown01Icon} size={14} strokeWidth={1.8} />
                  </button>
                  <span className="as-preview-access">
                    <HugeiconsIcon
                      aria-hidden="true"
                      icon={details.artifact.accessSetting === "public_link" ? Globe02Icon : SecurityLockIcon}
                      size={15}
                      strokeWidth={1.8}
                    />
                    {details.artifact.accessSetting === "public_link" ? "Public link" : "Private"}
                  </span>
                </>
              ) : null}
            </div>
            <div className="as-preview-header__actions">
              {canToggleMode ? (
                <div aria-label="Page mode" className="as-mode-switch" role="group">
                  <IconButton
                    active={!htmlAnnotateModeActive || annotationPaused}
                    disabled={annotationPaused}
                    label="Interact mode"
                    onClick={() => changeHtmlAnnotateMode(false)}
                    title={annotationPaused ? markdownSourceAnnotationLabel : "Use links and controls on the page (Esc)"}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Cursor01Icon} strokeWidth={1.8} />
                    <span>Interact</span>
                  </IconButton>
                  <IconButton
                    active={htmlAnnotateModeActive && !annotationPaused}
                    disabled={annotationPaused}
                    label="Annotate mode"
                    onClick={() => changeHtmlAnnotateMode(true)}
                    title={annotationPaused ? markdownSourceAnnotationLabel : "Click an element or select text to comment"}
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Edit02Icon} strokeWidth={1.8} />
                    <span>Annotate</span>
                  </IconButton>
                  <span className="as-visually-hidden" role="status">
                    {annotationPaused ? markdownSourceAnnotationLabel : htmlAnnotateModeActive ? "Annotate mode" : "Interact mode"}
                  </span>
                </div>
              ) : null}
              <ReviewShareControl
                {...share}
                key={`header-share-${selectedVersionId}-${selectedPath}`}
                triggerClassName="as-button as-button--primary"
              />
              <IconButton
                disabled={selectedVersionId === null}
                keyShortcuts="F"
                label="Full screen"
                onClick={enterFocusMode}
                title="Full screen (F)"
              >
                <HugeiconsIcon aria-hidden="true" icon={FullScreenIcon} strokeWidth={1.8} />
              </IconButton>
              {!inspectorOpen ? (
                <IconButton
                  keyShortcuts="]"
                  label="Open inspector"
                  onClick={() => {
                    if (phoneScreen.matches) setCatalogOpen(false);
                    setInspectorOpen(true);
                  }}
                  title="Open inspector (])"
                >
                  <HugeiconsIcon icon={PanelRightIcon} strokeWidth={1.8} />
                </IconButton>
              ) : null}
            </div>
          </header>

          <div className="as-preview-panel__body" data-preview-kind={previewKind}>
            {detailError === null ? null : (
              <div className="as-preview-error" role="alert">{detailError.message}</div>
            )}
            {selectedArtifactId === null ? (
              <PreviewWelcome />
            ) : detailLoading && details === null ? (
              <PreviewWelcome description="Loading artifact metadata and immutable history." title="Reading artifact" />
            ) : detailError !== null && selectedVersion === null ? (
              <PreviewWelcome
                description="The project, artifact, or version named by this Review URL is unavailable."
                title="Review target unavailable"
              />
            ) : (
              <ReviewPreview
                annotateModeActive={htmlAnnotateModeActive}
                annotations={comments.annotations}
                artifactId={selectedArtifactId}
                artifactName={details?.artifact.name ?? selectedItem?.artifact.name ?? "Artifact"}
                isLight={theme === "dawn"}
                onOpenRawArtifact={() => void openRawArtifact()}
                markdownSourceView={markdownSourceView}
                onMarkdownSourceViewChange={setMarkdownSourceView}
                onSelectPath={selectManifestPath}
                onAnnotateModeChange={changeHtmlAnnotateMode}
                onSelectAnnotation={(threadId) => {
                  comments.selectThread(threadId);
                  if (threadId !== null) {
                    setInspectorTab("comments");
                    if (focusMode) {
                      setFocusCommentsOpen(true);
                    } else {
                      setInspectorOpen(true);
                    }
                  }
                }}
                onSelectionChange={(selection) => {
                  editor.receive(selection);
                  if (selection === null) {
                    if (openedForSelection.current) setFocusCommentsOpen(false);
                    openedForSelection.current = false;
                    return;
                  }
                  setInspectorTab("comments");
                  if (focusMode) {
                    if (!focusCommentsOpen) openedForSelection.current = true;
                    setFocusCommentsOpen(true);
                  } else {
                    if (phoneScreen.matches) setCatalogOpen(false);
                    setInspectorOpen(true);
                  }
                }}
                selectionRequest={comments.selectionRequest}
                onUnanchoredChange={comments.updateUnanchored}
                opening={opening}
                projectId={projectId}
                readOnly={!canComment}
                selectedThreadId={comments.selectedThreadId}
                selectedPath={selectedPath}
                version={selectedVersion}
              />
            )}
          </div>

          <footer className="as-app-footer as-preview-footer">
            <button
              className="as-preview-path"
              disabled={selectedVersion === null}
              onClick={() => {
                if (phoneScreen.matches) setCatalogOpen(false);
                setInspectorTab("files");
                setInspectorOpen(true);
              }}
              title={selectedVersion === null ? "No version selected" : `${selectedVersion.manifest.entries.length} files · ${selectedVersion.version.routingMode.toUpperCase()}`}
              type="button"
            >
              <HugeiconsIcon aria-hidden="true" icon={File01Icon} size={15} strokeWidth={1.8} />
              <span>{selectedPath ?? selectedVersion?.manifest.entryPath ?? "Files"}</span>
              <HugeiconsIcon aria-hidden="true" icon={ArrowDown01Icon} size={14} strokeWidth={1.8} />
            </button>
            <div className="as-preview-footer__nav">
              <IconButton
                disabled={selectedIndex <= 0}
                keyShortcuts="K ArrowUp"
                label="Previous artifact"
                onClick={() => {
                  const previous = catalogItems[selectedIndex - 1];
                  if (previous !== undefined) {
                    selectArtifact(previous.artifact.id, previous.artifact.currentVersionId);
                  }
                }}
                title="Previous artifact (K or ↑)"
              >
                <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={1.8} />
              </IconButton>
              <span className="as-tabular">
                {selectedIndex < 0 ? "0" : selectedIndex + 1} / {catalogItems.length}
              </span>
              <IconButton
                disabled={selectedIndex < 0 || selectedIndex >= catalogItems.length - 1}
                keyShortcuts="J ArrowDown"
                label="Next artifact"
                onClick={() => {
                  const next = catalogItems[selectedIndex + 1];
                  if (next !== undefined) {
                    selectArtifact(next.artifact.id, next.artifact.currentVersionId);
                  }
                }}
                title="Next artifact (J or ↓)"
              >
                <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={1.8} />
              </IconButton>
            </div>
            <div className="as-preview-footer__status">
              <IconButton
                disabled={comments.loading || selectedVersion === null}
                label={comments.loading ? "Loading…" : "Reload"}
                onClick={() => void (commentsInspectorRef.current?.reload() ?? comments.reload())}
                title="Reload comments and agent status"
              >
                <HugeiconsIcon aria-hidden="true" icon={RefreshIcon} strokeWidth={1.8} />
              </IconButton>
              <IconButton
                disabled={selectedVersionId === null || opening}
                label={opening ? "Opening raw artifact" : "Open raw artifact"}
                onClick={() => void openRawArtifact()}
              >
                <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
              </IconButton>
              <ReviewDownloadControl className="as-icon-button" download={download} />
            </div>
          </footer>
        </section>

        {!focusMode && inspectorOpen ? (
          <div className="as-panel-assembly" data-side="right">
              <ReviewPanelEdge
                label="Artifact inspector width"
                onCollapse={() => setInspectorOpen(false)}
                resize={inspectorResize}
                side="right"
              />
            <div
              className="as-panel-clip as-inspector-clip"
              data-side="right"
            >
              <motion.aside
                aria-label="Artifact inspector"
                className="as-inspector"
                style={{width: inspectorResize.liveWidth}}
              >
          <header className="as-pane-header as-inspector__header">
            <div aria-label="Artifact inspector" className="as-tabs" role="tablist">
              <InspectorTabButton active={inspectorTab === "comments"} count={openCommentCount} label="Comments" onClick={() => setInspectorTab("comments")} tab="comments" />
              <InspectorTabButton active={inspectorTab === "files"} count={selectedVersion?.manifest.entries.length ?? 0} label="Files" onClick={() => setInspectorTab("files")} tab="files" />
              <InspectorTabButton active={inspectorTab === "history"} count={versions.length} label="History" onClick={() => setInspectorTab("history")} tab="history" />
              <InspectorTabButton active={inspectorTab === "details"} label="Details" onClick={() => setInspectorTab("details")} tab="details" />
            </div>
            <IconButton
              keyShortcuts="]"
              label="Close inspector"
              onClick={() => setInspectorOpen(false)}
              title="Close inspector (])"
            >
              <HugeiconsIcon icon={Cancel01Icon} strokeWidth={1.8} />
            </IconButton>
          </header>
          <div
            aria-labelledby={`review-inspector-tab-${inspectorTab}`}
            className="as-inspector__body"
            id="review-inspector-panel"
            role="tabpanel"
          >
            {details === null || selectedVersion === null ? (
              <InlineState description="Select an artifact to inspect its immutable record." title="Nothing selected" />
            ) : inspectorTab === "details" ? (
              <DetailsInspector
                canManage={canManageArtifacts}
                details={details}
                linkedArtifacts={session.capabilities.linkedArtifacts}
                onCapture={captureLinkedArtifact}
                onOpenLive={openLinkedArtifact}
                onTagsChange={changeTags}
                onTombstone={tombstoneArtifact}
                version={selectedVersion}
              />
            ) : inspectorTab === "comments" ? (
              <ReviewCommentsInspector
                editor={editor}
                canComment={canComment}
                canDeleteAny={canDeleteAnyComment}
                principalId={session.principal.id}
                ref={commentsInspectorRef}
                session={comments}
                versionId={selectedVersionId}
              />
            ) : inspectorTab === "files" ? (
              <FilesInspector
                onSelect={selectManifestPath}
                selectedPath={selectedPath ?? selectedVersion.manifest.entryPath}
                version={selectedVersion}
              />
            ) : (
              <>
                <div aria-label="History view" className="as-history-view" role="group">
                  <button aria-pressed={historyView === "versions"} onClick={() => setHistoryView("versions")} type="button">Versions</button>
                  <button aria-pressed={historyView === "activity"} onClick={() => setHistoryView("activity")} type="button">Activity</button>
                </div>
                {historyView === "versions" ? (
                  <div className="as-inspector-stack">
                    {versions.length > 1 ? (
                      <CompareVersions comparison={comparison} onOpen={openHistoryFile} versions={versions} />
                    ) : null}
                    <VersionsInspector
                      canManage={canManageArtifacts}
                      currentVersionId={details.artifact.currentVersionId}
                      onMakeCurrent={makeVersionCurrent}
                      onSelect={followCommentVersion}
                      selectedVersionId={selectedVersionId}
                      versions={versions}
                    />
                  </div>
                ) : (
                  <ActivityInspector
                    artifactId={details.artifact.id}
                    key={details.artifact.id}
                    projectId={details.artifact.projectId}
                  />
                )}
              </>
            )}
          </div>
              </motion.aside>
            </div>
          </div>
        ) : null}
      </main>
    </div>
    </Tooltip.Provider>
  );
}

function reviewDownload(
  projectId: string,
  artifactId: string | null,
  version: ArtifactVersion | null,
): ReviewDownload | null {
  if (artifactId === null || version === null) return null;
  const entries = version.manifest.entries;
  const onlyEntry = entries.length === 1 ? entries[0] : undefined;
  if (onlyEntry !== undefined) {
    return {
      href: api.versionFileUrl(
        projectId,
        artifactId,
        version.version.id,
        onlyEntry.path,
      ),
      title: `Download ${onlyEntry.path}`,
    };
  }
  return {
    href: api.versionArchiveUrl(projectId, artifactId, version.version.id),
    title: `Download ${entries.length} files as a ZIP`,
  };
}

function ReviewDownloadControl({
  className,
  download,
}: {
  readonly className: string;
  readonly download: ReviewDownload | null;
}) {
  if (download === null) {
    return (
      <button aria-label="Download" className={className} disabled type="button">
        <HugeiconsIcon aria-hidden="true" icon={Download04Icon} strokeWidth={1.8} />
        <span className="as-button__label">Download</span>
      </button>
    );
  }
  return (
    <a
      aria-label="Download"
      className={className}
      download
      href={download.href}
      title={download.title}
    >
      <HugeiconsIcon aria-hidden="true" icon={Download04Icon} strokeWidth={1.8} />
      <span className="as-button__label">Download</span>
    </a>
  );
}

function DetailsInspector({
  canManage,
  details,
  linkedArtifacts,
  onCapture,
  onOpenLive,
  onTagsChange,
  onTombstone,
  version,
}: {
  readonly canManage: boolean;
  readonly details: ArtifactDetails;
  readonly linkedArtifacts: boolean;
  readonly onCapture: () => Promise<void>;
  readonly onOpenLive: () => Promise<void>;
  readonly onTagsChange: (tags: readonly string[]) => Promise<void>;
  readonly onTombstone: () => Promise<boolean>;
  readonly version: ArtifactVersion;
}) {
  const linkedDriftDescription = details.sourceBinding === undefined
    ? null
    : sourceDriftDescription(details.sourceBinding.status, "captured");
  return (
    <div className="as-inspector-stack">
      <InspectorSection count={5} title="Artifact">
        <InspectorRow label="name" title={details.artifact.name} value={details.artifact.name} />
        <InspectorRow
          label="access"
          value={<AccessPill access={details.artifact.accessSetting} />}
        />
        <InspectorRow label="created" title={formatTimestamp(details.artifact.createdAt)} value={formatTimestamp(details.artifact.createdAt)} />
        <InspectorRow label="artifact id" mono title={details.artifact.id} value={details.artifact.id} />
        <InspectorRow label="project id" mono title={details.artifact.projectId} value={details.artifact.projectId} />
      </InspectorSection>
      <InspectorSection count={5} title="Version">
        <InspectorRow label="number" title={String(version.version.number)} value={String(version.version.number)} />
        <InspectorRow label="saved" title={formatTimestamp(version.version.createdAt)} value={formatTimestamp(version.version.createdAt)} />
        <InspectorRow label="entry" mono title={version.manifest.entryPath} value={version.manifest.entryPath} />
        <InspectorRow label="routing" title={version.version.routingMode} value={version.version.routingMode} />
        <InspectorRow label="version id" mono title={version.version.id} value={version.version.id} />
      </InspectorSection>
      <TagsInspector
        artifact={details.artifact}
        key={details.artifact.id}
        onChange={onTagsChange}
      />
      {details.sourceBinding === undefined ? null : (
        <InspectorSection count={2} title="Linked source">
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
      {canManage ? (
        <InspectorSection count={0} title="Danger zone">
          <TombstoneArtifactControl artifact={details.artifact} onConfirm={onTombstone} />
        </InspectorSection>
      ) : null}
    </div>
  );
}

function TagsInspector({
  artifact,
  onChange,
}: {
  readonly artifact: ArtifactDetails["artifact"];
  readonly onChange: (tags: readonly string[]) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  const [value, setValue] = useState(artifact.tags.join(", "));

  useEffect(() => {
    if (!editing) setValue(artifact.tags.join(", "));
  }, [artifact.tags, editing]);

  const cancel = (): void => {
    setEditing(false);
    setError(null);
    setValue(artifact.tags.join(", "));
  };
  const save = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      await onChange(
        value.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""),
      );
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Tag update failed."));
    } finally {
      setPending(false);
    }
  };

  return (
    <InspectorSection
      action={editing ? null : (
        <button
          className="as-inspector-section__action"
          onClick={() => setEditing(true)}
          type="button"
        >
          Edit tags
        </button>
      )}
      count={artifact.tags.length}
      title="Tags"
    >
      {editing ? (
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
            placeholder="prototype, approved"
            value={value}
          />
          <p>Separate tags with commas. Saving replaces the complete set.</p>
          {error === null ? null : (
            <p className="as-tag-editor__error" role="alert">{error.message}</p>
          )}
          <div className="as-tag-editor__actions">
            <button className="as-button as-button--primary" disabled={pending} type="submit">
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

function FilesInspector({
  onSelect,
  selectedPath,
  version,
}: {
  readonly onSelect: (path: string) => void;
  readonly selectedPath: string;
  readonly version: ArtifactVersion;
}) {
  return (
    <div className="as-inspector-stack">
      <InspectorSection count={version.manifest.entries.length} title="Manifest">
        <ol className="as-file-list">
          {version.manifest.entries.map((entry) => (
            <li key={entry.path}>
              <button
                aria-current={selectedPath === entry.path ? "true" : undefined}
                data-selected={selectedPath === entry.path}
                onClick={() => onSelect(entry.path)}
                type="button"
              >
                <span className="as-file-list__icon"><HugeiconsIcon icon={File01Icon} strokeWidth={1.8} /></span>
                <span className="as-file-list__identity">
                  <code>{entry.path}</code>
                  <small>{entry.mediaType}</small>
                </span>
                <span className="as-file-list__size">{formatBytes(entry.size)}</span>
              </button>
            </li>
          ))}
        </ol>
      </InspectorSection>
    </div>
  );
}

function VersionsInspector({
  canManage,
  currentVersionId,
  onMakeCurrent,
  onSelect,
  selectedVersionId,
  versions,
}: {
  readonly canManage: boolean;
  readonly currentVersionId: string;
  readonly onMakeCurrent: (
    versionId: string,
    expectedCurrentVersionId: string,
  ) => Promise<boolean>;
  readonly onSelect: (versionId: string) => void;
  readonly selectedVersionId: string | null;
  readonly versions: readonly VersionListItem[];
}) {
  return (
      <InspectorSection count={versions.length} title="Immutable history">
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
                    {version.id === currentVersionId ? <span>current</span> : null}
                  </span>
                </button>
                {!canManage || version.id === currentVersionId ? null : (
                  <MakeCurrentControl
                    expectedCurrentVersionId={currentVersionId}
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

function ActivityInspector({
  artifactId,
  projectId,
}: {
  readonly artifactId: string;
  readonly projectId: string;
}) {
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
        {error === null ? null : <p className="as-inspector-error" role="alert">{error.message}</p>}
        {actions.length === 0 && loading ? <p className="as-inspector-empty">Loading activity…</p> : null}
        {actions.length === 0 && !loading && error === null ? <p className="as-inspector-empty">No activity recorded.</p> : null}
        <ol className="as-activity-list">
          {actions.map((action) => (
            <li key={action.id}>
              <strong>{actionLabel(action.action)}</strong>
              <time dateTime={action.createdAt}>{formatTimestamp(action.createdAt)}</time>
              <code title={action.principalId}>{compactId(action.principalId)}</code>
            </li>
          ))}
        </ol>
        {nextCursor === null && error === null ? null : (
          <button className="as-button" disabled={loading} onClick={() => void load(nextCursor)} type="button">
            {loading ? "Loading…" : error === null ? "Load more" : "Retry activity"}
          </button>
        )}
      </InspectorSection>
    </div>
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
    if (value !== artifact.name) return;
    setPending(true);
    const removed = await onConfirm();
    setPending(false);
    if (removed) setOpen(false);
  };
  return (
    <Dialog.Root onOpenChange={(nextOpen) => {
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
            <input autoFocus onChange={(event) => setValue(event.currentTarget.value)} value={value} />
          </label>
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button">Cancel</Dialog.Close>
            <button className="as-button as-button--danger" disabled={pending || value !== artifact.name} onClick={() => void confirm()} type="button">
              {pending ? "Deleting…" : "Delete artifact"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function MakeCurrentControl({
  expectedCurrentVersionId,
  onConfirm,
  version,
}: {
  readonly expectedCurrentVersionId: string;
  readonly onConfirm: (
    versionId: string,
    expectedCurrentVersionId: string,
  ) => Promise<boolean>;
  readonly version: Version;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const confirm = async (): Promise<void> => {
    setPending(true);
    await onConfirm(version.id, expectedCurrentVersionId);
    setPending(false);
    setOpen(false);
  };
  return (
    <Dialog.Root onOpenChange={setOpen} open={open}>
      <Dialog.Trigger className="as-version-list__make-current">
        Make current
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>Make Version {version.number} current?</Dialog.Title>
          <Dialog.Description>
            The Latest link will open Version {version.number} for everyone with access. Exact links and their discussions stay on their saved versions. No saved version is changed or duplicated.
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

function InspectorSection({
  action,
  children,
  count,
  title,
}: {
  readonly action?: React.ReactNode;
  readonly children: React.ReactNode;
  readonly count: number;
  readonly title: string;
}) {
  return (
    <section className="as-inspector-section">
      <header>
        <h2>{title}</h2>
        <span>{count}</span>
        {action}
      </header>
      <div className="as-inspector-section__body">{children}</div>
    </section>
  );
}

function InspectorRow({
  label,
  mono = false,
  title,
  value,
}: {
  readonly label: string;
  readonly mono?: boolean;
  readonly title?: string;
  readonly value: ReactNode;
}) {
  return (
    <dl className="as-inspector-row">
      <dt>{label}</dt>
      <dd
        className={mono ? "as-mono" : undefined}
        title={title}
      >
        {value}
      </dd>
    </dl>
  );
}

function InspectorTabButton({
  active,
  count,
  label,
  onClick,
  tab,
}: {
  readonly active: boolean;
  readonly count?: number;
  readonly label: string;
  readonly onClick: () => void;
  readonly tab: InspectorTab;
}) {
  return (
    <button
      aria-controls="review-inspector-panel"
      aria-label={count === undefined ? label : `${label} ${count}`}
      aria-selected={active}
      className="as-tab"
      data-active={active}
      id={`review-inspector-tab-${tab}`}
      onClick={onClick}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll("button") ?? []);
        const index = tabs.indexOf(event.currentTarget);
        const offset = event.key === "ArrowRight" ? 1 : -1;
        const next = event.key === "Home" ? tabs.at(0)
          : event.key === "End" ? tabs.at(-1)
          : tabs.at((index + offset + tabs.length) % tabs.length);
        event.preventDefault();
        next?.focus();
        next?.click();
      }}
      role="tab"
      tabIndex={active ? 0 : -1}
      title={label}
      type="button"
    >
      {tab === "details"
        ? <HugeiconsIcon aria-hidden="true" icon={InformationCircleIcon} size={18} strokeWidth={1.7} />
        : label}
      {count === undefined || tab !== "comments" || count === 0
        ? null : <span>{count > 99 ? "99+" : count}</span>}
    </button>
  );
}

function IconButton({
  active,
  children,
  disabled = false,
  keyShortcuts,
  label,
  onClick,
  title,
}: {
  readonly active?: boolean;
  readonly children: React.ReactNode;
  readonly disabled?: boolean;
  readonly keyShortcuts?: string;
  readonly label: string;
  readonly onClick: () => void;
  readonly title?: string;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        aria-description={title}
        aria-keyshortcuts={keyShortcuts}
        aria-label={label}
        aria-pressed={active}
        className="as-icon-button"
        data-active={active}
        disabled={disabled}
        render={<button disabled={disabled} type="button" />}
        onClick={onClick}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner className="as-hint-positioner" sideOffset={6}>
          <Tooltip.Popup className="as-hint" role="tooltip">{title ?? label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function AccessPill({access}: {readonly access: ArtifactDetails["artifact"]["accessSetting"]}) {
  return (
    <span className="as-pill" data-access={access}>
      {access === "public_link" ? "public" : "private"}
    </span>
  );
}

function PreviewWelcome({
  description = "Choose an artifact from the catalog to inspect its current immutable version.",
  title = "Select an artifact",
}: {
  readonly description?: string;
  readonly title?: string;
}) {
  return (
    <div className="as-preview-welcome">
      <span aria-hidden="true"><HugeiconsIcon icon={Link01Icon} strokeWidth={1.4} /></span>
      <p>Immutable artifact workspace</p>
      <h2>{title}</h2>
      <small>{description}</small>
    </div>
  );
}

function InlineState({
  description,
  title,
  tone = "neutral",
}: {
  readonly description: string;
  readonly title: string;
  readonly tone?: "error" | "neutral";
}) {
  return (
    <div className="as-inline-state" data-tone={tone} role="status">
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}

function ReviewGate({
  action,
  description,
  title,
}: {
  readonly action?: React.ReactNode;
  readonly description: string;
  readonly title: string;
}) {
  return (
    <main className="as-gate">
      <section>
        <span aria-hidden="true" className="as-gate__mark">A</span>
        <p>Artifact Server</p>
        <h1>{title}</h1>
        <small>{description}</small>
        {action}
      </section>
    </main>
  );
}

function readInitialTheme(): ReviewTheme {
  return window.localStorage.getItem("artifact-review-theme") === "dawn"
    ? "dawn"
    : "moon";
}

function readInitialInspectorOpen(): boolean {
  return window.matchMedia("(min-width: 1181px)").matches;
}

function readReviewLocation(): ReviewLocation {
  const search = new URLSearchParams(window.location.search);
  const mode = search.get("mode");
  return {
    artifactId: search.get("artifact"),
    mode: mode === "annotate" || mode === "interact" ? mode : null,
    path: search.get("path"),
    projectId: search.get("project"),
    versionId: search.get("version"),
    view: search.get("view") === "focus" ? "focus" : null,
  };
}

function reviewHref(location: ReviewLocation): string {
  const search = new URLSearchParams();
  if (location.projectId !== null && location.projectId !== "") {
    search.set("project", location.projectId);
  }
  if (location.artifactId !== null) search.set("artifact", location.artifactId);
  if (location.mode !== null) search.set("mode", location.mode);
  if (location.versionId !== null) search.set("version", location.versionId);
  if (location.path !== null) search.set("path", location.path);
  if (location.view !== null) search.set("view", location.view);
  return search.size === 0 ? "/review" : `/review?${search}`;
}

function reviewPreviewKind(
  version: ArtifactVersion | null,
  selectedPath: string | null,
): "html" | "markdown" | "media" | "other" {
  if (version === null) return "other";
  const path = selectedPath ?? version.manifest.entryPath;
  const mediaType = version.manifest.entries
    .find((entry) => entry.path === path)
    ?.mediaType.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType === "text/html") return "html";
  if (mediaType === "text/markdown") return "markdown";
  if (mediaType?.startsWith("image/") || mediaType?.startsWith("video/")) {
    return "media";
  }
  return "other";
}

function compactId(value: string): string {
  const unprefixed = value.startsWith("ver_") ? value.slice(4) : value;
  return unprefixed.slice(0, 8);
}
