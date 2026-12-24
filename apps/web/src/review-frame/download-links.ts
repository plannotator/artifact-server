/**
 * Serialized into the head before authored scripts. Keep the sending port
 * private and bind its native method now. A window message from the sandbox
 * alone cannot distinguish a link activation from an artifact script.
 */
export function installDownloadLinks(): void {
  const {port1, port2} = new MessageChannel();
  const request = port1.postMessage.bind(port1);
  window.parent.postMessage("as-review-downloads", "*", [port2]);

  // Snapshot the real target before an authored handler can redirect the
  // click or replace DOM methods. Only act if the click bubbles uncanceled.
  const methods = Object.getOwnPropertyDescriptors(Element.prototype);
  if (!methods.closest.value || !methods.getAttribute.value) return;
  const closest: (element: Element, selector: string) => Element | null =
    Function.prototype.call.bind(methods.closest.value);
  const attribute: (element: Element, name: string) => string | null =
    Function.prototype.call.bind(methods.getAttribute.value);
  let activation: MouseEvent | null = null;
  let href: string | null = null;
  window.addEventListener("click", (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const link = closest(event.target, "a[download][href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    activation = event;
    href = attribute(link, "href");
  }, true);
  window.addEventListener("click", (event: MouseEvent) => {
    if (event !== activation || event.defaultPrevented) return;
    // Never navigate srcdoc to an inline file or an unsafe URL.
    event.preventDefault();
    if (
      !event.isTrusted || event.button !== 0 || event.altKey
      || event.ctrlKey || event.metaKey || event.shiftKey
    ) return;
    request(href);
  });
}
