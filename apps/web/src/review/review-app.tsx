import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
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
  Edit02Icon,
  ExternalLinkIcon,
  File01Icon,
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
  SecurityLockIcon,
  Settings02Icon,
  Sun03Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {Dialog} from "@base-ui/react/dialog";
import {Popover} from "@base-ui/react/popover";
import {Tooltip} from "@base-ui/react/tooltip";

import {setDraftPrincipal} from "@/components/comments/comment-drafts";
import {useCommentPoll} from "@/components/comments/comment-poll";
import {
  api,
  ApiError,
  type AccessContext,
  type ArtifactDetails,
  type ArtifactVersion,
  type Project,
  type Session,
} from "@/api/client";
import {accessSettingLabel} from "@/lib/presentation";
import {CatalogBrowser, InlineState} from "./review-catalog.tsx";
import {useArtifactCatalog} from "./use-artifact-catalog.ts";
import artifactServerAnimationUrl from "./assets/artifact-server.svg";
import {ArtifactMark} from "./artifact-mark.tsx";
import {useReviewComments} from "./use-review-comments.ts";
import {
  ReviewCommentsInspector,
  type ReviewCommentsInspectorHandle,
} from "./review-comments.tsx";
import {CompareVersions, useVersionComparison} from "./review-comparison.tsx";
import {ReviewPreview} from "./review-preview.tsx";
import {ReviewProjectPicker} from "./review-project-picker.tsx";
import {
  isSettingsPath,
  readReviewLocation,
  rememberReview,
  reviewDestination,
  reviewHref,
} from "./review-routes.ts";
import type {ReviewSettings as SettingsScreen} from "./review-settings.tsx";
import {ReviewSidePanel} from "./review-side-panel.tsx";
import {FilesInspector, reviewDownload, ReviewDownloadControl} from "./review-files.tsx";
import {DetailsInspector} from "./review-details.tsx";
import {ActivityInspector, VersionsInspector, type VersionListItem} from "./review-history.tsx";
import {ReviewShareControl} from "./review-share.tsx";
import {AgentLogos} from "./review-share-agent.tsx";
import {useSelectionEditor} from "./review-selection.tsx";
import {ReviewKeyboardShortcuts, SingleKeyShortcuts, useReviewShortcuts} from "./review-shortcuts.tsx";
import {phoneScreen, useReviewPanels} from "./use-review-panels.ts";
import {useReviewResizablePanel} from "./use-review-resizable-panel.ts";
import {useWebmcp, type WebmcpBindings} from "./webmcp.tsx";

type ReviewTheme = "dawn" | "moon";
type InspectorTab = "comments" | "details" | "files" | "history";
const wideScreen = window.matchMedia("(min-width: 1360px)");

function subscribeToWidth(update: () => void): () => void {
  wideScreen.addEventListener("change", update);
  return () => wideScreen.removeEventListener("change", update);
}

const catalogMinimumWidth = 240;
const catalogMaximumWidth = 520;
const inspectorMinimumWidth = 240;
const inspectorMaximumWidth = 480;
const markdownSourceAnnotationLabel = "Comments are paused while Source is shown. Switch to Preview to comment.";

