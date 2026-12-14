import sandboxEntryPath from "virtual:markdown-diagram-sandbox";

import {
  diagramBudgetErrorName,
  diagramDocumentBudgetMilliseconds,
  diagramReplySchema,
} from "./diagram-sandbox-protocol.ts";

/** One diagram may take this long before its frame is discarded. */
const diagramTimeoutMilliseconds = 8_000;

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

/** The isolated diagram renderer for one document render. */
export interface DiagramSandbox {
  readonly render: (text: string, theme: "dark" | "light", id: string) => Promise<string>;
  readonly close: () => void;
}

interface DiagramFrame {
  readonly frame: HTMLIFrameElement;
  readonly ready: Promise<void>;
}

/**
 * Open a lazily created opaque frame that renders Mermaid for one document.
 * The frame loads only the trusted renderer modules; diagram images, fonts,
 * connections, frames, and forms are denied before Mermaid touches the DOM.
 * Jobs run one at a time within one budget for the whole document. A job that
 * misses its own deadline discards the frame so a wedged renderer cannot hold
 * later diagrams, which get a fresh frame.
 */
export function openDiagramSandbox(signal: AbortSignal): DiagramSandbox {
  const entryUrl = new URL(sandboxEntryPath, window.location.origin);
  const moduleDirectory = new URL(".", entryUrl).href;
  const listeners = new Set<(event: MessageEvent<unknown>) => void>();
  let current: DiagramFrame | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  const deadline = Date.now() + diagramDocumentBudgetMilliseconds;

  const onMessage = (event: MessageEvent<unknown>): void => {
    if (current === null || event.source !== current.frame.contentWindow || event.origin !== "null") return;
    for (const listener of listeners) listener(event);
  };
  window.addEventListener("message", onMessage);

  const discard = (): void => {
    current?.frame.remove();
    current = null;
  };
  const close = (): void => {
    closed = true;
    discard();
    listeners.clear();
    window.removeEventListener("message", onMessage);
  };
  signal.addEventListener("abort", close, {once: true});

  const openFrame = (): DiagramFrame => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.title = "Diagram renderer";
    frame.style.cssText = "position:fixed;left:-100000px;top:0;width:1024px;height:768px;border:0;visibility:hidden;pointer-events:none";
    const policy = [
      "default-src 'none'",
      `script-src ${moduleDirectory}`,
      "style-src 'unsafe-inline'",
      "img-src 'none'",
      "font-src 'none'",
      "connect-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}"></head><body><script type="module" src="${escapeAttribute(entryUrl.href)}"></script></body></html>`;
    const ready = new Promise<void>((resolve) => {
      const listener = (event: MessageEvent<unknown>): void => {
        const parsed = diagramReplySchema.safeParse(event.data);
        if (!parsed.success || parsed.data.type !== "ready") return;
        listeners.delete(listener);
        resolve();
      };
      listeners.add(listener);
    });
    document.body.append(frame);
    return {frame, ready};
  };

  const renderOne = (text: string, theme: "dark" | "light", id: string): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      if (closed) {
        reject(new Error("Diagram rendering was cancelled."));
        return;
      }
      if (Date.now() > deadline) {
        const exceeded = new Error("The document's diagrams exceeded the preview time limit.");
        exceeded.name = diagramBudgetErrorName;
        reject(exceeded);
        return;
      }
      current ??= openFrame();
      const target = current;
      let settled = false;
      const finish = (outcome: () => void): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        listeners.delete(listener);
        signal.removeEventListener("abort", onAbort);
        outcome();
      };
      const listener = (event: MessageEvent<unknown>): void => {
        const parsed = diagramReplySchema.safeParse(event.data);
        if (!parsed.success || parsed.data.type === "ready" || parsed.data.id !== id) return;
        const reply = parsed.data;
        if (reply.type === "result") finish(() => resolve(reply.svg));
        else finish(() => reject(new Error("This diagram could not be rendered.")));
      };
      const onAbort = (): void => finish(() => reject(new Error("Diagram rendering was cancelled.")));
      const timer = window.setTimeout(() => {
        finish(() => {
          if (current === target) discard();
          reject(new Error("Diagram rendering exceeded the preview time limit."));
        });
      }, diagramTimeoutMilliseconds);
      listeners.add(listener);
      signal.addEventListener("abort", onAbort, {once: true});
      void target.ready.then(() => {
        if (!settled) target.frame.contentWindow?.postMessage({id, text, theme}, "*");
        return undefined;
      });
    });

  return {
    close,
    render: (text, theme, id) => {
      const rendered = queue.then(() => renderOne(text, theme, id));
      queue = rendered.catch(() => undefined);
      return rendered;
    },
  };
}
