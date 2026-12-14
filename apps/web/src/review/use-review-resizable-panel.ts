import {type MotionValue, useMotionValue} from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

interface ReviewResizablePanelOptions {
  readonly defaultWidth: number;
  readonly maxWidth: number;
  readonly minWidth: number;
  readonly onClick: () => void;
  readonly onSnapClose: () => void;
  readonly onSnapOpen: () => void;
  readonly side: "left" | "right";
  readonly snapCloseRatio?: number;
  readonly storageKey: string;
}

/** Pointer bindings consumed by an Artifact Server review panel edge. */
export interface ReviewResizeHandleBindings {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly style: {readonly touchAction: "none"};
}

/** State and operations for one resizable Review side panel. */
export interface ReviewPanelResize {
  readonly handleBindings: ReviewResizeHandleBindings;
  readonly isDragging: boolean;
  readonly liveWidth: MotionValue<number>;
  readonly maxWidth: number;
  readonly minWidth: number;
  readonly resetWidth: () => void;
  readonly resizeTo: (width: number) => void;
  readonly width: number;
}

const clickThreshold = 4;

function clamp(width: number, minWidth: number, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(minWidth, width));
}

function readStoredWidth(
  storageKey: string,
  defaultWidth: number,
  minWidth: number,
  maxWidth: number,
): number {
  let storedValue: string | null;
  try {
    storedValue = window.localStorage.getItem(storageKey);
  } catch {
    storedValue = null;
  }
  if (storedValue === null) return clamp(defaultWidth, minWidth, maxWidth);
  const stored = Number(storedValue);
  return Number.isFinite(stored)
    ? clamp(stored, minWidth, maxWidth)
    : clamp(defaultWidth, minWidth, maxWidth);
}

/**
 * Resize a Review panel without rendering on every drag frame.
 *
 * Widths persist only after a completed drag or keyboard resize. Dragging below
 * half the minimum closes immediately, and crossing back while still held reopens.
 */
export function useReviewResizablePanel({
  defaultWidth,
  maxWidth,
  minWidth,
  onClick,
  onSnapClose,
  onSnapOpen,
  side,
  snapCloseRatio = 0.5,
  storageKey,
}: ReviewResizablePanelOptions): ReviewPanelResize {
  const [width, setWidth] = useState(() => readStoredWidth(
    storageKey,
    defaultWidth,
    minWidth,
    maxWidth,
  ));
  const [isDragging, setIsDragging] = useState(false);
  const widthRef = useRef(width);
  const startPositionRef = useRef(0);
  const latestPositionRef = useRef(0);
  const startWidthRef = useRef(0);
  const draggingRef = useRef(false);
  const snappedClosedRef = useRef(false);
  const movedRef = useRef(false);
  const animationFrameRef = useRef<number | null>(null);
  const activeCleanupRef = useRef<(() => void) | null>(null);

  const liveWidth = useMotionValue(width);
  const commitWidth = useCallback((requestedWidth: number): void => {
    const next = clamp(requestedWidth, minWidth, maxWidth);
    widthRef.current = next;
    liveWidth.set(next);
    setWidth(next);
  }, [liveWidth, maxWidth, minWidth]);

  const resetWidth = useCallback((): void => {
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Reset the panel in this tab even if storage is blocked.
    }
    commitWidth(defaultWidth);
  }, [commitWidth, defaultWidth, storageKey]);

  const resizeTo = useCallback((requestedWidth: number): void => {
    commitWidth(requestedWidth);
    try {
      window.localStorage.setItem(storageKey, String(widthRef.current));
    } catch {
      // The resize still applies in this tab.
    }
  }, [commitWidth, storageKey]);

  useLayoutEffect(() => {
    let stored = false;
    try {
      stored = window.localStorage.getItem(storageKey) !== null;
    } catch {
      // The default width is used when storage is blocked.
    }
    if (draggingRef.current || stored) return;
    commitWidth(defaultWidth);
  }, [commitWidth, defaultWidth, storageKey]);
  const onClickRef = useRef(onClick);
  const onSnapCloseRef = useRef(onSnapClose);
  const onSnapOpenRef = useRef(onSnapOpen);
  useEffect(() => {
    onClickRef.current = onClick;
    onSnapCloseRef.current = onSnapClose;
    onSnapOpenRef.current = onSnapOpen;
  });

  const applyLatestPosition = useCallback((): void => {
    animationFrameRef.current = null;
    if (!draggingRef.current) return;
    const delta = side === "right"
      ? startPositionRef.current - latestPositionRef.current
      : latestPositionRef.current - startPositionRef.current;
    const rawWidth = startWidthRef.current + delta;
    const closeThreshold = minWidth * snapCloseRatio;

    if (!snappedClosedRef.current && rawWidth < closeThreshold) {
      snappedClosedRef.current = true;
      commitWidth(startWidthRef.current);
      onSnapCloseRef.current();
      return;
    }
    if (snappedClosedRef.current) {
      if (rawWidth < closeThreshold) return;
      snappedClosedRef.current = false;
      onSnapOpenRef.current();
    }

    const nextWidth = clamp(rawWidth, minWidth, maxWidth);
    widthRef.current = nextWidth;
    liveWidth.set(nextWidth);
  }, [commitWidth, liveWidth, maxWidth, minWidth, side, snapCloseRatio]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const resetOnClick = event.shiftKey;
    startPositionRef.current = event.clientX;
    latestPositionRef.current = event.clientX;
    startWidthRef.current = widthRef.current;
    snappedClosedRef.current = false;
    movedRef.current = false;
    draggingRef.current = true;
    setIsDragging(true);

    const onMove = (moveEvent: PointerEvent): void => {
      if (!draggingRef.current) return;
      latestPositionRef.current = moveEvent.clientX;
      if (Math.abs(latestPositionRef.current - startPositionRef.current) > clickThreshold) {
        movedRef.current = true;
      }
      if (animationFrameRef.current === null) {
        animationFrameRef.current = window.requestAnimationFrame(applyLatestPosition);
      }
    };
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      activeCleanupRef.current = null;
    };
    function onUp(upEvent: PointerEvent): void {
      const cancelled = upEvent.type === "pointercancel";
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
        applyLatestPosition();
      }
      const endedClosed = snappedClosedRef.current;
      draggingRef.current = false;
      snappedClosedRef.current = false;
      setIsDragging(false);

      cleanup();
      if (cancelled) {
        commitWidth(startWidthRef.current);
        if (endedClosed) onSnapOpenRef.current();
      } else if (!endedClosed) {
        if (movedRef.current) resizeTo(widthRef.current);
        else if (resetOnClick) resetWidth();
        else onClickRef.current();
      }
    }

    activeCleanupRef.current?.();
    activeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [applyLatestPosition, commitWidth, resetWidth, resizeTo]);

  useEffect(() => () => {
    activeCleanupRef.current?.();
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current);
    }
  }, []);

  return {
    handleBindings: {
      onPointerDown,
      style: {touchAction: "none"},
    },
    isDragging,
    liveWidth,
    maxWidth,
    minWidth,
    resetWidth,
    resizeTo,
    width,
  };
}