/** Start the artifact-first Artifact Server review application. */
export function ReviewApp() {
  const inSettings = isSettingsPath(window.location.pathname);
  const [ReviewSettings, setReviewSettings] = useState<typeof SettingsScreen | null>(null);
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
      // On Settings routes, fetch the screens and their styles alongside the project list.
      const [loadedProjects, screens] = await Promise.all([
        api.projects(),
        inSettings ? import("./review-settings.tsx").catch(() => null) : null,
      ]);
      setReviewSettings(() => screens?.ReviewSettings ?? null);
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
  }, [inSettings]);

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
    try {
      window.localStorage.setItem("artifact-review-theme", theme);
    } catch {
      // Keep the active theme in this tab when browser storage is unavailable.
    }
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
    return (
      <ReviewGate
        description="Checking your session and loading your projects."
        title={inSettings ? "Opening Settings" : "Opening Review"}
      />
    );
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

  if (inSettings) {
    if (ReviewSettings === null) {
      // A failed module download can stay cached until the document reloads.
      const {href} = reviewDestination(session.principal.id, projects);
      return (
        <ReviewGate
          action={(
            <div className="as-gate__actions">
              <button className="as-button as-button--primary" onClick={() => window.location.reload()} type="button">
                Reload settings
              </button>
              <a className="as-button as-button--secondary" href={href}>Back to review</a>
            </div>
          )}
          description="This page couldn’t finish loading. Reload to try again or go back to your review."
          title="Settings unavailable"
        />
      );
    }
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

  const requested = readReviewLocation().projectId;
  if (requested !== null && !projects.some((project) => project.id === requested)) {
    return (
      <ReviewGate
        action={<a className="as-button as-button--primary" href="/review/settings/projects">View projects</a>}
        description="This project does not exist or you no longer have access to it."
        title="Project unavailable"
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
  const [detailRecord, setDetails] = useState<ArtifactDetails | null>(null);
  const details = detailRecord?.artifact.id === selectedArtifactId
    && detailRecord.artifact.projectId === projectId ? detailRecord : null;
  const [versions, setVersions] = useState<readonly VersionListItem[]>([]);
  const comparison = useVersionComparison(
    projectId, selectedArtifactId, versions, details?.artifact.currentVersionId,
  );
  const [historyView, setHistoryView] = useState<"versions" | "activity">("versions");
  const [loadedVersion, setSelectedVersion] = useState<ArtifactVersion | null>(null);
  // Never display old bytes or link controls while the new URL is loading.
  const selectedVersion = details?.current.version.id === selectedVersionId
    ? details.current
    : details !== null && loadedVersion?.version.id === selectedVersionId
      && loadedVersion.version.artifactId === selectedArtifactId ? loadedVersion : null;
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<Error | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("comments");
  const [opening, setOpening] = useState(false);
  const [focusMode, setFocusMode] = useState(initialLocation.view === "focus");
  const [focusCommentsOpen, setFocusCommentsOpen] = useState(() => window.history.state === "review-comments");
  const sheetLocation = useRef<string | null>(focusCommentsOpen ? window.location.href : null);
  const [focusControlsCollapsed, setFocusControlsCollapsed] = useState(false);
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
  const activePath = selectedPath ?? selectedVersion?.manifest.entryPath ?? null;
  const editor = useSelectionEditor(
    session.principal.id, selectedArtifactId, selectedVersionId, activePath,
  );
  const targeting = editor.active !== null && inspectorTab === "comments";
  const {
    catalog: catalogPanelRef, catalogOpen, inspector: inspectorPanelRef, inspectorOpen,
    overlay, phone, preview: previewPanelRef, setCatalogOpen, setInspectorOpen,
  } = useReviewPanels({startInCatalog: initialLocation.artifactId === null, focusMode, targeting});
  const commentsInspectorRef = useRef<ReviewCommentsInspectorHandle>(null);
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
  const catalog = useArtifactCatalog(projectId, details, setSelectedArtifactId);
  const {changeProject: changeCatalogProject, items: catalogItems, refreshState: catalogRefreshState} = catalog;
  const comments = useReviewComments({
    onCreated: catalog.incrementCommentTotal,
    activePath,
    artifactId: selectedArtifactId,
    openPath: (path) => selectManifestPath(path),
    onVersionChanged: followCommentVersion,
    projectId,
    versionId: selectedVersionId,
  });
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
  const selectedIndex = catalogItems.findIndex(
    ({artifact}) => artifact.id === selectedArtifactId,
  );
  const selectedItem = selectedIndex < 0 ? null : catalogItems[selectedIndex] ?? null;
  const [detailAttempt, setDetailAttempt] = useState(0);
  const outsideResults = details !== null && selectedIndex < 0
    && !catalog.loading && catalog.error === null;
  const filteredOut = outsideResults && catalog.constrained && catalog.nextCursor === null;
  const titleArtifactName = details?.artifact.name ?? selectedItem?.artifact.name ?? null;
  const titleProjectName = selectedProject?.name ?? null;

  useEffect(() => {
    const previousTitle = document.title;
    document.title = reviewDocumentTitle(titleArtifactName, titleProjectName);
    return () => {
      document.title = previousTitle;
    };
  }, [titleArtifactName, titleProjectName]);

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
  }, [detailAttempt, projectId, selectedArtifactId]);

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
    window.history.replaceState(window.history.state, "", href);
    // A failed or incomplete navigation must not displace the last usable return link.
    if (selectedArtifactId !== null && selectedVersion === null) return;
    if (selectedPath !== null && !selectedVersion?.manifest.entries.some(({path}) => path === selectedPath)) return;
    rememberReview({
      file: activePath,
      href,
      number: selectedVersion?.version.number ?? null,
      principalId: session.principal.id,
    });
  }, [
    activePath, focusMode, modeOverride, projectId, selectedArtifactId, selectedPath, selectedVersion,
    selectedVersionId, session.principal.id,
  ]);

  // A phone's Back gesture dismisses a discussion before leaving its target.
  // Keep these entries local to browser history so copying a link still opens
  // the document. Returning to an unchanged URL must not reset the page mode.
  const openFocusComments = (): void => {
    if (phoneScreen.matches && !focusCommentsOpen && window.history.state !== "review-comments") {
      sheetLocation.current = window.location.href;
      window.history.pushState("review-comments", "");
    }
    setFocusCommentsOpen(true);
  };
  const restoreReview = useEffectEvent((event: PopStateEvent) => {
    const sameDocument = sheetLocation.current === window.location.href;
    if (sameDocument && (event.state === "review-comments" || focusCommentsOpen)) {
      setFocusCommentsOpen(event.state === "review-comments");
      if (event.state !== "review-comments") {
        openedForSelection.current = false;
        focusCommentsButtonRef.current?.focus({preventScroll: true});
      }
      return;
    }
    const restored = readReviewLocation();
    if (restored.projectId !== null) {
      if (restored.projectId !== projectId) changeCatalogProject();
      setProjectId(restored.projectId);
    }
    if (phoneScreen.matches) {
      setCatalogOpen(event.state === "review-catalog");
      setInspectorOpen(false);
    }
    setFocusCommentsOpen(event.state === "review-comments");
    setSelectedArtifactId(restored.artifactId);
    setModeOverride(restored.mode);
    setReviewModeRestoration((restoration) => restoration + 1);
    setSelectedVersionId(restored.versionId);
    setSelectedPath(restored.path);
    setFocusMode(restored.view === "focus");
  });
  useEffect(() => {
    const restore = (event: PopStateEvent) => restoreReview(event);
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const openRawArtifact = async (): Promise<void> => {
    if (selectedArtifactId === null || selectedVersionId === null) return;
    const popup = window.open("about:blank", "_blank");
    if (popup === null) {
      setDetailError(new Error("Your browser blocked the new tab. Allow pop-ups for this server and try Open raw artifact again."));
      return;
    }
    popup.opener = null;
    setOpening(true);
    setDetailError(null);
    try {
      const issued = await api.contentSession(
        projectId,
        selectedArtifactId,
        selectedVersionId,
      );
      popup.location.replace(issued.bootstrapUrl);
    } catch (caught) {
      popup.close();
      if (activeArtifact.current !== selectedArtifactId) return;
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
  const download = reviewDownload(selectedVersion);
  const selectArtifact = useCallback((artifactId: string, versionId?: string): void => {
    if (phoneScreen.matches) {
      if (catalogOpen && !focusMode) {
        window.history.replaceState("review-catalog", "");
        window.history.pushState(null, "");
      }
      setCatalogOpen(false);
      previewPanelRef.current?.focus({preventScroll: true});
    }
    setDetailError(null);
    setSelectedArtifactId(artifactId);
    setSelectedVersionId(versionId ?? null);
    setSelectedPath(null);
  }, [catalogOpen, focusMode, previewPanelRef, setCatalogOpen]);
  const selectProject = (nextProjectId: string): void => {
    if (nextProjectId !== projectId) {
      changeCatalogProject();
      setSelectedArtifactId(null);
      setSelectedVersionId(null);
      setSelectedPath(null);
    }
    setProjectId(nextProjectId);
  };
  const selectManifestPath = (path: string): void => {
    if (path === activePath) return;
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
    setDetails((current) => current?.artifact.id === artifact.id
      ? {...current, artifact}
      : current);
    catalog.replaceArtifact(artifact);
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
  const transferOwnership = async (ownerPrincipalId: string): Promise<void> => {
    if (details === null) return;
    const {artifact} = details;
    try {
      const changed = await api.transferOwnership(
        artifact.projectId, artifact.id, artifact.currentVersionId, ownerPrincipalId, crypto.randomUUID(),
      );
      updateArtifact(changed.artifact);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "IDENTITY_NOT_FOUND") {
        throw new Error(
          "That person is no longer an active member, so they cannot own this artifact. Choose another member.",
          {cause: caught},
        );
      }
      if (caught instanceof ApiError && caught.status === 409) {
        try {
          await refreshRelease();
        } catch (failure) {
          throw new Error("The artifact changed. We couldn’t reload it. Refresh the page before changing the owner.", {cause: failure});
        }
        throw new Error(
          "This artifact changed while you were choosing. Review the latest version and try again.",
          {cause: caught},
        );
      }
      throw caught;
    }
  };
  const share = {
    canManageAccess,
    principal: session.principal,
    details,
    initialMode: modeOverride,
    onArtifactChanged: updateArtifact,
    onRefresh: refreshRelease,
    selectedPath,
    selectedVersion,
    supportsMode: previewKind === "html" || previewKind === "markdown",
  };
  const makeVersionCurrent = async (
    versionId: string,
    expectedCurrentVersionId: string,
  ): Promise<boolean> => {
    if (details === null) return false;
    setDetailError(null);
    try {
      // Keep both the release and its manifest consistent even if the follow-up
      // history request fails. The write still checks the confirmed current ID.
      const target = selectedVersion?.version.id === versionId
        ? selectedVersion
        : await api.version(projectId, details.artifact.id, versionId);
      const restored = await api.restore(
        details.artifact.projectId,
        details.artifact.id,
        expectedCurrentVersionId,
        versionId,
        crypto.randomUUID(),
      );
      if (activeArtifact.current !== selectedArtifactId) return true;
      updateArtifact(restored.artifact);
      setDetails((previous) => previous?.artifact.id === selectedArtifactId
        ? {...previous, current: target} : previous);
      try {
        await refreshRelease();
      } catch {
        if (activeArtifact.current === selectedArtifactId) {
          setDetailError(new Error("The release changed, but history could not refresh. Reload to check the latest activity."));
        }
      }
      return true;
    } catch (caught) {
      if (activeArtifact.current !== selectedArtifactId) return false;
      if (caught instanceof ApiError && caught.status === 409) {
        try {
          await refreshRelease();
        } catch {
          setDetailError(new Error(
            "The current version changed. Nothing was updated. Reload Review before trying again.",
          ));
          return false;
        }
        setDetailError(new Error(
          "The current version changed. Your request was canceled. Check the updated versions before trying again.",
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
      if (activeArtifact.current !== selectedArtifactId) return;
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
      if (activeArtifact.current !== selectedArtifactId) return true;
      catalog.removeArtifact(details.artifact.id);
      setSelectedArtifactId(null);
      setSelectedVersionId(null);
      setSelectedPath(null);
      setDetails(null);
      setVersions([]);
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
  }, [modeOverride, projectId, selectedArtifactId, selectedPath, selectedVersionId, setCatalogOpen]);
  const viewFiles = (): void => {
    if (focusMode) exitFocusMode();
    if (phoneScreen.matches) setCatalogOpen(false);
    setInspectorTab("files");
    setInspectorOpen(true);
  };
  const closeFocusComments = useCallback((): void => {
    openedForSelection.current = false;
    if (window.history.state === "review-comments" && sheetLocation.current === window.location.href) {
      window.history.back();
    } else {
      setFocusCommentsOpen(false);
    }
    const trigger = focusControlsCollapsed ? focusControlsRestoreRef : focusCommentsButtonRef;
    trigger.current?.focus({preventScroll: true});
  }, [focusControlsCollapsed]);
  const shortcuts = useReviewShortcuts((command) => {
    switch (command) {
      case "close":
        if (editor.active !== null) editor.close(editor.active);
        else if (focusMode && focusCommentsOpen) closeFocusComments();
        else if (overlay === "inspector") setInspectorOpen(false);
        else if (overlay === "catalog") setCatalogOpen(false);
        else if (htmlAnnotateModeActive && (canToggleMode || detailLoading) && !annotationPaused) {
          changeHtmlAnnotateMode(false);
        }
        else if (focusMode) exitFocusMode();
        break;
      case "search":
        if (focusMode) exitFocusMode();
        if (overlay === "inspector") setInspectorOpen(false);
        setCatalogOpen(true);
        window.requestAnimationFrame(() => catalog.searchInput.current?.focus());
        break;
      case "comment":
        if (!canComment || selectedVersion === null) break;
        setInspectorTab("comments");
        if (focusMode) openFocusComments();
        else setInspectorOpen(true);
        window.requestAnimationFrame(() => commentsInspectorRef.current?.compose());
        break;
      case "focus":
        if (focusMode) exitFocusMode();
        else if (selectedVersion !== null) enterFocusMode();
        break;
      case "inspector":
        if (!focusMode) setInspectorOpen(!inspectorOpen);
        else if (focusCommentsOpen) closeFocusComments();
        else openFocusComments();
        break;
      case "catalog":
        if (!focusMode) setCatalogOpen(!catalogOpen);
        break;
      case "previous":
      case "next": {
        if (overlay === "inspector" || focusCommentsOpen || filteredOut) break;
        const next = catalogItems[selectedIndex + (command === "next" ? 1 : -1)];
        if (next !== undefined) selectArtifact(next.artifact.id, next.artifact.currentVersionId);
        break;
      }
    }
  });
  const covered = overlay !== null && !(overlay === "inspector" && targeting);
  const pageMode = canToggleMode ? (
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
  ) : null;
  const hideFocusControls = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    previewPanelRef.current?.focus({preventScroll: true});
    setFocusOptionsOpen(false);
    setFocusControlsCollapsed(true);
    if (event.detail === 0) {
      window.requestAnimationFrame(() => {
        focusControlsRestoreRef.current?.focus({preventScroll: true});
      });
    }
  };
  const showFocusControls = (): void => {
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

  const workspace = (
    <div
      className="as-app"
      data-catalog-open={catalogOpen}
      data-focus-mode={focusMode}
      data-html-annotate-mode={htmlAnnotateModeActive}
      data-inspector-open={inspectorOpen}
      data-targeting={targeting}
      data-overlay={overlay ?? undefined}
      data-panel-resizing={catalogResize.isDragging || inspectorResize.isDragging}
    >
      {covered ? (
        <button
          aria-hidden="true"
          className="as-drawer-backdrop"
          onClick={() => overlay === "inspector" ? setInspectorOpen(false) : setCatalogOpen(false)}
          tabIndex={-1}
          type="button"
        />
      ) : (
        <a className="as-skip-link" href="#review-preview">Skip to artifact preview</a>
      )}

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
        <ReviewSidePanel
          inert={covered && overlay === "inspector"}
          onCollapse={() => setCatalogOpen(false)}
          panelRef={catalogPanelRef}
          resize={catalogResize}
          side="left"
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

          <CatalogBrowser
            catalog={catalog}
            details={details}
            onReveal={() => {
              if (phoneScreen.matches) setCatalogOpen(false);
              previewPanelRef.current?.focus({preventScroll: true});
            }}
            onSelect={selectArtifact}
            selectedArtifactId={selectedArtifactId}
            versionCount={versions.length}
          />

          <footer className="as-app-footer as-catalog__footer">
            <button
              aria-busy={catalogRefreshState === "loading"}
              aria-label="Refresh artifacts published by agents, the CLI, or other sessions"
              className="as-catalog-refresh"
              data-state={catalogRefreshState}
              disabled={catalog.loading}
              onClick={() => void catalog.refresh()}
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
              <button
                aria-keyshortcuts={shortcuts.enabled ? "?" : undefined}
                aria-label="Keyboard shortcuts"
                className="as-keyboard-shortcuts__trigger"
                onClick={(event) => shortcuts.show(event.currentTarget)}
                title="Keyboard shortcuts"
                type="button"
              >
                <HugeiconsIcon aria-hidden="true" icon={KeyboardIcon} strokeWidth={1.8} />
              </button>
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
        </ReviewSidePanel>
      ) : null}

      <main className="as-workspace">
        <section
          className="as-preview-panel"
          id="review-preview"
          inert={covered}
          ref={previewPanelRef}
          tabIndex={-1}
        >
          {focusMode ? (
            <>
              <div
                className="as-focus-controls-dock"
                data-collapsed={focusControlsCollapsed}
                data-comments-open={focusCommentsOpen}
                data-instant={focusControlsInstant}
              >
                <div
                  aria-hidden={focusControlsCollapsed}
                  aria-label="Artifact viewer controls"
                  className="as-focus-controls"
                  inert={focusControlsCollapsed}
                  role="toolbar"
                >
                  {pageMode}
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
                      <HugeiconsIcon aria-hidden="true" icon={htmlAnnotateModeActive ? Edit02Icon : Cursor01Icon} strokeWidth={1.8} />
                      <span>{htmlAnnotateModeActive ? "Annotate" : "Interact"}</span>
                    </button>
                  ) : null}
                  <button
                    aria-controls="review-focus-comments"
                    aria-label={`Comments ${openCommentCount} open`}
                    aria-expanded={focusCommentsOpen}
                    aria-keyshortcuts={shortcuts.enabled ? "]" : undefined}
                    className="as-button as-focus-controls__button as-focus-controls__comments"
                    data-active={focusCommentsOpen}
                    onClick={focusCommentsOpen ? closeFocusComments : openFocusComments}
                    ref={focusCommentsButtonRef}
                    title={shortcuts.enabled ? "Toggle comments (])" : "Toggle comments"}
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={Comment01Icon} strokeWidth={1.8} />
                    Comments
                    <span className="as-focus-controls__count">{openCommentCount > 99 ? "99+" : openCommentCount}</span>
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
                          <button
                            disabled={selectedVersion === null}
                            onClick={() => {
                              setFocusOptionsOpen(false);
                              viewFiles();
                            }}
                            type="button"
                          >
                            View files
                          </button>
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
                    aria-keyshortcuts={shortcuts.enabled ? "F" : undefined}
                    aria-label="Exit full screen"
                    className="as-button as-focus-controls__button as-focus-controls__exit"
                    onClick={exitFocusMode}
                    title={shortcuts.enabled ? "Exit full screen (F)" : "Exit full screen"}
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowShrinkIcon} strokeWidth={1.8} />
                  </button>
                  <button
                    aria-label="Hide viewer controls"
                    className="as-icon-button as-focus-controls__collapse"
                    onClick={hideFocusControls}
                    title="Hide viewer controls"
                    type="button"
                  >
                    <HugeiconsIcon aria-hidden="true" icon={ArrowDown01Icon} strokeWidth={1.8} />
                  </button>
                </div>
                {focusControlsCollapsed ? (
                  <button
                    aria-keyshortcuts={shortcuts.enabled ? "F" : undefined}
                    aria-label="Exit full screen"
                    className="as-icon-button as-focus-controls__exit-edge"
                    onClick={exitFocusMode}
                    title={shortcuts.enabled ? "Exit full screen (F)" : "Exit full screen"}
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
                  <HugeiconsIcon aria-hidden="true" icon={ArrowDown01Icon} strokeWidth={1.8} />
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
                    key={selectedVersionId}
                    editor={editor}
                    canComment={canComment}
                    canDeleteAny={canDeleteAnyComment}
                    canDispatch={canManageArtifacts}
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
                  opens="catalog"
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
                    {accessSettingLabel(details.artifact.accessSetting)}
                  </span>
                </>
              ) : null}
            </div>
            <div className="as-preview-header__actions">
              {pageMode}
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
                  opens="inspector"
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

          <div
            className="as-preview-panel__body"
            data-preview-kind={previewKind}
            inert={phone && focusMode && focusCommentsOpen && editor.active === null}
          >
            {detailError === null || selectedVersion === null ? null : (
              <div className="as-preview-error" role="alert">{detailError.message}</div>
            )}
            {selectedArtifactId === null ? (
              <PreviewWelcome />
            ) : detailLoading && details === null ? (
              <PreviewWelcome description="Loading artifact metadata and immutable history." title="Reading artifact" />
            ) : detailError !== null && selectedVersion === null ? (
              <PreviewWelcome
                action={detailError instanceof ApiError && [403, 404, 410].includes(detailError.status) ? (
                  <button
                    className="as-button as-button--primary"
                    onClick={() => {
                      if (focusMode) exitFocusMode();
                      setInspectorOpen(false);
                      setCatalogOpen(true);
                      window.requestAnimationFrame(() => catalog.searchInput.current?.focus());
                    }}
                    type="button"
                  >
                    Choose another artifact
                  </button>
                ) : (
                  <button
                    className="as-button as-button--primary"
                    onClick={() => setDetailAttempt((current) => current + 1)}
                    type="button"
                  >
                    Retry
                  </button>
                )}
                description={detailError.message}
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
                onViewFiles={viewFiles}
                onAnnotateModeChange={changeHtmlAnnotateMode}
                onSelectAnnotation={(threadId) => {
                  comments.selectThread(threadId);
                  if (threadId !== null) {
                    setInspectorTab("comments");
                    if (focusMode) {
                      openFocusComments();
                    } else {
                      setInspectorOpen(true);
                    }
                  }
                }}
                onSelectionChange={(selection) => {
                  editor.receive(selection);
                  if (editor.isPending()) return;
                  if (selection === null) {
                    if (openedForSelection.current) closeFocusComments();
                    openedForSelection.current = false;
                    return;
                  }
                  setInspectorTab("comments");
                  if (focusMode) {
                    if (!focusCommentsOpen) openedForSelection.current = true;
                    openFocusComments();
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
              aria-label={activePath === null ? "View files" : `View files · ${activePath}`}
              onClick={viewFiles}
              title={activePath ?? "No version selected"}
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
              {filteredOut ? (
                <button
                  className="as-filtered-out"
                  onClick={catalog.clearSearchAndFilters}
                  title="Clear search and filters"
                  type="button"
                >
                  Filtered out · Clear
                </button>
              ) : (
                <span className="as-tabular">
                  {outsideResults ? "Outside list" : selectedIndex < 0 ? "—"
                    : `${selectedIndex + 1} / ${catalogItems.length}${catalog.nextCursor === null ? "" : "+"}`}
                </span>
              )}
              <IconButton
                disabled={selectedIndex >= catalogItems.length - 1 || filteredOut}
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
                title={`Open ${selectedVersion?.manifest.entryPath ?? "the entry file"} in a new tab without Review controls`}
                onClick={() => void openRawArtifact()}
              >
                <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
              </IconButton>
              <ReviewDownloadControl className="as-icon-button" download={download} />
            </div>
          </footer>
        </section>

        {!focusMode && inspectorOpen ? (
          <ReviewSidePanel
            onCollapse={() => setInspectorOpen(false)}
            panelRef={inspectorPanelRef}
            resize={inspectorResize}
            side="right"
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
              {selectedArtifactId === null ? (
                <InlineState description="Choose a file from the catalog." title="Nothing selected" />
              ) : details === null || selectedVersion === null ? (
                <p className="as-inspector-empty" role="status">
                  {detailError === null ? "Loading version…" : "This version is unavailable."}
                </p>
              ) : inspectorTab === "details" ? (
                <DetailsInspector
                  canManage={canManageArtifacts}
                  details={details}
                  linkedArtifacts={session.capabilities.linkedArtifacts}
                  onCapture={captureLinkedArtifact}
                  onOpenLive={openLinkedArtifact}
                  onTagsChange={changeTags}
                  onTombstone={tombstoneArtifact}
                  onTransferOwner={transferOwnership}
                  version={selectedVersion}
                  viewer={session.principal}
                />
              ) : inspectorTab === "comments" ? (
                <ReviewCommentsInspector
                  key={selectedVersionId}
                  editor={editor}
                  canComment={canComment}
                  canDeleteAny={canDeleteAnyComment}
                  canDispatch={canManageArtifacts}
                  principalId={session.principal.id}
                  ref={commentsInspectorRef}
                  session={comments}
                  versionId={selectedVersionId}
                />
              ) : inspectorTab === "files" ? (
                <FilesInspector
                  key={selectedVersion.version.id}
                  onSelect={(path) => {
                    selectManifestPath(path);
                    if (window.matchMedia("(max-width: 1180px)").matches) {
                      setInspectorOpen(false);
                      previewPanelRef.current?.focus({preventScroll: true});
                    }
                  }}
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
                        current={details.current.version}
                        onMakeCurrent={makeVersionCurrent}
                        onSelect={followCommentVersion}
                        selectedVersionId={selectedVersionId}
                        versions={versions}
                      />
                    </div>
                  ) : (
                    <ActivityInspector
                      artifactId={details.artifact.id}
                      comments={comments}
                      key={details.artifact.id}
                      principal={session.principal}
                      projectId={details.artifact.projectId}
                      versions={versions}
                    />
                  )}
                </>
              )}
            </div>
          </ReviewSidePanel>
        ) : null}
      </main>
    </div>
  );
  return (
    <SingleKeyShortcuts value={shortcuts.enabled}>
      <Tooltip.Provider delay={480} timeout={420}>
        <ReviewKeyboardShortcuts shortcuts={shortcuts} />
        {workspace}
      </Tooltip.Provider>
    </SingleKeyShortcuts>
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
  opens,
  title,
}: {
  readonly active?: boolean;
  readonly children: React.ReactNode;
  readonly disabled?: boolean;
  readonly keyShortcuts?: string;
  readonly label: string;
  readonly onClick: () => void;
  readonly opens?: "catalog" | "inspector";
  readonly title?: string;
}) {
  const enabled = useContext(SingleKeyShortcuts);
  const hint = enabled || keyShortcuts === undefined ? title : label;
  const tooltip = useRef<Tooltip.Root.Actions>(null);
  return (
    <Tooltip.Root actionsRef={tooltip}>
      <Tooltip.Trigger
        aria-description={hint}
        aria-keyshortcuts={enabled ? keyShortcuts : undefined}
        data-open-panel={opens}
        aria-label={label}
        aria-pressed={active}
        className="as-icon-button"
        data-active={active}
        disabled={disabled}
        render={<button disabled={disabled} type="button" />}
        tabIndex={disabled ? undefined : 0}
        onKeyDown={(event) => {
          // Firefox can defer blur while Tab enters the document frame.
          if (event.key === "Tab") tooltip.current?.close();
        }}
        onClick={(event) => {
          // WebKit leaves the file focused on tap. Remember the drawer opener instead.
          if (opens !== undefined) event.currentTarget.focus({preventScroll: true});
          onClick();
        }}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner className="as-hint-positioner" sideOffset={6}>
          <Tooltip.Popup className="as-hint" role="tooltip">{hint ?? label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function PreviewWelcome({
  action,
  description = "Choose an artifact from the catalog to view its current version.",
  title = "Select an artifact",
}: {
  readonly action?: React.ReactNode;
  readonly description?: string;
  readonly title?: string;
}) {
  return (
    <div className="as-preview-welcome">
      <span aria-hidden="true"><HugeiconsIcon icon={Link01Icon} strokeWidth={1.4} /></span>
      <h2>{title}</h2>
      <small>{description}</small>
      {action}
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
        <p><ArtifactMark className="as-gate__mark" />Artifact Server</p>
        <h1>{title}</h1>
        <small>{description}</small>
        {action}
      </section>
    </main>
  );
}

function readInitialTheme(): ReviewTheme {
  try {
    return window.localStorage.getItem("artifact-review-theme") === "dawn"
      ? "dawn"
      : "moon";
  } catch {
    return "moon";
  }
}

/** Name the browser tab after the open artifact and its project so Review tabs can be told apart. */
function reviewDocumentTitle(artifactName: string | null, projectName: string | null): string {
  const place = [artifactName, projectName].filter((part) => part !== null && part !== "").join(" · ");
  return place === "" ? "Artifact Server" : `${place} — Artifact Server`;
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
