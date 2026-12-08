/**
 * Run inside the artifact's srcdoc sandbox. Its injected content-domain base
 * is needed for resources, but it would also resolve fragment-only links
 * against the content host, a navigation the frame's CSP blocks. Re-target
 * those links at this document's own `about:srcdoc` URL so the browser
 * performs a real same-document fragment navigation: it scrolls natively,
 * applies `:target`, records history, and fires `hashchange` for hash routers.
 * The URL is made absolute against `document.URL` because every relative
 * `location` and `history` URL would resolve against the injected base.
 *
 * Listen after element/document handlers so authored and annotation gestures
 * that cancel a click keep ownership of it.
 *
 * This function is serialized into an inline script and must be self-contained.
 */
export function installFragmentLinks(): void {
  window.addEventListener("click", (event: MouseEvent): void => {
    if (
      event.defaultPrevented || event.button !== 0 || event.altKey
      || event.ctrlKey || event.metaKey || event.shiftKey
    ) return;
    const element = event.target;
    if (!(element instanceof Element)) return;
    const link = element.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download")) return;
    const target = link.getAttribute("target")
      ?? document.querySelector("base[target]")?.getAttribute("target")
      ?? "";
    if (target !== "" && target.toLowerCase() !== "_self") return;
    const href = link.getAttribute("href")?.trim();
    if (href === undefined || !href.startsWith("#")) return;

    event.preventDefault();
    // Same document URL with only the fragment replaced: the browser treats it
    // as a fragment navigation, so missing or malformed targets stay here too.
    window.location.href = new URL(href, document.URL).href;
  });
}
