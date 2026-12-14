// OpenID Connect defines these for the login itself. They say nothing about
// whether a token was issued for the Artifact Server MCP API.
const openIdConnectScopes: ReadonlySet<string> = new Set([
  "address",
  "email",
  "offline_access",
  "openid",
  "phone",
  "profile",
]);

/** Split one space-separated scope setting into distinct scope values. */
export function parseOidcScopeList(value: string | undefined): readonly string[] {
  if (value === undefined) return [];
  return [...new Set(value.split(/\s+/u).filter((scope) => scope !== ""))];
}

/**
 * Choose the configured scopes that prove an access token is for the MCP API.
 *
 * When the MCP audience is overridden with the client ID, an ID token issued
 * to the same client carries the same `aud`. Only a granted API scope tells
 * the two apart, so the override without any API scope is refused.
 */
export function requireMcpAccessScopes(
  scopes: readonly string[],
  settings: {readonly audience: string; readonly scopes: string},
): readonly string[] {
  const accessScopes = scopes.filter((scope) => !openIdConnectScopes.has(scope));
  if (accessScopes.length === 0) {
    throw new Error(
      `${settings.audience} requires ${settings.scopes} to name at least one MCP API scope other than openid, profile, email, or offline_access, so an ID token that shares the audience is refused.`,
    );
  }
  return accessScopes;
}

/**
 * Report whether a token grants one of the configured MCP API scopes.
 *
 * Clients request a URI-form scope such as `api://<id>/access`, and Microsoft
 * Entra ID records only its last segment, `access`, in `scp`. The audience has
 * already named this API, so that short form counts as the same scope.
 */
export function grantsMcpAccessScope(
  granted: readonly string[],
  accessScopes: readonly string[],
): boolean {
  return accessScopes.some((scope) => {
    if (granted.includes(scope)) return true;
    const separator = scope.lastIndexOf("/");
    if (separator < 0 || separator === scope.length - 1) return false;
    return granted.includes(scope.slice(separator + 1));
  });
}
