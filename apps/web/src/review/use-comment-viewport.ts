import {useEffect, type RefObject} from "react";

/**
 * Safari can pan the page under an on-screen keyboard without resizing the layout.
 * Fit only the discussion to the visible area. The file keeps its size and scroll.
 */
export function useCommentViewport(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const comments = root.current;
    const panel = comments?.closest<HTMLElement>(".as-focus-comments, .as-panel-assembly");
    if (!viewport || !comments || !panel) return undefined;
    let frame = 0;
    const reset = () => {
      panel.removeAttribute("data-keyboard");
      panel.style.removeProperty("--as-keyboard-top");
      panel.style.removeProperty("--as-keyboard-height");
    };
    const update = () => {
      const field = document.activeElement;
      // Pinch zoom also reduces visualViewport.height. Leave magnification alone.
      // A hardware keyboard leaves only the accessory bar visible. Even that
      // small inset can pan the header out of view while editing.
      const covered = viewport.scale === 1 && (viewport.pageTop > 1 || window.innerHeight - viewport.height > 1);
      if (!covered) reset();
      // Tapping a button can blur the field before click. Don't move that button
      // out from under the tap while the keyboard is still on screen.
      if (!(field instanceof HTMLTextAreaElement) || !comments.contains(field)) return;
      if (covered) {
        panel.dataset["keyboard"] = field.closest("[data-new-thread-composer]") ? "note" : "reply";
        panel.style.setProperty("--as-keyboard-top", `${viewport.pageTop}px`);
        panel.style.setProperty("--as-keyboard-height", `${viewport.height}px`);
      }
      // Reveal the submit button as well as the field. Scroll the conversation, never the document.
      const scroller = field.closest<HTMLElement>(".as-comments__conversation, [data-new-thread-composer]");
      const composer = field.closest(".as-comment-composer");
      if (!scroller || !composer) return;
      const box = scroller.getBoundingClientRect();
      const editor = composer.getBoundingClientRect();
      const offset = editor.height <= box.height - 16
        ? Math.max(0, editor.bottom - box.bottom + 8) + Math.min(0, editor.top - box.top - 8)
        : field.getBoundingClientRect().top - box.top - 8;
      if (Math.abs(offset) > 1) scroller.scrollTop += offset;
    };
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(update);
    };
    comments.addEventListener("focusin", schedule);
    comments.addEventListener("focusout", schedule);
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    schedule();
    return () => {
      comments.removeEventListener("focusin", schedule);
      comments.removeEventListener("focusout", schedule);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.cancelAnimationFrame(frame);
      reset();
    };
  }, [root]);
}
