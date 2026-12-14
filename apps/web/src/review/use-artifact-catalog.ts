import {useCallback, useDeferredValue, useEffect, useRef, useState, type Dispatch, type SetStateAction} from "react";

import {api, type ArtifactDetails, type ArtifactPage} from "@/api/client";

type ArtifactListLoadResult = "failed" | "loaded" | "skipped";
type CatalogCommentFilter = "all" | "with" | "without";
type CatalogRefreshState = "complete" | "idle" | "loading";
type CatalogSort = "comments" | "newest";
const catalogRefreshConfirmationMilliseconds = 1_600;

interface CatalogFailure {
  readonly error: Error;
  readonly cursor: string | null;
}

/** List state outlives a collapsed rail. Loading or filtering the catalog
 * never replaces a target already selected in the URL or the preview. */
export function useArtifactCatalog(
  projectId: string,
  details: ArtifactDetails | null,
  setSelectedArtifactId: Dispatch<SetStateAction<string | null>>,
) {
  const [items, setItems] = useState<ArtifactPage["artifacts"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const searchQuery = useDeferredValue(query.trim());
  const [catalogCommentFilter, setCatalogCommentFilter] = useState<CatalogCommentFilter>("all");
  const [catalogTagFilters, setCatalogTagFilters] = useState<readonly string[]>([]);
  const [catalogKnownTags, setCatalogKnownTags] = useState<readonly string[]>([]);
  const [catalogSort, setCatalogSort] = useState<CatalogSort>("newest");
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<CatalogFailure | null>(null);
  const [catalogRefreshState, setCatalogRefreshState] = useState<CatalogRefreshState>(
    "idle",
  );

  const catalogRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catalogRequestGenerationRef = useRef(0);
  const scrollTop = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const constrained = searchQuery !== "" || catalogCommentFilter !== "all" || catalogTagFilters.length > 0;
  useEffect(() => {
    if (details === null || details.artifact.tags.length === 0) return;
    setCatalogKnownTags((current) => [
      ...new Set([...current, ...details.artifact.tags]),
    ].toSorted());
  }, [details]);

  const incrementCommentTotal = useCallback((artifactId: string) => {
    setItems((current) => current.map((item) => item.artifact.id === artifactId
      ? {...item, commentCount: item.commentCount + 1}
      : item));
  }, []);

  const loadArtifacts = useCallback(async (
    cursor: string | null,
  ): Promise<ArtifactListLoadResult> => {
    if (projectId === "") {
      setListLoading(false);
      return "skipped";
    }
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
      setItems((current) => {
        if (cursor === null) return page.artifacts;
        // Sort keys (notably comment totals) can move between page requests.
        const combined = new Map(current.map((item) => [item.artifact.id, item]));
        for (const item of page.artifacts) combined.set(item.artifact.id, item);
        return [...combined.values()];
      });
      setNextCursor(page.nextCursor);
      if (cursor === null) {
        setSelectedArtifactId((current) => {
          return current ?? page.artifacts[0]?.artifact.id ?? null;
        });
      }
      return "loaded";
    } catch (caught) {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        setListError({
          cursor,
          error: caught instanceof Error ? caught : new Error("Artifact list failed."),
        });
      }
      return "failed";
    } finally {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        setListLoading(false);
      }
    }
  }, [catalogCommentFilter, catalogSort, catalogTagFilters, projectId, searchQuery, setSelectedArtifactId]);

  const refreshArtifacts = useCallback(async (): Promise<void> => {
    if (listLoading) return;
    if (catalogRefreshTimerRef.current !== null) {
      clearTimeout(catalogRefreshTimerRef.current);
      catalogRefreshTimerRef.current = null;
    }
    setCatalogRefreshState("loading");
    const result = await loadArtifacts(null);
    if (result === "skipped") return;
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

  useEffect(() => {
    setCatalogRefreshState("idle");
    setItems([]);
    setNextCursor(null);
    scrollTop.current = 0;
    void loadArtifacts(null);
    return () => {
      catalogRequestGenerationRef.current += 1;
      if (catalogRefreshTimerRef.current !== null) {
        clearTimeout(catalogRefreshTimerRef.current);
        catalogRefreshTimerRef.current = null;
      }
    };
  }, [loadArtifacts]);

  const clearFilters = useCallback((): void => {
    setCatalogCommentFilter("all");
    setCatalogTagFilters([]);
  }, []);
  const clearSearchAndFilters = useCallback((): void => {
    setQuery("");
    clearFilters();
  }, [clearFilters]);
  const changeProject = useCallback((): void => {
    setCatalogKnownTags([]);
    clearSearchAndFilters();
    setCatalogSort("newest");
  }, [clearSearchAndFilters]);
  const replaceArtifact = (artifact: ArtifactDetails["artifact"]): void => {
    setItems((current) => current.map((item) => item.artifact.id === artifact.id
      ? {...item, artifact}
      : item));
  };
  const removeArtifact = (id: string): void => {
    setItems((current) => current.filter(({artifact}) => artifact.id !== id));
    void loadArtifacts(null);
  };
  return {
    changeProject,
    clearFilters,
    clearSearchAndFilters,
    commentFilter: catalogCommentFilter,
    constrained,
    error: listError,
    incrementCommentTotal,
    items,
    knownTags: catalogKnownTags,
    loadMore: () => nextCursor === null || listLoading ? undefined : loadArtifacts(nextCursor),
    loading: listLoading,
    nextCursor,
    query,
    refresh: refreshArtifacts,
    refreshState: catalogRefreshState,
    removeArtifact,
    replaceArtifact,
    retry: () => listError === null || listLoading ? undefined : loadArtifacts(listError.cursor),
    scrollTop,
    searchInput,
    setCommentFilter: setCatalogCommentFilter,
    setQuery,
    setSort: setCatalogSort,
    setTagFilters: setCatalogTagFilters,
    sort: catalogSort,
    tagFilters: catalogTagFilters,
  };
}

export type ArtifactCatalog = ReturnType<typeof useArtifactCatalog>;
