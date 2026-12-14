import {type FocusEvent, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore} from "react";

export const phoneScreen = window.matchMedia("(max-width: 720px)");
const tabletScreen = window.matchMedia("(max-width: 1180px)");

function subscribe(update: () => void) {
  phoneScreen.addEventListener("change", update);
  tabletScreen.addEventListener("change", update);
  return () => {
    phoneScreen.removeEventListener("change", update);
    tabletScreen.removeEventListener("change", update);
  };
}

function layout() {
  return phoneScreen.matches ? "phone" : tabletScreen.matches ? "tablet" : "desktop";
}

type Panel = "catalog" | "inspector";

/** Docked panels retain the desktop preference. A narrow viewport starts
 * with the document, and only an explicit action opens a covering panel. */
export function useReviewPanels(startInCatalog: boolean, focusMode: boolean) {
  const viewport = useSyncExternalStore(subscribe, layout);
  const [catalogDocked, setCatalogDocked] = useState(true);
  const [inspectorDocked, setInspectorDocked] = useState(true);
  const [drawer, setDrawer] = useState<Panel | null>(() =>
    phoneScreen.matches && startInCatalog ? "catalog" : null);
  const active = useRef<Panel | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const catalog = useRef<HTMLElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const preview = useRef<HTMLElement>(null);
  const overlay = focusMode || viewport === "desktop" ? null : drawer;
  const catalogOpen = viewport === "phone" ? overlay === "catalog" : catalogDocked;
  const inspectorOpen = viewport === "desktop" ? inspectorDocked || drawer === "inspector" : overlay === "inspector";

  useLayoutEffect(() => {
    if (viewport !== "phone") setDrawer((current) => current === "catalog" ? null : current);
  }, [viewport]);

  // An editor started in a docked inspector must stay mounted when a
  // tablet rotates. A default, untouched dock should still yield to the file.
  const onInspectorFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    if (event.target instanceof HTMLTextAreaElement) setDrawer("inspector");
  }, []);

  const setPanel = useCallback((side: Panel, show: boolean) => {
    const floating = side === "catalog" ? phoneScreen.matches : tabletScreen.matches;
    if (floating) {
      if (show && active.current !== side) {
        origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      setDrawer((current) => show ? side : current === side ? null : current);
    } else if (side === "catalog") setCatalogDocked(show);
    else {
      setInspectorDocked(show);
      if (!show) setDrawer(null);
    }
  }, []);

  const setCatalogOpen = useCallback((open: boolean) => setPanel("catalog", open), [setPanel]);
  const setInspectorOpen = useCallback((open: boolean) => setPanel("inspector", open), [setPanel]);

  useLayoutEffect(() => {
    const previous = active.current;
    active.current = overlay;
    if (overlay !== null) {
      const pane = overlay === "catalog" ? catalog.current : inspector.current;
      if (pane?.contains(document.activeElement)) return;
      const first = pane?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], .as-catalog__header-actions button');
      first?.focus({preventScroll: true});
    } else if (previous !== null && !focusMode) {
      const target = origin.current;
      origin.current = null;
      // A drawer that became a dock still owns its focus.
      const pane = previous === "catalog" ? catalog.current : inspector.current;
      if (pane?.contains(document.activeElement)) return;
      const fallback = preview.current?.querySelector<HTMLElement>(`[data-open-panel="${previous}"]`);
      const trigger = target?.isConnected && target !== document.body ? target : fallback;
      (trigger ?? preview.current)?.focus({preventScroll: true});
    }
  }, [focusMode, overlay]);

  return {
    catalog, catalogOpen, inspector, inspectorOpen, overlay, preview, phone: viewport === "phone",
    onInspectorFocus, setCatalogOpen, setInspectorOpen,
  };
}
