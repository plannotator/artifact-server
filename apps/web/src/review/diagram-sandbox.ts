import mermaid from "mermaid";

import {
  diagramRequestSchema,
  type DiagramReply,
  type DiagramRequest,
} from "./diagram-sandbox-protocol.ts";

const blockedResourceDirectives = new Set(["connect-src", "font-src", "frame-src", "img-src", "worker-src"]);

/**
 * Trusted ES module entry, executed only inside an opaque, network-denied
 * frame. Review sends one validated job at a time; the frame renders it with a
 * strict, author-proof configuration and replies with the SVG text, which
 * Review sanitizes again before it reaches the document.
 */
function startDiagramSandbox(): void {
  if (window.parent === window) return;
  const hostOrigin = new URL(import.meta.url).origin;
  let current: DiagramRequest | null = null;
  const reply = (message: DiagramReply): void => {
    window.parent.postMessage(message, hostOrigin);
  };

  const render = async (request: DiagramRequest): Promise<void> => {
    current = request;
    const host = document.createElement("div");
    document.body.append(host);
    try {
      mermaid.initialize({
        deterministicIDSeed: request.id,
        deterministicIds: true,
        flowchart: {htmlLabels: false},
        htmlLabels: false,
        maxEdges: 200,
        maxTextSize: 20_000,
        securityLevel: "strict",
        startOnLoad: false,
        suppressErrorRendering: true,
        theme: request.theme === "light" ? "default" : "dark",
      });
      const result = await mermaid.render(request.id, request.text, host);
      reply({id: request.id, svg: result.svg, type: "result"});
    } catch {
      reply({id: request.id, type: "error"});
    } finally {
      host.remove();
      current = null;
    }
  };

  // Image nodes and optional loaders can stay pending after CSP blocks them.
  // Fail the current job at once instead of waiting for the host deadline.
  window.addEventListener("securitypolicyviolation", (violation) => {
    if (current !== null && blockedResourceDirectives.has(violation.effectiveDirective)) {
      reply({id: current.id, type: "error"});
    }
  });

  let queue: Promise<void> = Promise.resolve();
  window.addEventListener("message", (event: MessageEvent<unknown>): void => {
    if (event.source !== window.parent || event.origin !== hostOrigin) return;
    const parsed = diagramRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const request = parsed.data;
    queue = queue.then(() => render(request));
  });
  reply({type: "ready"});
}

startDiagramSandbox();
