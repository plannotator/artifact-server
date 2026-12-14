/** What a Markdown document may reference: its own immutable version. */
export interface MarkdownReferenceScope {
  /** Version-scoped content base (a preview lease URL ending in `/`). */
  readonly baseHref: string;
  readonly entryPath: string;
  readonly manifestPaths: readonly string[];
}

/** A link the rendered document may follow, classified for the click relay. */
export type MarkdownLink =
  | {readonly kind: "external"; readonly href: string}
  | {readonly kind: "fragment"; readonly href: string}
  | {readonly kind: "path"; readonly href: string; readonly path: string};

function hasUnsafeCharacter(value: string): boolean {
  return Array.from(value).some((character) =>
    character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === "\\"
  );
}

/** Classify a link destination, or return null when it must stay inert. */
export function resolveMarkdownLink(reference: string, scope: MarkdownReferenceScope): MarkdownLink | null {
  const value = reference.trim();
  if (value === "" || hasUnsafeCharacter(value) || value.startsWith("//")) return null;
  if (value.startsWith("#")) return {href: value, kind: "fragment"};
  if (/^[a-z][a-z\d+.-]*:/iu.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:") {
        return {href: url.href, kind: "external"};
      }
    } catch {
      return null;
    }
    return null;
  }
  return resolveBundled(value, scope);
}

/** Resolve only bundled resources inside this exact version, or ordinary external links. */
export function resolveMarkdownReference(
  reference: string,
  scope: MarkdownReferenceScope,
  image: boolean,
): string | null {
  if (!image) return resolveMarkdownLink(reference, scope)?.href ?? null;
  const value = reference.trim();
  if (value === "" || hasUnsafeCharacter(value) || value.startsWith("//") || value.startsWith("#")) return null;
  if (/^[a-z][a-z\d+.-]*:/iu.test(value)) return null;
  return resolveBundled(value, scope)?.href ?? null;
}

function resolveBundled(value: string, scope: MarkdownReferenceScope): MarkdownLink | null {
  if (value.startsWith("/")) return null;
  try {
    // A fixed virtual root validates traversal independently of the secret lease URL.
    const root = new URL("https://markdown.invalid/version/");
    const entryUrl = new URL(scope.entryPath.split("/").map(encodeURIComponent).join("/"), root);
    const resolved = new URL(value, entryUrl);
    if (resolved.origin !== root.origin || !resolved.pathname.startsWith(root.pathname)) return null;
    const path = decodeURIComponent(resolved.pathname.slice(root.pathname.length));
    if (!scope.manifestPaths.includes(path)) return null;
    const leaseRoot = new URL(scope.baseHref);
    if (!leaseRoot.pathname.endsWith("/")) return null;
    const target = new URL(path.split("/").map(encodeURIComponent).join("/"), leaseRoot);
    target.hash = resolved.hash;
    target.search = resolved.search;
    return {href: target.href, kind: "path", path};
  } catch {
    return null;
  }
}
