import {Dialog} from "@base-ui/react/dialog";
import {Cancel01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {createContext, useEffect, useEffectEvent, useRef, useState} from "react";

const storageKey = "artifact-review-single-key-shortcuts";

export const SingleKeyShortcuts = createContext(true);

function reviewShortcutBlocked(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented
    || event.isComposing
    || event.key === "Process"
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || (event.shiftKey && event.key !== "?")
  ) {
    return true;
  }

  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest([
    event.key === "Escape" ? "input:not([type=search])" : "input",
    "textarea",
    "select",
    "audio",
    "video",
    ".as-image-viewport",
    "[role='textbox']",
    "[role='combobox']",
    "[contenteditable]:not([contenteditable='false'])",
    "[role='dialog']",
    "[role='listbox']",
    "[role='menu']",
    "[role='radiogroup']",
    "[role='slider']",
    ...(event.key.startsWith("Arrow") ? ["[role='tablist']", "[role='separator']"] : []),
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

type Command = "catalog" | "close" | "comment" | "focus" | "inspector" | "next" | "previous" | "search";

const commands = new Map<string, Command>([
  ["/", "search"], ["[", "catalog"], ["]", "inspector"], ["c", "comment"], ["f", "focus"],
  ["j", "next"], ["arrowdown", "next"], ["k", "previous"], ["arrowup", "previous"],
]);

/** Native controls and the document in the isolated frame keep their own keys. */
export function useReviewShortcuts(onCommand: (command: Command) => void) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "off";
    } catch {
      return true;
    }
  });
  const [open, setOpen] = useState(false);
  const origin = useRef<HTMLElement | null>(null);
  const show = (trigger: Element | null = document.activeElement): void => {
    origin.current = trigger instanceof HTMLElement ? trigger : null;
    setOpen(true);
  };
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (open || reviewShortcutBlocked(event)) return;
    const key = event.key.toLowerCase();
    if (key === "escape") {
      onCommand("close");
      return;
    }
    if (!enabled) return;
    if (key === "?") {
      event.preventDefault();
      show();
      return;
    }
    const command = commands.get(key);
    if (command === undefined) return;
    event.preventDefault();
    if (!event.repeat || command === "next" || command === "previous") onCommand(command);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  const change = (value: boolean): void => {
    setEnabled(value);
    try {
      localStorage.setItem(storageKey, value ? "on" : "off");
    } catch {
      // This tab still honours the user's choice when browser storage is unavailable.
    }
  };
  return {change, enabled, open, origin, setOpen, show};
}

export function ReviewKeyboardShortcuts({
  shortcuts: {change, enabled, open, origin, setOpen},
}: {
  readonly shortcuts: ReturnType<typeof useReviewShortcuts>;
}) {
  const apple = /Mac|iPhone|iPad/u.test(navigator.platform);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(visible) => {
        // A preview with tabIndex -1 is a valid return point. The dialog's
        // automatic focus finder would go to its first tabbable child instead.
        if (!visible) origin.current?.focus({preventScroll: true});
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-keyboard-shortcuts" finalFocus={false}>
          <header>
            <Dialog.Title className="as-keyboard-shortcuts__title">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close aria-label="Close shortcuts" className="as-icon-button">
              <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={18} strokeWidth={1.8} />
            </Dialog.Close>
          </header>
          <label>
            <input checked={enabled} onChange={(event) => change(event.currentTarget.checked)} type="checkbox" />
            Enable single-key shortcuts
          </label>
          <section aria-labelledby="review-shortcuts-navigation">
            <h3 id="review-shortcuts-navigation">Navigate</h3>
            <dl>
              <div><dt>Previous artifact</dt><dd><kbd>K</kbd><span>or</span><kbd>↑</kbd></dd></div>
              <div><dt>Next artifact</dt><dd><kbd>J</kbd><span>or</span><kbd>↓</kbd></dd></div>
              <div><dt>Search artifacts</dt><dd><kbd>/</kbd></dd></div>
              <div><dt>Artifact catalog</dt><dd><kbd>[</kbd></dd></div>
              <div><dt>Inspector or comments</dt><dd><kbd>]</kbd></dd></div>
              <div><dt>Add a comment</dt><dd><kbd>C</kbd></dd></div>
              <div><dt>Full screen</dt><dd><kbd>F</kbd></dd></div>
              <div><dt>Keyboard shortcuts</dt><dd><kbd>?</kbd></dd></div>
            </dl>
          </section>
          <section aria-labelledby="review-shortcuts-always">
            <h3 id="review-shortcuts-always">Always available</h3>
            <dl>
              <div><dt>Back or close current layer</dt><dd><kbd>Esc</kbd></dd></div>
              <div><dt>Reset focused panel width</dt><dd><kbd>Shift</kbd><span>+</span><kbd>Enter</kbd></dd></div>
              <div><dt>Reveal hidden viewer controls</dt><dd><kbd>{apple ? "⌘" : "Ctrl"}</kbd><span>+</span><kbd>\</kbd></dd></div>
            </dl>
          </section>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
